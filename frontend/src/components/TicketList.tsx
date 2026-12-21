import { useMemo, useState } from 'react';
import type { TierInfo, Tier } from '../api/types';
import { useTickets } from '../hooks/useTickets';
import { formatUsd } from '../format';

export function TicketList({ tiers }: { tiers: TierInfo[] }) {
  const [filter, setFilter] = useState<Tier | undefined>(undefined);
  // Restart the list from page 1 whenever any count changes (tickets were sold/released).
  const version = useMemo(() => tiers.map((t) => t.available).join(','), [tiers]);
  const { tickets, hasMore, loading, error, loadMore } = useTickets(filter, version);

  return (
    <section aria-labelledby="available-heading">
      <h2 id="available-heading">Available tickets</h2>
      <div className="tabs" role="tablist" aria-label="Filter by tier">
        <button role="tab" aria-selected={!filter} className={!filter ? 'active' : ''} onClick={() => setFilter(undefined)}>All</button>
        {tiers.map((t) => (
          <button key={t.tier} role="tab" aria-selected={filter === t.tier} className={filter === t.tier ? 'active' : ''} onClick={() => setFilter(t.tier)}>
            {t.name}
          </button>
        ))}
      </div>

      {error && <p className="error" role="alert">Could not load tickets: {error.message}</p>}
      {!loading && !error && tickets.length === 0 && <p className="muted">No tickets available{filter ? ' in this tier' : ''}.</p>}

      <ul className="ticket-grid">
        {tickets.map((t) => (
          <li key={t.id} className={`ticket tier-${t.tier}`}>
            <span className="label">{t.label}</span>
            <span className="tprice">{formatUsd(t.priceCents)}</span>
          </li>
        ))}
      </ul>

      {loading && <p className="muted" aria-live="polite">Loading…</p>}
      {hasMore && !loading && <button className="secondary" onClick={loadMore}>Load more</button>}
    </section>
  );
}
