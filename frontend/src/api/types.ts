export type Tier = 'VIP' | 'FRONT_ROW' | 'GA';

export interface TierInfo {
  tier: Tier;
  name: string;
  priceCents: number;
  available: number;
  total: number;
}
export interface TiersResponse { currency: 'USD'; tiers: TierInfo[] }

export interface Ticket { id: string; tier: Tier; label: string; priceCents: number }
export interface TicketsPage { tickets: Ticket[]; nextCursor: string | null }
