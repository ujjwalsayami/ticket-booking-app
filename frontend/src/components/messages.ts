import type { ApiError } from '../api/client';

/** User-facing wording per failure. Tells the user what happened to their money and what to do next. */
export function describeError(err: ApiError, unconfirmed: boolean): string {
  switch (err.code) {
    case 'INSUFFICIENT_AVAILABILITY':
      return `Sorry, not enough tickets are left. ${err.message}. Your order was not placed. Adjust the quantities and try again.`;
    case 'CONTENTION':
      return 'High demand: other buyers are grabbing these tickets right now. Nothing was booked. Please try again.';
    case 'PAYMENT_FAILED':
      return `${err.message}. No tickets were booked.`;
    case 'VALIDATION_ERROR':
    case 'IDEMPOTENCY_KEY_REUSED':
      return `We could not process that order: ${err.message}`;
    default:
      break;
  }
  if (unconfirmed) {
    return 'We could not confirm whether your booking went through. Retrying is safe: you will not be charged twice.';
  }
  return err.message;
}
