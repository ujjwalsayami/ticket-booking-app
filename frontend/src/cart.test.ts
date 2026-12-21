import { describe, expect, it } from 'vitest';
import type { TierInfo } from './api/types';
import { canIncrement, clampToAvailability, MAX_TICKETS_PER_ORDER, summarize, toItems } from './cart';

const tiers: TierInfo[] = [
  { tier: 'VIP', name: 'VIP', priceCents: 10000, available: 3, total: 50 },
  { tier: 'FRONT_ROW', name: 'Front Row', priceCents: 5000, available: 0, total: 200 },
  { tier: 'GA', name: 'General Admission', priceCents: 1000, available: 750, total: 750 },
];

describe('cart', () => {
  it('summarizes lines and totals in cents (VIP $100, Front Row $50, GA $10)', () => {
    const s = summarize(tiers, { VIP: 2, GA: 3 });
    expect(s.totalTickets).toBe(5);
    expect(s.totalCents).toBe(2 * 10000 + 3 * 1000);
    expect(s.lines.map((l) => l.tier)).toEqual(['VIP', 'GA']);
  });

  it('ignores zero quantities', () => {
    expect(summarize(tiers, { VIP: 0 }).lines).toEqual([]);
    expect(toItems({ VIP: 0, GA: 2 })).toEqual([{ tier: 'GA', quantity: 2 }]);
  });

  it('blocks increments beyond availability (sold-out tier, last tickets)', () => {
    expect(canIncrement('FRONT_ROW', tiers, {})).toBe(false);
    expect(canIncrement('VIP', tiers, { VIP: 2 })).toBe(true);
    expect(canIncrement('VIP', tiers, { VIP: 3 })).toBe(false);
  });

  it('blocks increments beyond the per-order cap across tiers', () => {
    expect(canIncrement('GA', tiers, { GA: MAX_TICKETS_PER_ORDER - 1 })).toBe(true);
    expect(canIncrement('GA', tiers, { GA: 6, VIP: 3, })).toBe(true); // 9 total
    expect(canIncrement('GA', tiers, { GA: 7, VIP: 3 })).toBe(false); // already 10
  });

  it('clamps the cart when availability drops underneath the user', () => {
    expect(clampToAvailability(tiers, { VIP: 5, FRONT_ROW: 2, GA: 4 })).toEqual({ VIP: 3, GA: 4 });
  });
});
