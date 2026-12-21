import { TicketList } from './components/TicketList';
import { TierCard } from './components/TierCard';
import { useTiers } from './hooks/useTiers';

export default function App() {
  const { tiers, error, refresh } = useTiers();

  return (
    <main>
      <header>
        <h1>Concert Tickets</h1>
        <p className="muted">All prices in USD. Availability updates automatically.</p>
      </header>

      {error && !tiers && (
        <div className="error" role="alert">
          <p>{error.message}</p>
          <button className="secondary" onClick={refresh}>Try again</button>
        </div>
      )}
      {error && tiers && <p className="warn" role="status">Showing last known availability ({error.message})</p>}
      {!tiers && !error && <p className="muted" aria-live="polite">Loading tickets…</p>}

      {tiers && (
        <>
          <section className="tiers" aria-label="Ticket tiers">
            {tiers.map((t) => <TierCard key={t.tier} info={t} />)}
          </section>
          <TicketList tiers={tiers} />
        </>
      )}
    </main>
  );
}
