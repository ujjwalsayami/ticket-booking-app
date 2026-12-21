import type { BookingItem, Tier, TierInfo } from './api/types';

/** Mirrors the server's per-order cap (MAX_TICKETS_PER_ORDER); the server remains the authority. */
export const MAX_TICKETS_PER_ORDER = 10;

export type Quantities = Partial<Record<Tier, number>>;

export interface SummaryLine { tier: Tier; name: string; quantity: number; unitCents: number; subtotalCents: number }
export interface Summary { lines: SummaryLine[]; totalTickets: number; totalCents: number }

export function summarize(tiers: TierInfo[], q: Quantities): Summary {
  const lines = tiers.flatMap((t) => {
    const quantity = q[t.tier] ?? 0;
    return quantity > 0
      ? [{ tier: t.tier, name: t.name, quantity, unitCents: t.priceCents, subtotalCents: quantity * t.priceCents }]
      : [];
  });
  return {
    lines,
    totalTickets: lines.reduce((n, l) => n + l.quantity, 0),
    totalCents: lines.reduce((n, l) => n + l.subtotalCents, 0),
  };
}

export function canIncrement(tier: Tier, tiers: TierInfo[], q: Quantities): boolean {
  const info = tiers.find((t) => t.tier === tier);
  const total = Object.values(q).reduce((n, v) => n + (v ?? 0), 0);
  return !!info && (q[tier] ?? 0) < info.available && total < MAX_TICKETS_PER_ORDER;
}

/** After availability drops (someone else bought), never leave the cart asking for more than exists. */
export function clampToAvailability(tiers: TierInfo[], q: Quantities): Quantities {
  const out: Quantities = {};
  for (const t of tiers) {
    const v = Math.min(q[t.tier] ?? 0, t.available);
    if (v > 0) out[t.tier] = v;
  }
  return out;
}

export function toItems(q: Quantities): BookingItem[] {
  return (Object.entries(q) as [Tier, number][])
    .filter(([, n]) => n > 0)
    .map(([tier, quantity]) => ({ tier, quantity }));
}
