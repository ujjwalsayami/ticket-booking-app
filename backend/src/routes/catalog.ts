import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { TIER_NAMES, TIER_ORDER, type Tier } from '../domain/tiers';

export function catalogRouter(pool: Pool): Router {
  const r = Router();

  // Per-tier price and remaining quantity.
  // Display-only: `available` also counts rows currently locked by in-flight buyers (they may
  // still fail payment and come back), and count(*) is O(rows). At scale this becomes a counter
  // table or cache with eventual consistency; booking correctness never depends on this number.
  r.get('/tiers', async (_req, res, next) => {
    try {
      const { rows } = await pool.query<{ tier: Tier; price_cents: number; available: string; total: string }>(
        `SELECT tier, min(price_cents) AS price_cents,
                count(*) FILTER (WHERE status = 'available') AS available,
                count(*) AS total
           FROM tickets GROUP BY tier`,
      );
      const byTier = new Map(rows.map((row) => [row.tier, row]));
      const tiers = TIER_ORDER.flatMap((tier) => {
        const row = byTier.get(tier);
        return row
          ? [{ tier, name: TIER_NAMES[tier], priceCents: row.price_cents, available: Number(row.available), total: Number(row.total) }]
          : [];
      });
      res.json({ currency: 'USD', tiers });
    } catch (e) { next(e); }
  });

  const ticketsQuery = z.object({
    tier: z.enum(TIER_ORDER).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.coerce.number().int().min(0).default(0),
  });

  // Available tickets, keyset-paginated by id (no OFFSET, so deep pages stay cheap and stable).
  // Served by the partial index tickets_available_idx (tier, id) WHERE status='available'.
  r.get('/tickets', async (req, res, next) => {
    try {
      const q = ticketsQuery.parse(req.query);
      const { rows } = await pool.query(
        `SELECT id, tier, label, price_cents AS "priceCents"
           FROM tickets
          WHERE status = 'available' AND id > $2 AND ($1::text IS NULL OR tier = $1)
          ORDER BY id
          LIMIT $3`,
        [q.tier ?? null, q.cursor, q.limit + 1], // fetch one extra row to know if there is a next page
      );
      const hasMore = rows.length > q.limit;
      const tickets = hasMore ? rows.slice(0, q.limit) : rows;
      res.json({ tickets, nextCursor: hasMore ? tickets[tickets.length - 1].id : null });
    } catch (e) { next(e); }
  });

  return r;
}
