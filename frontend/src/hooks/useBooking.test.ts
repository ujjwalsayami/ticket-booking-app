import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { api, ApiError } from '../api/client';
import type { BookingItem, BookingResponse } from '../api/types';
import { loadPending } from '../pendingStore';
import { useBooking } from './useBooking';

const items: BookingItem[] = [{ tier: 'VIP', quantity: 1 }];
const otherItems: BookingItem[] = [{ tier: 'GA', quantity: 2 }];
const order = { id: '7', totalCents: 10000, createdAt: new Date().toISOString(), items: [] };
const ok = (replayed = false): BookingResponse => ({ order, replayed });
const fail = (status: number, code: string, retryAfterSeconds?: number) =>
  new ApiError(status, code, 'msg', false, retryAfterSeconds);
const network = () => new ApiError(0, 'NETWORK', 'down', true);

let book: MockInstance<typeof api.book>;
const keys = () => book.mock.calls.map((c) => c[0].key);
const sentItems = () => book.mock.calls.map((c) => c[0].items);
const sleep = () => Promise.resolve(); // no real waiting between REQUEST_IN_PROGRESS polls

const setup = (userId = 'alice') =>
  renderHook(({ u }) => useBooking({ userId: u, sleep }), { initialProps: { u: userId } });

beforeEach(() => { localStorage.clear(); book = vi.spyOn(api, 'book'); });
afterEach(() => vi.restoreAllMocks());

describe('unknown outcome: the SAME key is reused, and a fresh key can never be minted', () => {
  it('network error -> unconfirmed; retry reuses the key; success clears it; the next purchase gets a new key', async () => {
    book.mockRejectedValueOnce(network()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const { result } = setup();

    await act(() => result.current.submit(items));
    expect(result.current.status).toBe('error');
    expect(result.current.unconfirmed).toMatchObject({ items });

    await act(() => result.current.submit([])); // UI retry button passes nothing: the pending attempt is re-sent
    expect(result.current.status).toBe('success');
    expect(keys()[1]).toBe(keys()[0]);
    expect(result.current.unconfirmed).toBeNull();
    expect(loadPending('alice')).toBeNull();

    await act(() => result.current.submit(items)); // a deliberate second purchase
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it('timeout and 5xx (incl. proxy 502) also keep the same key', async () => {
    book.mockRejectedValueOnce(new ApiError(0, 'TIMEOUT', 'slow', true))
        .mockRejectedValueOnce(fail(502, 'UNKNOWN'))
        .mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items));
    await act(() => result.current.submit([]));
    await act(() => result.current.submit([]));
    expect(new Set(keys()).size).toBe(1);
  });

  it('CHANGING THE CART while unconfirmed cannot start a new purchase: the original attempt (same key, same items) is re-sent', async () => {
    book.mockRejectedValueOnce(network()).mockResolvedValueOnce(ok(true));
    const { result } = setup();
    await act(() => result.current.submit(items));
    await act(() => result.current.submit(otherItems)); // caller tries a different cart
    expect(keys()[1]).toBe(keys()[0]);
    expect(sentItems()[1]).toEqual(items); // original body, so the server answers with the original order
  });

  it('the attempt is persisted BEFORE the request completes (write-ahead), and a reload cannot lose the key', async () => {
    let never!: (r: BookingResponse) => void;
    book.mockReturnValueOnce(new Promise<BookingResponse>((r) => { never = r; })); // request hangs / tab dies
    const first = setup();
    act(() => { void first.result.current.submit(items); });

    const stored = loadPending('alice'); // already in storage although no response has arrived
    expect(stored).toMatchObject({ items });
    expect(first.result.current.unconfirmed).toBeNull(); // hidden while the request is in flight
    first.unmount(); // "reload": in-memory state is gone
    never(ok());

    book.mockResolvedValueOnce(ok(true));
    const second = setup(); // fresh page load
    expect(second.result.current.unconfirmed).toMatchObject({ key: stored!.key, items });
    await act(() => second.result.current.submit(otherItems)); // even a different cart cannot dodge it
    expect(book.mock.calls.at(-1)![0]).toMatchObject({ key: stored!.key, items });
  });

  it('a 409 REQUEST_IN_PROGRESS is polled with the same key until the order is returned (200 replay = success)', async () => {
    book.mockRejectedValueOnce(fail(409, 'REQUEST_IN_PROGRESS', 1))
        .mockRejectedValueOnce(fail(409, 'REQUEST_IN_PROGRESS', 1))
        .mockResolvedValueOnce(ok(true));
    const { result } = setup();
    await act(() => result.current.submit(items));
    expect(book).toHaveBeenCalledTimes(3);
    expect(new Set(keys()).size).toBe(1);
    expect(result.current.status).toBe('success');
    expect(result.current.order?.id).toBe('7');
  });

  it('still in progress after the polling budget -> unconfirmed, and the manual retry keeps the key', async () => {
    book.mockRejectedValue(fail(409, 'REQUEST_IN_PROGRESS', 1));
    const { result } = renderHook(() => useBooking({ userId: 'alice', sleep, maxInProgressPolls: 2 }));
    await act(() => result.current.submit(items));
    expect(book).toHaveBeenCalledTimes(3);
    expect(result.current.unconfirmed).not.toBeNull();
    book.mockResolvedValueOnce(ok(true));
    await act(() => result.current.submit([]));
    expect(new Set(keys()).size).toBe(1);
  });
});

describe('definitive failures release the attempt', () => {
  it.each([
    ['402 PAYMENT_FAILED', 402, 'PAYMENT_FAILED'],
    ['409 CONTENTION', 409, 'CONTENTION'],
    ['409 INSUFFICIENT_AVAILABILITY', 409, 'INSUFFICIENT_AVAILABILITY'],
    ['422 VALIDATION_ERROR', 422, 'VALIDATION_ERROR'],
  ])('%s -> nothing pending, nothing stored, next attempt uses a NEW key', async (_n, status, code) => {
    book.mockRejectedValueOnce(fail(status, code)).mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items));
    expect(result.current.status).toBe('error');
    expect(result.current.unconfirmed).toBeNull();
    expect(loadPending('alice')).toBeNull();
    await act(() => result.current.submit(items));
    expect(keys()[1]).not.toBe(keys()[0]);
  });
});

