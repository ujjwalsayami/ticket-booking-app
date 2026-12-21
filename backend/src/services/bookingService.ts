import { createHash } from 'crypto';
import type { Pool, PoolClient } from 'pg';
import { config } from '../config';
import { TIER_ORDER, type Tier } from '../domain/tiers';
import { AppError } from '../errors';
import { simulatePayment, type PaymentSimulation } from './paymentSimulator';

export interface BookingItem { tier: Tier; quantity: number }

export interface BookingInput {
  userId: string;
  idempotencyKey: string;
  items: BookingItem[];
  simulation?: PaymentSimulation;
}

export interface OrderItem { ticketId: string; tier: Tier; label: string; priceCents: number }
export interface Order { id: string; totalCents: number; createdAt: string; items: OrderItem[] }
export interface BookingResult { order: Order; replayed: boolean }

export interface BookingOptions {
  lockTimeoutMs: number;
  statementTimeoutMs: number;
  paymentTimeoutMs: number;
  /** Whole-booking attempts when we hit CONTENTION (each attempt is a brand-new transaction). */
  maxAttempts: number;
}

const defaults: BookingOptions = {
  lockTimeoutMs: config.lockTimeoutMs,
  statementTimeoutMs: config.statementTimeoutMs,
  paymentTimeoutMs: config.paymentTimeoutMs,
  maxAttempts: 3,
};

/** SHA-256 over the canonical body (items sorted by tier) so key reuse with a different body is detectable. */
export function hashRequest(items: BookingItem[]): string {
  const canonical = [...items]
    .sort((a, b) => a.tier.localeCompare(b.tier))
    .map((i) => `${i.tier}:${i.quantity}`)
    .join('|');
  return createHash('sha256').update(canonical).digest('hex');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Book tickets. Public entry point: runs the booking transaction, and on CONTENTION
 * re-runs the WHOLE booking in a fresh transaction (never inside the old one: retrying inside
 * would keep the locks already taken on earlier tiers and the step-1 order row).
 * Re-running with the same idempotency key is safe by construction (see step 1).
 */
export async function bookTickets(
  pool: Pool,
  input: BookingInput,
  opts: Partial<BookingOptions> = {},
): Promise<BookingResult> {
  const o = { ...defaults, ...opts };
  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptBooking(pool, input, o);
    } catch (e) {
      const retryable = e instanceof AppError && e.code === 'CONTENTION' && attempt < o.maxAttempts;
      if (!retryable) throw e;
      await sleep(25 + Math.random() * 50); // jitter so colliding buyers de-synchronize
    }
  }
}

async function attemptBooking(pool: Pool, input: BookingInput, o: BookingOptions): Promise<BookingResult> {
  const client = await pool.connect();
  try {
    // ISOLATION LEVEL: READ COMMITTED (Postgres default, stated explicitly on purpose).
    // The idempotency replay in step 1 runs a SELECT right after ON CONFLICT DO NOTHING; it must
    // see the competing transaction's just-committed row. Under REPEATABLE READ the snapshot is
    // fixed at the first statement and that SELECT would miss it. Correctness of the ticket
    // claim itself does NOT rely on isolation level: it relies on row locks (step 2) + UNIQUE.
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // Bounded waits: a stuck query must not hold a pooled connection or row locks forever.
    await client.query(
      `SELECT set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)`,
      [`${o.lockTimeoutMs}ms`, `${o.statementTimeoutMs}ms`],
    );

    const result = await runBooking(client, input, o);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {}); // releases every row lock taken above
    throw e;
  } finally {
    client.release();
  }
}

