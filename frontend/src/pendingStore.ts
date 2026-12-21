import type { BookingItem } from './api/types';

/**
 * An UNRESOLVED booking attempt: we sent (or were about to send) a request and have not seen a
 * definitive answer. It is persisted BEFORE the request leaves the browser (write-ahead), so that
 * a reload, crash or closed tab cannot lose the Idempotency-Key of a request that may have committed.
 * Without this, the next click after a reload would mint a fresh key and could buy the tickets twice.
 */
export interface PendingAttempt { key: string; items: BookingItem[] }

const storageKey = (userId: string) => `ticketing.pending.${userId}`; // per user: keys are scoped per user server-side

export function loadPending(userId: string): PendingAttempt | null {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const p = JSON.parse(raw);
    return typeof p?.key === 'string' && Array.isArray(p?.items) ? (p as PendingAttempt) : null;
  } catch {
    return null; // storage unavailable or corrupt: behave as "nothing pending"
  }
}

export function savePending(userId: string, attempt: PendingAttempt): void {
  try { localStorage.setItem(storageKey(userId), JSON.stringify(attempt)); } catch { /* best effort */ }
}

export function clearPending(userId: string): void {
  try { localStorage.removeItem(storageKey(userId)); } catch { /* best effort */ }
}
