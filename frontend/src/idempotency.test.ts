import { describe, expect, it } from 'vitest';
import { ApiError } from './api/client';
import { newIdempotencyKey, shouldReuseKey } from './idempotency';

const err = (status: number, code: string) => new ApiError(status, code, 'x', false);

describe('shouldReuseKey: reuse when the outcome is unknown/in flight, regenerate when definitive', () => {
  it.each([
    ['network error', err(0, 'NETWORK'), true],
    ['client timeout', err(0, 'TIMEOUT'), true],
    ['409 REQUEST_IN_PROGRESS', err(409, 'REQUEST_IN_PROGRESS'), true],
    ['500 internal error', err(500, 'INTERNAL_ERROR'), true],
    ['502 from the proxy (non-JSON body)', err(502, 'UNKNOWN'), true],
    ['504 gateway timeout', err(504, 'UNKNOWN'), true],
    ['402 PAYMENT_FAILED', err(402, 'PAYMENT_FAILED'), false],
    ['409 CONTENTION', err(409, 'CONTENTION'), false],
    ['409 INSUFFICIENT_AVAILABILITY', err(409, 'INSUFFICIENT_AVAILABILITY'), false],
    ['422 VALIDATION_ERROR', err(422, 'VALIDATION_ERROR'), false],
    ['422 IDEMPOTENCY_KEY_REUSED', err(422, 'IDEMPOTENCY_KEY_REUSED'), false],
  ])('%s -> reuse=%s', (_name, e, expected) => {
    expect(shouldReuseKey(e)).toBe(expected);
  });

  it('generates distinct, valid keys (server accepts 8-128 chars of [A-Za-z0-9_-])', () => {
    const a = newIdempotencyKey();
    expect(a).not.toBe(newIdempotencyKey());
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  });
});
