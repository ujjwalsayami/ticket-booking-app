import { ApiError } from './api/client';

/**
 * THE client-side idempotency rule (one place, unit-tested).
 *
 * A booking attempt carries an Idempotency-Key. After a failed attempt the next attempt must
 * either REUSE that key or use a NEW one:
 *
 *  - Outcome UNKNOWN or still IN FLIGHT  -> reuse the key. The first attempt may have committed (we just
 *    never saw the response, or the server is still working). Reusing the key makes the server return
 *    that order instead of selling a second set of tickets. Using a new key here could double-purchase.
 *      network error / timeout (status 0), 409 REQUEST_IN_PROGRESS, and any 5xx/unknown reply
 *      (e.g. a proxy 502/504: we cannot tell whether the booking committed).
 *
 *  - DEFINITIVE failure -> use a new key. The server told us nothing was booked, and the old key is
 *    bound to the old request body, so reusing it could only produce IDEMPOTENCY_KEY_REUSED confusion.
 *      402 PAYMENT_FAILED, 409 CONTENTION, 409 INSUFFICIENT_AVAILABILITY, 422 (validation, key reuse).
 *
 * Success (201, or 200 replay) is handled by the caller: it always starts a fresh key next time.
 *
 * "New key after definitive failure" is only half of the guarantee. The other half lives in
 * useBooking/pendingStore: while an attempt is unresolved it is persisted (surviving reloads) and
 * NOTHING can mint a fresh key, not editing the cart, not reloading the page.
 */
export function shouldReuseKey(error: ApiError): boolean {
  if (error.status === 0) return true; // network error or timeout
  if (error.code === 'REQUEST_IN_PROGRESS') return true;
  if (error.status >= 500) return true;
  return false;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; // non-secure-context fallback
}
