import type { BookingItem, BookingResponse, BookingsResponse, TicketsPage, Tier, TiersResponse } from './types';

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

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
  // Own controller so we can tell "caller cancelled" (silent) from "we timed out" (outcome unknown).
  const controller = new AbortController();
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward);
  let timedOut = false;
  const timer = timeoutMs ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : undefined;

  let res: Response;
  try {
    res = await fetch(path, { ...init, signal: controller.signal });
  } catch (e) {
    if (timedOut) throw new ApiError(0, 'TIMEOUT', 'The server took too long to respond.', true);
    if (signal?.aborted) throw e; // caller cancelled on purpose; not an error to display
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection.', true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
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
  bookings: (userId: string, signal?: AbortSignal) =>
    request<BookingsResponse>('/api/bookings', { headers: { 'X-User-Id': userId } }, signal),
  /**
   * Create a booking. The Idempotency-Key makes retries safe: the server returns the original
   * order instead of booking twice. `simulateFailure` is a demo switch honored by non-production backends.
   */
  book: (p: { userId: string; key: string; items: BookingItem[]; simulateFailure?: boolean }) =>
    request<BookingResponse>(
      '/api/bookings',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': p.userId,
          'Idempotency-Key': p.key,
          ...(p.simulateFailure ? { 'X-Simulate-Payment': 'fail' } : {}),
        },
        body: JSON.stringify({ items: p.items }),
      },
      undefined,
      10_000, // a booking that takes longer than this has an UNKNOWN outcome: retry with the same key
    ),
};
