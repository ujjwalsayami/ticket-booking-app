import { useBookings } from '../hooks/useBookings';
import { formatUsd } from '../format';

export function MyBookings({ userId, version }: { userId: string; version: number }) {
  const { orders, error } = useBookings(userId, version);
  return (
    <section aria-labelledby="bookings-heading">
      <h2 id="bookings-heading">My bookings ({userId})</h2>
      {error && <p className="error" role="alert">Could not load bookings: {error.message}</p>}
      {orders && orders.length === 0 && <p className="muted">No bookings yet.</p>}
      <ul className="orders">
        {orders?.map((o) => (
          <li key={o.id} className="card">
            <strong>Order #{o.id}</strong> · {formatUsd(o.totalCents)} · {new Date(o.createdAt).toLocaleString()}
            <div className="chips">{o.items.map((i) => <span key={i.ticketId} className={`chip tier-${i.tier}`}>{i.label}</span>)}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}
