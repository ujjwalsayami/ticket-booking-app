import type { Pool } from 'pg';
import { pool } from './pool';

export const TIERS = {
  VIP: { prefix: 'VIP', priceCents: 10000, count: Number(process.env.SEED_VIP ?? 50) },
  FRONT_ROW: { prefix: 'FR', priceCents: 5000, count: Number(process.env.SEED_FRONT_ROW ?? 200) },
  GA: { prefix: 'GA', priceCents: 1000, count: Number(process.env.SEED_GA ?? 750) },
} as const;

/**
 * Idempotent seed: ON CONFLICT (tier, label) DO NOTHING means running it twice, or
 * two backends starting concurrently, never duplicates tickets (unlike an
 * "only if table is empty" check, which would race).
 */
export async function seed(p: Pool = pool, counts?: Partial<Record<keyof typeof TIERS, number>>): Promise<void> {
  for (const [tier, t] of Object.entries(TIERS)) {
    const count = counts?.[tier as keyof typeof TIERS] ?? t.count;
    await p.query(
      `INSERT INTO tickets (tier, label, price_cents)
       SELECT $1, $2 || '-' || lpad(n::text, 3, '0'), $3
       FROM generate_series(1, $4::int) AS n
       ON CONFLICT (tier, label) DO NOTHING`,
      [tier, t.prefix, t.priceCents, count],
    );
  }
}

if (require.main === module) {
  seed()
    .then(() => console.log('seeded'))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => pool.end());
}
