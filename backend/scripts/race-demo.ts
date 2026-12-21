/**
 * Race demo: fires many simultaneous bookings at a RUNNING backend, then proves from the
 * database that no ticket was sold twice.
 *
 *   docker compose up -d            # backend on :4000, Postgres on :5432
 *   npm run race-demo -- --reset    # --reset restores all tickets and deletes all orders first
 *   npm run reset-db                # --reset-only: restore the full catalog and exit, no demo
 *
 * "Reset" = delete all orders, mark every ticket available, AND re-run the idempotent seed so tickets
 * that were deleted by hand (e.g. to stage a last-ticket race) come back. Tier sizes follow SEED_* env.
 *
 * Env: API_URL (default http://localhost:4000), DATABASE_URL, BUYERS (default 80), QTY (default 2),
 * TIER (VIP | FRONT_ROW | GA, default VIP).
 * The demo wipes bookings with --reset: use it on the dev database only.
 */
import { Pool } from 'pg';
import { seed } from '../src/db/seed';

const API = process.env.API_URL ?? 'http://localhost:4000';
const DB = process.env.DATABASE_URL ?? 'postgres://ticketing:ticketing@localhost:5432/ticketing';
const BUYERS = Number(process.env.BUYERS ?? 80);
const QTY = Number(process.env.QTY ?? 2);
const TIER = process.env.TIER ?? 'VIP';
if (!['VIP', 'FRONT_ROW', 'GA'].includes(TIER)) {
  console.error(`TIER must be VIP, FRONT_ROW or GA (got "${TIER}")`);
  process.exit(1);
}

async function main() {
  const pool = new Pool({ connectionString: DB, max: 2 });
  const resetOnly = process.argv.includes('--reset-only');
  if (resetOnly || process.argv.includes('--reset')) {
    // Not TRUNCATE ... CASCADE: the tickets->orders foreign key would make that wipe tickets too.
    await pool.query(`UPDATE tickets SET status = 'available', order_id = NULL`);
    await pool.query('DELETE FROM order_items');
    await pool.query('DELETE FROM orders');
    await seed(pool); // re-adds any tickets that were deleted; no-op for ones that still exist
    console.log('reset: full catalog restored, all tickets available, no orders\n');
    if (resetOnly) {
      await pool.end();
      return;
    }
  }

  const available = Number(
    (await pool.query(`SELECT count(*) n FROM tickets WHERE tier = $1 AND status = 'available'`, [TIER])).rows[0].n,
  );
  if (available === 0) {
    console.error(`No ${TIER} tickets available. Re-run with --reset (or seed the database) first.`);
    process.exit(1);
  }
  console.log(`${BUYERS} buyers each want ${QTY} ${TIER} tickets at the same instant; ${available} are available.`);
  const bestOrders = Math.floor(available / QTY);
  console.log(`Best possible outcome: ${bestOrders} successful orders (${bestOrders} x ${QTY} = ${bestOrders * QTY} tickets sold).\n`);

  const run = Date.now();
  const started = performance.now();
  const results = await Promise.all(
    Array.from({ length: BUYERS }, async (_, i) => {
      const t0 = performance.now();
      const res = await fetch(`${API}/api/bookings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': `demo-${i}`,
          'Idempotency-Key': `race-demo-${run}-${i}`,
        },
        body: JSON.stringify({ items: [{ tier: TIER, quantity: QTY }] }),
      });
      const body: any = await res.json();
      return { status: res.status, code: body.code as string | undefined, ms: performance.now() - t0 };
    }),
  );
  const wall = performance.now() - started;

  const histogram = new Map<string, number>();
  for (const r of results) {
    const k = `${r.status}${r.code ? ' ' + r.code : ''}`;
    histogram.set(k, (histogram.get(k) ?? 0) + 1);
  }
  console.log('responses (one per buyer; each request is one order of ' + QTY + ' ticket' + (QTY > 1 ? 's' : '') + '):');
  for (const [k, v] of [...histogram].sort()) console.log(`  ${k.padEnd(34)} ${v}`);
  const lat = results.map((r) => r.ms).sort((a, b) => a - b);
  console.log(`latency: p50 ${lat[Math.floor(lat.length * 0.5)].toFixed(0)}ms, p95 ${lat[Math.floor(lat.length * 0.95)].toFixed(0)}ms, wall ${wall.toFixed(0)}ms\n`);

  const successes = results.filter((r) => r.status === 201).length;
  const dupes = (await pool.query('SELECT ticket_id FROM order_items GROUP BY 1 HAVING count(*) > 1')).rowCount;
  const sold = Number((await pool.query(`SELECT count(*) n FROM tickets WHERE tier = $1 AND status = 'booked'`, [TIER])).rows[0].n);
  const items = Number((await pool.query('SELECT count(*) n FROM order_items')).rows[0].n);
  const orders = Number((await pool.query('SELECT count(*) n FROM orders')).rows[0].n);

  const checks: [string, boolean][] = [
    ['no ticket appears in two orders', dupes === 0],
    ['sold tickets == order_items rows', sold === items],
    ['sold tickets == successful orders x quantity', sold === successes * QTY],
    ['orders table == successful requests', orders === successes],
    ['never sold more than available', sold <= available],
    ['no 5xx responses', results.every((r) => r.status < 500)],
  ];
  console.log(`result: ${successes} orders succeeded = ${sold} tickets sold; ${available - sold} ${TIER} tickets left\n`);
  console.log('invariants:');
  for (const [name, ok] of checks) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
  await pool.end();
  if (checks.some(([, ok]) => !ok)) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
