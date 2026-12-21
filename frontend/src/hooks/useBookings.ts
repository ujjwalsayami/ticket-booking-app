import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Order } from '../api/types';

/** The current user's confirmed orders. Reloads when the user changes or `version` bumps (after a booking). */
export function useBookings(userId: string, version: number) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    const c = new AbortController();
    api.bookings(userId, c.signal)
      .then((r) => { setOrders(r.orders); setError(null); })
      .catch((e) => { if (!c.signal.aborted) setError(e as ApiError); });
    return () => c.abort();
  }, [userId, version]);

  return { orders, error };
}
