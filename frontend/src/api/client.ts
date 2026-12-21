import type { TicketsPage, Tier, TiersResponse } from './types';

/** Every failure surfaces as ApiError, so UI code handles one shape (server errors and network errors alike). */
export class ApiError extends Error {
  constructor(
    public readonly status: number, // 0 = network error / timeout (outcome unknown)
    public readonly code: string,
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, signal });
  } catch (e) {
    if (signal?.aborted) throw e; // caller cancelled on purpose; not an error to display
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection.', true);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const retryAfter = Number(res.headers.get('Retry-After'));
    throw new ApiError(
      res.status,
      body?.code ?? 'UNKNOWN',
      body?.message ?? `Request failed (${res.status})`,
      body?.retryable ?? false,
      retryAfter > 0 ? retryAfter : undefined,
    );
  }
  return body as T;
}

export const api = {
  tiers: (signal?: AbortSignal) => request<TiersResponse>('/api/tiers', {}, signal),
  tickets: (p: { tier?: Tier; cursor?: string | null; limit?: number }, signal?: AbortSignal) => {
    const q = new URLSearchParams();
    if (p.tier) q.set('tier', p.tier);
    if (p.cursor) q.set('cursor', p.cursor);
    q.set('limit', String(p.limit ?? 24));
    return request<TicketsPage>(`/api/tickets?${q}`, {}, signal);
  },
};
