import { useCallback, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { BookingItem, Order } from '../api/types';
import { newIdempotencyKey, shouldReuseKey } from '../idempotency';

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

export function useBooking({ userId, onSuccess, maxInProgressPolls = 5, sleep = realSleep }: Options) {
  const [status, setStatus] = useState<BookingStatus>('idle');
  const [error, setError] = useState<ApiError | null>(null);
  const [order, setOrder] = useState<Order | null>(null);

  // The key of an attempt whose outcome we do not know yet. null => next attempt gets a fresh key.
  const pendingKey = useRef<string | null>(null);
  const pendingSignature = useRef<string>('');
  const inFlight = useRef(false); // synchronous guard: a double-click must not start two attempts

  const submit = useCallback(
    async (items: BookingItem[], simulateFailure = false) => {
      if (inFlight.current || items.length === 0) return;
      inFlight.current = true;

      // A retry may only reuse the key if it is the SAME request (same user + same cart). The server
      // would reject a changed body with IDEMPOTENCY_KEY_REUSED, and it would be a different purchase.
      const signature = JSON.stringify({ userId, items });
      if (signature !== pendingSignature.current) pendingKey.current = null;
      const key = pendingKey.current ?? newIdempotencyKey();
      pendingKey.current = key;
      pendingSignature.current = signature;

      setStatus('submitting');
      setError(null);
      setOrder(null);

      try {
        for (let poll = 0; ; poll++) {
          try {
            const res = await api.book({ userId, key, items, simulateFailure });
            // 201 (created) and 200 (idempotent replay) are both plain success.
            pendingKey.current = null;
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
            if (!shouldReuseKey(err)) pendingKey.current = null; // definitive failure: next attempt is new
            setError(err);
            setStatus('error');
            return;
          }
        }
      } finally {
        inFlight.current = false;
      }
    },
    [userId, onSuccess, maxInProgressPolls, sleep],
  );

  const reset = useCallback(() => { setStatus('idle'); setError(null); setOrder(null); }, []);

  /** True when the last failure left the outcome unknown, so a retry is safe and will not double-charge. */
  const retrySafe = status === 'error' && pendingKey.current !== null;

  return { status, error, order, submit, reset, busy: status === 'submitting' || status === 'waiting', retrySafe };
}
