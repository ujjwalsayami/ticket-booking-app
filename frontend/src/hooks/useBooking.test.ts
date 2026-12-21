import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { api, ApiError } from '../api/client';
import type { BookingItem, BookingResponse } from '../api/types';
import { useBooking } from './useBooking';

const items: BookingItem[] = [{ tier: 'VIP', quantity: 1 }];
const order = { id: '7', totalCents: 10000, createdAt: new Date().toISOString(), items: [] };
const ok = (replayed = false): BookingResponse => ({ order, replayed });
const fail = (status: number, code: string, retryAfterSeconds?: number) =>
  new ApiError(status, code, 'msg', false, retryAfterSeconds);

let book: MockInstance<typeof api.book>;
const keys = () => book.mock.calls.map((c) => c[0].key);
const sleep = () => Promise.resolve(); // no real waiting between REQUEST_IN_PROGRESS polls

const setup = (userId = 'alice') => renderHook(({ u }) => useBooking({ userId: u, sleep }), { initialProps: { u: userId } });

beforeEach(() => { book = vi.spyOn(api, 'book'); });
afterEach(() => vi.restoreAllMocks());

describe('useBooking idempotency-key handling', () => {
  it('REUSES the key after a network error, then uses a NEW key for the next booking after success', async () => {
    book.mockRejectedValueOnce(new ApiError(0, 'NETWORK', 'down', true)).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const { result } = setup();

    await act(() => result.current.submit(items));
    expect(result.current.status).toBe('error');
    expect(result.current.retrySafe).toBe(true); // UI offers a safe retry

    await act(() => result.current.submit(items)); // retry of the same cart
    expect(result.current.status).toBe('success');
    expect(keys()[1]).toBe(keys()[0]); // same key: server returns the original order, no double purchase

    await act(() => result.current.submit(items)); // a deliberate second purchase
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it('REUSES the key after a timeout and after a 5xx (outcome unknown)', async () => {
    book.mockRejectedValueOnce(new ApiError(0, 'TIMEOUT', 'slow', true))
        .mockRejectedValueOnce(fail(502, 'UNKNOWN'))
        .mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items));
    await act(() => result.current.submit(items));
    await act(() => result.current.submit(items));
    expect(new Set(keys()).size).toBe(1);
  });

  it.each([
    ['402 PAYMENT_FAILED', 402, 'PAYMENT_FAILED'],
    ['409 CONTENTION', 409, 'CONTENTION'],
    ['409 INSUFFICIENT_AVAILABILITY', 409, 'INSUFFICIENT_AVAILABILITY'],
    ['422 VALIDATION_ERROR', 422, 'VALIDATION_ERROR'],
  ])('uses a NEW key after a definitive failure: %s', async (_n, status, code) => {
    book.mockRejectedValueOnce(fail(status, code)).mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items));
    expect(result.current.status).toBe('error');
    expect(result.current.retrySafe).toBe(false);
    await act(() => result.current.submit(items));
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('on 409 REQUEST_IN_PROGRESS keeps asking with the SAME key until the order is returned', async () => {
    book.mockRejectedValueOnce(fail(409, 'REQUEST_IN_PROGRESS', 1))
        .mockRejectedValueOnce(fail(409, 'REQUEST_IN_PROGRESS', 1))
        .mockResolvedValueOnce(ok(true)); // 200 replay of the first attempt
    const { result } = setup();
    await act(() => result.current.submit(items));
    expect(book).toHaveBeenCalledTimes(3);
    expect(new Set(keys()).size).toBe(1);
    expect(result.current.status).toBe('success'); // a 200 replay is success, same as 201
    expect(result.current.order?.id).toBe('7');
  });

  it('if the order is still in progress after the polling budget, hands back a SAFE retry with the same key', async () => {
    book.mockRejectedValue(fail(409, 'REQUEST_IN_PROGRESS', 1));
    const { result } = renderHook(() => useBooking({ userId: 'alice', sleep, maxInProgressPolls: 2 }));
    await act(() => result.current.submit(items));
    expect(book).toHaveBeenCalledTimes(3); // 1 + 2 polls
    expect(result.current.status).toBe('error');
    expect(result.current.retrySafe).toBe(true);
    book.mockResolvedValueOnce(ok(true));
    await act(() => result.current.submit(items));
    expect(new Set(keys()).size).toBe(1);
  });

  it('uses a NEW key when the cart changes after an unknown outcome (different purchase)', async () => {
    book.mockRejectedValueOnce(new ApiError(0, 'NETWORK', 'down', true)).mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items));
    await act(() => result.current.submit([{ tier: 'GA', quantity: 2 }]));
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('uses a NEW key when the user changes after an unknown outcome', async () => {
    book.mockRejectedValueOnce(new ApiError(0, 'NETWORK', 'down', true)).mockResolvedValueOnce(ok());
    const { result, rerender } = setup('alice');
    await act(() => result.current.submit(items));
    rerender({ u: 'bob' });
    await act(() => result.current.submit(items));
    expect(keys()[1]).not.toBe(keys()[0]);
  });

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

  it('forwards the simulated-failure flag to the API', async () => {
    book.mockResolvedValueOnce(ok());
    const { result } = setup();
    await act(() => result.current.submit(items, true));
    expect(book.mock.calls[0][0]).toMatchObject({ simulateFailure: true, userId: 'alice', items });
  });
});