describe('users and discarding', () => {
  it('one user\'s unresolved attempt is never applied to another user, and is restored when switching back', async () => {
    book.mockRejectedValueOnce(network()).mockResolvedValue(ok());
    const { result, rerender } = setup('alice');
    await act(() => result.current.submit(items));
    const aliceKey = keys()[0];

    rerender({ u: 'bob' });
    expect(result.current.unconfirmed).toBeNull();
    await act(() => result.current.submit(items));
    expect(keys()[1]).not.toBe(aliceKey);
    expect(book.mock.calls[1][0].userId).toBe('bob');

    rerender({ u: 'alice' });
    expect(result.current.unconfirmed?.key).toBe(aliceKey);
  });

  it('discardPending is the only way out without a server answer; afterwards the next booking is a new purchase', async () => {
    book.mockRejectedValueOnce(network()).mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items));
    act(() => result.current.discardPending());
    expect(result.current.unconfirmed).toBeNull();
    expect(loadPending('alice')).toBeNull();
    await act(() => result.current.submit(items));
    expect(keys()[1]).not.toBe(keys()[0]);
  });
});

describe('other guards', () => {
  it('ignores a second submit while one is in flight (double-click safety)', async () => {
    let release!: (r: BookingResponse) => void;
    book.mockReturnValueOnce(new Promise<BookingResponse>((r) => { release = r; }));
    const { result } = setup();
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.submit(items);
      void result.current.submit(items); // double click
    });
    expect(book).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);
    await act(async () => { release(ok()); await first; });
    expect(result.current.status).toBe('success');
  });

  it('does nothing for an empty cart when nothing is pending', async () => {
    const { result } = setup();
    await act(() => result.current.submit([]));
    expect(book).not.toHaveBeenCalled();
  });

  it('forwards the simulated-failure flag to the API', async () => {
    book.mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items, true));
    expect(book.mock.calls[0][0]).toMatchObject({ simulateFailure: true, userId: 'alice', items });
  });
});