async function runBooking(client: PoolClient, input: BookingInput, o: BookingOptions): Promise<BookingResult> {
  const requestHash = hashRequest(input.items);

  // ── Step 1: claim the idempotency key atomically by INSERTING the order row first. ──────────
  // A read-then-write check ("does an order with this key exist? if not, create one") races with
  // itself: two concurrent retries both miss the read and both proceed. Here the UNIQUE
  // (user_id, idempotency_key) index arbitrates: exactly one INSERT wins.
  let claimed;
  try {
    claimed = await client.query<{ id: string }>(
      `INSERT INTO orders (user_id, idempotency_key, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [input.userId, input.idempotencyKey, requestHash],
    );
  } catch (e: any) {
    // If a same-key request is still in flight (e.g. mid-payment), this INSERT WAITS for that
    // transaction's outcome on the unique-index entry. That wait is a lock wait, so it can hit
    // lock_timeout (SQLSTATE 55P03). The other attempt MAY STILL COMMIT, so this is NOT
    // CONTENTION: the client must retry with the SAME key. A new key could buy a second set of
    // tickets (double purchase). Hence a dedicated, same-key-retry code.
    if (e?.code === '55P03') {
      throw new AppError(409, 'REQUEST_IN_PROGRESS', 'Your booking is still being processed; retry with the same Idempotency-Key', true, 1);
    }
    throw e;
  }

  if (claimed.rowCount === 0) {
    // Key already used. If the first attempt committed, we land here after waiting for it, and
    // (READ COMMITTED) the SELECT below sees its row. If it rolled back, the INSERT above would
    // have succeeded instead, i.e. a failed attempt leaves nothing behind and a retry is fresh.
    const existing = await client.query<{ id: string; request_hash: string }>(
      `SELECT id, request_hash FROM orders WHERE user_id = $1 AND idempotency_key = $2`,
      [input.userId, input.idempotencyKey],
    );
    if (existing.rowCount === 0) throw new Error('idempotency row vanished'); // cannot happen; fail loudly
    if (existing.rows[0].request_hash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request body');
    }
    return { order: await loadOrder(client, existing.rows[0].id), replayed: true };
  }
  const orderId = claimed.rows[0].id;

  // ── Steps 2-3: lock the tickets. ──────────────────────────────────────────────────────────
  // FOR UPDATE SKIP LOCKED: concurrent buyers never block each other. Rows another buyer has
  // locked are silently skipped, so two buyers can never be handed the same ticket (a row lock is
  // exclusive), and nobody waits (so no deadlock is possible; the fixed tier order below only
  // matters if someone replaces this with plain FOR UPDATE).
  // ORDER BY id means all buyers aim at the lowest free ids and skip past each other's locks:
  // correct, slightly wasteful, fine at this scale.
  const wanted = TIER_ORDER.flatMap((tier) => {
    const item = input.items.find((i) => i.tier === tier);
    return item ? [item] : [];
  });
  const claimedTickets: OrderItem[] = [];
  for (const { tier, quantity } of wanted) {
    const locked = await client.query<{ id: string; label: string; price_cents: number }>(
      `SELECT id, label, price_cents FROM tickets
        WHERE tier = $1 AND status = 'available'
        ORDER BY id
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [tier, quantity],
    );
    if (locked.rowCount! < quantity) {
      // Fewer rows than requested. Either truly not enough tickets, or enough exist but are
      // temporarily locked by in-flight buyers who may yet FAIL payment and release them.
      // Telling those apart matters: "sold out" would be wrong for the second case.
      const { rows } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM tickets WHERE tier = $1 AND status = 'available'`,
        [tier],
      );
      if (Number(rows[0].n) < quantity) {
        throw new AppError(409, 'INSUFFICIENT_AVAILABILITY', `Only ${rows[0].n} ${tier} ticket(s) left`);
      }
      throw new AppError(409, 'CONTENTION', 'High demand: those tickets are being booked by someone else right now. Please try again', true, 1);
    }
    for (const r of locked.rows) {
      claimedTickets.push({ ticketId: r.id, tier, label: r.label, priceCents: r.price_cents });
    }
  }
  const totalCents = claimedTickets.reduce((sum, t) => sum + t.priceCents, 0);

  // ── Step 4: payment (simulated). ──────────────────────────────────────────────────────────
  // Trade-off (README D7): this runs while holding row locks and a pooled connection, bounded by
  // the payment timeout. Production evolution: short txn marks tickets 'held' with held_until,
  // pay outside any txn, then confirm/release (+ expiry sweep).
  // Failure throws -> caller ROLLBACKs -> locks released, the step-1 order row disappears, and
  // a retry with the same key is a fresh attempt.
  await simulatePayment(totalCents, input.simulation, o.paymentTimeoutMs);

  // ── Step 5: commit the sale. ──────────────────────────────────────────────────────────────
  const ids = claimedTickets.map((t) => t.ticketId);
  const updated = await client.query(
    `UPDATE tickets SET status = 'booked', order_id = $1 WHERE id = ANY($2::bigint[]) AND status = 'available'`,
    [orderId, ids],
  );
  // Belt and braces: we hold the locks, so this cannot differ. If it ever does, abort loudly.
  if (updated.rowCount !== ids.length) throw new Error('ticket state changed under lock');
  // order_items.ticket_id UNIQUE is the final backstop: even if locking were bypassed by a bug,
  // the second order's INSERT fails and its transaction rolls back.
  await client.query(`INSERT INTO order_items (order_id, ticket_id) SELECT $1, unnest($2::bigint[])`, [orderId, ids]);
  await client.query(`UPDATE orders SET total_cents = $1 WHERE id = $2`, [totalCents, orderId]);

  return { order: await loadOrder(client, orderId), replayed: false };
}

async function loadOrder(client: PoolClient, orderId: string): Promise<Order> {
  const o = await client.query<{ id: string; total_cents: number; created_at: Date }>(
    `SELECT id, total_cents, created_at FROM orders WHERE id = $1`, [orderId]);
  const items = await client.query<{ id: string; tier: Tier; label: string; price_cents: number }>(
    `SELECT t.id, t.tier, t.label, t.price_cents
       FROM order_items oi JOIN tickets t ON t.id = oi.ticket_id
      WHERE oi.order_id = $1 ORDER BY t.id`, [orderId]);
  return {
    id: o.rows[0].id,
    totalCents: o.rows[0].total_cents,
    createdAt: o.rows[0].created_at.toISOString(),
    items: items.rows.map((r) => ({ ticketId: r.id, tier: r.tier, label: r.label, priceCents: r.price_cents })),
  };
}
