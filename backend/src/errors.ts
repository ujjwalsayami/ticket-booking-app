/**
 * Single error type for every expected failure. The central error handler turns it into
 * the documented body shape: { code, message, retryable }.
 *
 * Status/code map (documented in README):
 *   422 VALIDATION_ERROR | IDEMPOTENCY_KEY_REUSED
 *   409 INSUFFICIENT_AVAILABILITY | CONTENTION | REQUEST_IN_PROGRESS
 *   402 PAYMENT_FAILED
 */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'INSUFFICIENT_AVAILABILITY'
  | 'CONTENTION'
  | 'REQUEST_IN_PROGRESS'
  | 'PAYMENT_FAILED'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable = false,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export const validationError = (message: string) => new AppError(422, 'VALIDATION_ERROR', message);
