import request from 'supertest';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';
import { seed } from '../src/db/seed';

export const app = createApp(pool);
export { pool };

/** Fresh, small catalog before each test (fast, and keeps sell-out scenarios cheap). */
export async function resetDb(counts = { VIP: 5, FRONT_ROW: 5, GA: 20 }) {
  await pool.query('TRUNCATE order_items, orders, tickets RESTART IDENTITY CASCADE');
  await seed(pool, counts);
}

type Items = { tier: string; quantity: number }[];

export function book(user: string, key: string, items: Items, headers: Record<string, string> = {}) {
  let r = request(app).post('/api/bookings').set('X-User-Id', user).set('Idempotency-Key', key);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send({ items });
}

export const key = (s: string) => `test-key-${s}`.padEnd(12, '0');

/** Core invariant: no ticket belongs to two orders, and tickets/order_items agree. */
export async function assertInvariants() {
  const dupes = await pool.query('SELECT ticket_id FROM order_items GROUP BY 1 HAVING count(*) > 1');
  const counts = await pool.query(
    `SELECT (SELECT count(*) FROM order_items)::int AS items,
            (SELECT count(*) FROM tickets WHERE status = 'booked')::int AS booked,
            (SELECT count(*) FROM orders WHERE total_cents IS NULL)::int AS null_totals`,
  );
  return { duplicated: dupes.rowCount, ...counts.rows[0] } as { duplicated: number; items: number; booked: number; null_totals: number };
}

export const count = async (sql: string, params: unknown[] = []) =>
  Number((await pool.query(sql, params)).rows[0].n);
