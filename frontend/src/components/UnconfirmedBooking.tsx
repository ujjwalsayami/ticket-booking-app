import { useState } from 'react';
import type { ApiError } from '../api/client';
import type { TierInfo } from '../api/types';
import type { PendingAttempt } from '../pendingStore';
import { summarize } from '../cart';
import { formatUsd } from '../format';
import { describeError } from './messages';

interface Props {
  attempt: PendingAttempt;
  tiers: TierInfo[];
  error: ApiError | null;
  simulateFailure: boolean;
  onRetry: () => void;
  onCheckBookings: () => void;
  onDiscard: () => void;
}

/**
 * Shown while an earlier booking's outcome is unknown (network error, timeout, server error, or the
 * page was closed mid-request). The user cannot start a different booking until this is resolved:
 * a new request would use a new Idempotency-Key and could buy tickets a second time.
 */
export function UnconfirmedBooking({ attempt, tiers, error, onRetry, onCheckBookings, onDiscard }: Props) {
  const [confirming, setConfirming] = useState(false);
  const summary = summarize(tiers, Object.fromEntries(attempt.items.map((i) => [i.tier, i.quantity])));
  const what = summary.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ') || 'your tickets';

  return (
    <div className="unconfirmed" role="alert">
      <strong>Unconfirmed booking: {what} ({formatUsd(summary.totalCents)})</strong>
      <p>
        {error ? describeError(error, true) : 'We could not confirm whether this booking went through.'}{' '}
        Retrying is safe: it asks the server for the result of this same booking, so you cannot be charged twice.
      </p>
      <div className="row">
        <button className="primary" onClick={onRetry}>Retry booking</button>
        <button className="secondary" onClick={onCheckBookings}>Check my bookings</button>
        {!confirming && <button className="link" onClick={() => setConfirming(true)}>Discard…</button>}
      </div>
      {confirming && (
        <div className="discard-confirm">
          <p>
            This booking <strong>may already have been completed</strong>. Check “My bookings” below first.
            If you discard it and book again, you could end up with the tickets twice.
          </p>
          <button className="secondary" onClick={() => setConfirming(false)}>Keep it</button>{' '}
          <button className="danger" onClick={onDiscard}>Discard anyway</button>
        </div>
      )}
    </div>
  );
}
