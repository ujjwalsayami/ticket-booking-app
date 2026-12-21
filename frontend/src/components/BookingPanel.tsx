import { useEffect, useState } from 'react';
import type { TierInfo } from '../api/types';
import { canIncrement, clampToAvailability, summarize, toItems, type Quantities } from '../cart';
import { useBooking } from '../hooks/useBooking';
import { formatUsd } from '../format';
import { describeError } from './messages';
import { UnconfirmedBooking } from './UnconfirmedBooking';

interface Props {
  tiers: TierInfo[];
  userId: string;
  /** Re-fetch availability (after a sale or a failed attempt). */
  refreshTiers: () => void;
  /** Called after a confirmed booking so "My bookings" reloads. */
  onBooked: () => void;
}

export function BookingPanel({ tiers, userId, refreshTiers, onBooked }: Props) {
  const [quantities, setQuantities] = useState<Quantities>({});
  const [simulateFailure, setSimulateFailure] = useState(false);
  const booking = useBooking({
    userId,
    onSuccess: () => { setQuantities({}); refreshTiers(); onBooked(); },
  });

  // Someone else may have bought tickets while we were choosing: never ask for more than exist.
  useEffect(() => { setQuantities((q) => clampToAvailability(tiers, q)); }, [tiers]);
  // Refresh counts after any failure so the user sees why (e.g. sold out).
  useEffect(() => { if (booking.status === 'error') refreshTiers(); }, [booking.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const summary = summarize(tiers, quantities);
  const change = (tier: TierInfo['tier'], delta: number) => {
    if (booking.status === 'success' || booking.status === 'error') booking.reset();
    setQuantities((q) => {
      const next = Math.max(0, (q[tier] ?? 0) + delta);
      return { ...q, [tier]: next };
    });
  };

  const label =
    booking.status === 'submitting' ? 'Booking…'
    : booking.status === 'waiting' ? 'Still processing…'
    : summary.totalTickets === 0 ? 'Select tickets'
    : `Book ${summary.totalTickets} ticket${summary.totalTickets > 1 ? 's' : ''} · ${formatUsd(summary.totalCents)}`;

  return (
    <section aria-labelledby="order-heading" className="order">
      <h2 id="order-heading">Your order</h2>

      {/* An earlier attempt whose outcome we never saw: nothing else can be booked until it is resolved. */}
      {booking.unconfirmed && (
        <UnconfirmedBooking
          attempt={booking.unconfirmed}
          tiers={tiers}
          error={booking.error}
          simulateFailure={simulateFailure}
          onRetry={() => booking.submit([], simulateFailure)}
          onCheckBookings={onBooked}
          onDiscard={booking.discardPending}
        />
      )}

      {!booking.unconfirmed && (<>
      <ul className="steppers">
        {tiers.map((t) => {
          const q = quantities[t.tier] ?? 0;
          return (
            <li key={t.tier}>
              <span className="stepper-name">{t.name} <span className="muted">{formatUsd(t.priceCents)}</span></span>
              <span className="stepper">
                <button aria-label={`Remove one ${t.name} ticket`} disabled={q === 0 || booking.busy} onClick={() => change(t.tier, -1)}>−</button>
                <output aria-label={`${t.name} quantity`}>{q}</output>
                <button aria-label={`Add one ${t.name} ticket`} disabled={!canIncrement(t.tier, tiers, quantities) || booking.busy} onClick={() => change(t.tier, +1)}>+</button>
              </span>
            </li>
          );
        })}
      </ul>

      {summary.lines.length > 0 && (
        <table className="summary" aria-label="Order summary">
          <tbody>
            {summary.lines.map((l) => (
              <tr key={l.tier}><td>{l.quantity} × {l.name}</td><td>{formatUsd(l.subtotalCents)}</td></tr>
            ))}
            <tr className="total"><td>Total (USD)</td><td>{formatUsd(summary.totalCents)}</td></tr>
          </tbody>
        </table>
      )}

      <label className="check">
        <input type="checkbox" checked={simulateFailure} onChange={(e) => setSimulateFailure(e.target.checked)} />
        Simulate payment failure (demo)
      </label>

      <button
        className="primary"
        // Disabled while a request is in flight: a double-click cannot create two attempts.
        disabled={booking.busy || summary.totalTickets === 0}
        onClick={() => booking.submit(toItems(quantities), simulateFailure)}
      >
        {label}
      </button>
      </>)}

      <div aria-live="polite">
        {booking.status === 'waiting' && <p className="muted">Your booking is still being processed. Checking again…</p>}
        {booking.status === 'error' && booking.error && !booking.unconfirmed && (
          <p className="error" role="alert">{describeError(booking.error, false)}</p>
        )}
        {booking.status === 'success' && booking.order && (
          <div className="success" role="status">
            <strong>Booking confirmed!</strong> Order #{booking.order.id} · {formatUsd(booking.order.totalCents)}
            <ul>{booking.order.items.map((i) => <li key={i.ticketId}>{i.label}</li>)}</ul>
          </div>
        )}
      </div>
    </section>
  );
}
