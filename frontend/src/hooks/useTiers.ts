import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { TierInfo } from '../api/types';

const POLL_MS = 5000;

/**
 * Tier prices + remaining counts, refreshed every 5s (polling over WebSockets: simpler, and a
 * display-only number tolerates a few seconds of staleness; correctness is enforced server-side
 * at booking time). Polling pauses while the tab is hidden.
 */
export function useTiers() {
  const [tiers, setTiers] = useState<TierInfo[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const controller = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    try {
      const res = await api.tiers(c.signal);
      setTiers(res.tiers);
      setError(null);
    } catch (e) {
      if (c.signal.aborted) return;
      setError(e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'Something went wrong', true));
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      controller.current?.abort();
    };
  }, [refresh]);

  return { tiers, error, refresh };
}
