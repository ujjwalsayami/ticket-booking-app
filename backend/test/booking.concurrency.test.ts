import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { bookTickets } from '../src/services/bookingService';
import { app, assertInvariants, book, count, key, pool, resetDb } from './helpers';

beforeEach(() => resetDb());

describe('no double-booking under races', () => {
  it('sells exactly the last M tickets to N concurrent buyers', async () => {
    // 5 VIP tickets, 30 different users each trying to take 1 at the same instant.
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => book(`user${i}`, key(`last-${i}`), [{ tier: 'VIP', quantity: 1 }])),
    );
    const ok = results.filter((r) => r.status === 201);
    expect(ok).toHaveLength(5);
    // everyone else was told "no" with a 409, never a 500
    for (const r of results.filter((r) => r.status !== 201)) expect(r.status).toBe(409);

    const soldIds = ok.flatMap((r) => r.body.order.items.map((i: { ticketId: string }) => i.ticketId));
    expect(new Set(soldIds).size).toBe(5); // 5 distinct tickets
    expect(await assertInvariants()).toMatchObject({ duplicated: 0, items: 5, booked: 5, null_totals: 0 });
    expect(await count(`SELECT count(*) n FROM tickets WHERE tier='VIP' AND status='available'`)).toBe(0);
  });

  it('never oversells when orders are bigger than 1 (all-or-nothing per order)', async () => {
    // 5 VIP, 10 buyers want 2 each: at most 2 orders fit (4 tickets), 1 ticket is left over.
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => book(`user${i}`, key(`pair-${i}`), [{ tier: 'VIP', quantity: 2 }])),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(await assertInvariants()).toMatchObject({ duplicated: 0, items: 4, booked: 4 });
  });

  it('two concurrent requests with the SAME idempotency key create exactly one order', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => book('alice', key('same'), [{ tier: 'VIP', quantity: 1 }])),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results) expect([200, 201]).toContain(r.status);
    expect(new Set(results.map((r) => r.body.order.id)).size).toBe(1);
    expect(await count('SELECT count(*) n FROM orders')).toBe(1);
    expect(await assertInvariants()).toMatchObject({ duplicated: 0, items: 1, booked: 1 });
  });

  it('a same-key request arriving while the first is mid-payment gets REQUEST_IN_PROGRESS, never CONTENTION or 500', async () => {
    // Payment takes 800ms; lock_timeout is 300ms, so the second request's wait on the first
    // transaction's unique-index entry times out (SQLSTATE 55P03).
    const slow = book('alice', key('slow'), [{ tier: 'VIP', quantity: 1 }], { 'X-Simulate-Payment-Delay-Ms': '800' });
    const first = slow.then((r) => r); // start immediately
    await new Promise((r) => setTimeout(r, 150)); // let the first claim the key

    const second = await book('alice', key('slow'), [{ tier: 'VIP', quantity: 1 }]);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: 'REQUEST_IN_PROGRESS', retryable: true });
    expect(second.headers['retry-after']).toBe('1');

    const firstRes = await first;
    expect(firstRes.status).toBe(201);

    // Retrying with the SAME key now returns the first order: no second purchase happened.
    const third = await book('alice', key('slow'), [{ tier: 'VIP', quantity: 1 }]);
    expect(third.status).toBe(200);
    expect(third.body.order.id).toBe(firstRes.body.order.id);
    expect(await count('SELECT count(*) n FROM orders')).toBe(1);
    expect(await assertInvariants()).toMatchObject({ items: 1, booked: 1 });
  });

  it('with a generous lock_timeout the in-flight duplicate simply waits and replays the winner', async () => {
    const input = (u: string) => ({ userId: u, idempotencyKey: key('wait'), items: [{ tier: 'VIP' as const, quantity: 1 }] });
    const first = bookTickets(pool, { ...input('alice'), simulation: { delayMs: 500 } }, { lockTimeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 100));
    const second = await bookTickets(pool, input('alice'), { lockTimeoutMs: 5000 });
    const firstRes = await first;
    expect(firstRes.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.order.id).toBe(firstRes.order.id);
  });
});

describe('contention vs sold out', () => {
  it('rows locked by another in-flight buyer give retryable CONTENTION; true sell-out gives INSUFFICIENT_AVAILABILITY', async () => {
    // Deterministic lock: this test acts as the "other buyer" and holds every VIP row locked.
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query(`SELECT id FROM tickets WHERE tier = 'VIP' FOR UPDATE`);
    try {
      const r = await book('alice', key('cont'), [{ tier: 'VIP', quantity: 1 }]);
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'CONTENTION', retryable: true });
      expect(r.headers['retry-after']).toBe('1');
    } finally {
      await holder.query('ROLLBACK'); // the other buyer "failed payment": rows come back
      holder.release();
    }
    // Nothing was left behind by the failed attempts, and the tickets are bookable again.
    expect(await count('SELECT count(*) n FROM orders')).toBe(0);
    const ok = await book('alice', key('cont2'), [{ tier: 'VIP', quantity: 5 }]);
    expect(ok.status).toBe(201);

    const soldOut = await book('bob', key('sold'), [{ tier: 'VIP', quantity: 1 }]);
    expect(soldOut.status).toBe(409);
    expect(soldOut.body).toMatchObject({ code: 'INSUFFICIENT_AVAILABILITY', retryable: false });
  });
});

describe('server-side stays consistent', () => {
  it('multi-tier orders are all-or-nothing', async () => {
    // VIP is plentiful but GA only has 3: asking for 4 GA must book NO VIP either.
    await resetDb({ VIP: 5, FRONT_ROW: 5, GA: 3 });
    const r = await book('alice', key('multi'), [{ tier: 'VIP', quantity: 1 }, { tier: 'GA', quantity: 4 }]);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('INSUFFICIENT_AVAILABILITY');
    expect(await count(`SELECT count(*) n FROM tickets WHERE status = 'booked'`)).toBe(0);
    expect(await count('SELECT count(*) n FROM orders')).toBe(0); // even the claimed order row rolled back
  });

  it('GET /api/bookings and /api/tiers reflect the sale', async () => {
    const r = await book('alice', key('view'), [{ tier: 'VIP', quantity: 2 }, { tier: 'GA', quantity: 1 }]);
    expect(r.status).toBe(201);
    expect(r.body.order.totalCents).toBe(21000);

    const mine = await request(app).get('/api/bookings').set('X-User-Id', 'alice');
    expect(mine.body.orders).toHaveLength(1);
    expect(mine.body.orders[0].items).toHaveLength(3);
    const bobs = await request(app).get('/api/bookings').set('X-User-Id', 'bob');
    expect(bobs.body.orders).toHaveLength(0);

    const tiers = await request(app).get('/api/tiers');
    const by = Object.fromEntries(tiers.body.tiers.map((t: { tier: string; available: number }) => [t.tier, t.available]));
    expect(by).toEqual({ VIP: 3, FRONT_ROW: 5, GA: 19 });
  });
});
