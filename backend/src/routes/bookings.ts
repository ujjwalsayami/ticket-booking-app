import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { config } from '../config';
import { TIER_ORDER } from '../domain/tiers';
import { validationError } from '../errors';
import { requireUser } from '../middleware/user';
import { simulationFromHeaders } from '../services/paymentSimulator';
import { bookTickets } from '../services/bookingService';

const bookingBody = z
  .object({
    items: z
      .array(z.object({ tier: z.enum(TIER_ORDER), quantity: z.number().int().min(1).max(config.maxTicketsPerOrder) }))
      .min(1),
  })
  .superRefine((body, ctx) => {
    // Duplicate tiers are rejected (not merged): one request must not be able to smuggle in more
    // than the per-order cap, and the intent of {VIP:2, VIP:3} is ambiguous.
    const tiers = body.items.map((i) => i.tier);
    if (new Set(tiers).size !== tiers.length) ctx.addIssue({ code: 'custom', message: 'each tier may appear only once' });
    if (body.items.reduce((n, i) => n + i.quantity, 0) > config.maxTicketsPerOrder) {
      ctx.addIssue({ code: 'custom', message: `at most ${config.maxTicketsPerOrder} tickets per order` });
    }
  });

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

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

  // Create a booking. Requires Idempotency-Key so client retries can never double-book/charge.
  // 201 = created, 200 = idempotent replay of an earlier identical request (both are success).
  r.post('/', async (req, res, next) => {
    try {
      const key = req.header('Idempotency-Key');
      if (!key || !IDEMPOTENCY_KEY.test(key)) {
        throw validationError('Idempotency-Key header is required (8-128 chars: letters, digits, _ -)');
      }
      const body = bookingBody.parse(req.body);
      const { order, replayed } = await bookTickets(pool, {
        userId: res.locals.userId,
        idempotencyKey: key,
        items: body.items,
        simulation: simulationFromHeaders((h) => req.header(h)),
      });
      res.status(replayed ? 200 : 201).json({ order, replayed });
    } catch (e) { next(e); }
  });
  return r;
}
