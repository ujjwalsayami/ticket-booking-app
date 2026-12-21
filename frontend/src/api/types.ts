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

export interface BookingItem { tier: Tier; quantity: number }
export interface OrderItem { ticketId: string; tier: Tier; label: string; priceCents: number }
export interface Order { id: string; totalCents: number; createdAt: string; items: OrderItem[] }
/** `replayed: true` (HTTP 200) means an earlier identical request already succeeded: still a success. */
export interface BookingResponse { order: Order; replayed: boolean }
export interface BookingsResponse { orders: Order[] }
