import { Router } from 'express';
import type { Pool } from 'pg';
import { requireUser } from '../middleware/user';

export function bookingsRouter(pool: Pool): Router {
  const r = Router();
  r.use(requireUser);

  // The current user's confirmed orders (identity from X-User-Id).
  // Only committed orders are visible, so an in-flight booking never shows up half-built.
  r.get('/', async (_req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT o.id, o.total_cents AS "totalCents", o.created_at AS "createdAt",
                json_agg(json_build_object('ticketId', t.id, 'tier', t.tier, 'label', t.label,
                                           'priceCents', t.price_cents) ORDER BY t.id) AS items
           FROM orders o
           JOIN order_items oi ON oi.order_id = o.id
           JOIN tickets t ON t.id = oi.ticket_id
          WHERE o.user_id = $1
          GROUP BY o.id
          ORDER BY o.id DESC`,
        [res.locals.userId],
      );
      res.json({ orders: rows });
    } catch (e) { next(e); }
  });

  // POST / (create booking) is added in the next stage.
  return r;
}
