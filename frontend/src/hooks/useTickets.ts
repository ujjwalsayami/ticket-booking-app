import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Ticket, Tier } from '../api/types';

/**
 * Available tickets for a tier filter, keyset-paginated ("load more").
 * `version` changes whenever availability changes (from the tiers poll), which restarts the list
 * from page 1 so the user never sees tickets that were just sold.
 */
export function useTickets(tier: Tier | undefined, version: string) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    api.tickets({ tier }, c.signal)
      .then((page) => { setTickets(page.tickets); setCursor(page.nextCursor); setError(null); })
      .catch((e) => { if (!c.signal.aborted) setError(e as ApiError); })
      .finally(() => { if (!c.signal.aborted) setLoading(false); });
    return () => c.abort();
  }, [tier, version]);

  const loadMore = useCallback(async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await api.tickets({ tier, cursor });
      setTickets((prev) => [...prev, ...page.tickets]);
      setCursor(page.nextCursor);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setLoading(false);
    }
  }, [tier, cursor]);

  return { tickets, hasMore: cursor !== null, loading, error, loadMore };
}
