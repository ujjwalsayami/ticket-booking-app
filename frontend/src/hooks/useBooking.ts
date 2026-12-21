import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { BookingItem, Order } from '../api/types';
import { newIdempotencyKey, shouldReuseKey } from '../idempotency';
import { clearPending, loadPending, savePending, type PendingAttempt } from '../pendingStore';

export type BookingStatus = 'idle' | 'submitting' | 'waiting' | 'success' | 'error';

interface Options {
  userId: string;
  /** Called after a successful booking (201 or 200 replay) so the page can refresh availability/orders. */
  onSuccess?: (order: Order) => void;
  /** How many times to auto-retry a 409 REQUEST_IN_PROGRESS (same key) before handing back to the user. */
  maxInProgressPolls?: number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Booking with a hard guarantee: a fresh Idempotency-Key is NEVER minted while an earlier attempt's
 * outcome is unknown.
 *
 * The attempt (key + exact items) is stored in `pending` before the request is sent and is cleared
 * only by a definitive answer (success, or a failure that proves nothing was booked). While it is
 * pending, `submit()` can only re-send THAT attempt (same key, same items), whatever the caller
 * passes, and the UI offers nothing else except an explicit, informed "discard". It survives reloads.
 */
export function useBooking({ userId, onSuccess, maxInProgressPolls = 5, sleep = realSleep }: Options) {
  const [status, setStatus] = useState<BookingStatus>('idle');
  const [error, setError] = useState<ApiError | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [pending, setPendingState] = useState<PendingAttempt | null>(() => loadPending(userId));

  // Ref mirrors state so the guard and key logic read the latest value synchronously.
  const pendingRef = useRef<PendingAttempt | null>(pending);
  const inFlight = useRef(false); // synchronous guard: a double-click must not start two attempts

  const setPending = useCallback((p: PendingAttempt | null, forUser: string) => {
    pendingRef.current = p;
    setPendingState(p);
    if (p) savePending(forUser, p); else clearPending(forUser);
  }, []);

  // Switching user: show THAT user's unresolved attempt (if any); never apply one user's key to another.
  useEffect(() => {
    const p = loadPending(userId);
    pendingRef.current = p;
    setPendingState(p);
    setStatus('idle'); setError(null); setOrder(null);
  }, [userId]);

  const submit = useCallback(
    async (items: BookingItem[], simulateFailure = false) => {
      if (inFlight.current) return;
      // Unresolved attempt => re-send exactly it. The caller's `items` are ignored on purpose.
      const attempt: PendingAttempt | null =
        pendingRef.current ?? (items.length > 0 ? { key: newIdempotencyKey(), items } : null);
      if (!attempt) return;
      inFlight.current = true;
      const user = userId;
      setPending(attempt, user); // WRITE-AHEAD: persisted before the request can possibly commit

      setStatus('submitting');
      setError(null);
      setOrder(null);

      try {
        for (let poll = 0; ; poll++) {
          try {
            const res = await api.book({ userId: user, key: attempt.key, items: attempt.items, simulateFailure });
            // 201 (created) and 200 (idempotent replay) are both plain success.
            setPending(null, user);
            setOrder(res.order);
            setStatus('success');
            onSuccess?.(res.order);
            return;
          } catch (e) {
            const err = e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'Something went wrong', true);
            if (err.code === 'REQUEST_IN_PROGRESS' && poll < maxInProgressPolls) {
              setStatus('waiting'); // our earlier attempt is still being processed: ask again, SAME key
              await sleep((err.retryAfterSeconds ?? 1) * 1000);
              continue;
            }
            // Definitive failure proves nothing was booked under this key: safe to forget the attempt.
            // Unknown outcome: keep it (already persisted) so the only way forward is a same-key retry.
            if (!shouldReuseKey(err)) setPending(null, user);
            setError(err);
            setStatus('error');
            return;
          }
        }
      } finally {
        inFlight.current = false;
      }
    },
    [userId, onSuccess, maxInProgressPolls, sleep, setPending],
  );

  /**
   * The user explicitly gives up on an unconfirmed attempt (after checking "My bookings").
   * This is the ONLY way to leave the pending state without a server answer, and it is a deliberate,
   * informed choice: the UI must tell the user the booking may still have gone through.
   */
  const discardPending = useCallback(() => {
    if (inFlight.current) return;
    setPending(null, userId);
    setStatus('idle'); setError(null);
  }, [userId, setPending]);

  const reset = useCallback(() => { setStatus('idle'); setError(null); setOrder(null); }, []);

  const busy = status === 'submitting' || status === 'waiting';
  return {
    status, error, order, submit, reset, busy,
    /** The unresolved attempt the user must retry or explicitly discard (null while a request is in flight). */
    unconfirmed: busy ? null : pending,
    discardPending,
  };
}
