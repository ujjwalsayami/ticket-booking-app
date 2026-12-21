import { useCallback, useState } from 'react';
import { BookingPanel } from './components/BookingPanel';
import { MyBookings } from './components/MyBookings';
import { TicketList } from './components/TicketList';
import { TierCard } from './components/TierCard';
import { MOCK_USERS, UserSwitcher } from './components/UserSwitcher';
import { useTiers } from './hooks/useTiers';

const STORAGE_KEY = 'ticketing.userId';
const initialUser = () => {
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved && (MOCK_USERS as readonly string[]).includes(saved) ? saved : MOCK_USERS[0];
};

export default function App() {
  const { tiers, error, refresh } = useTiers();
  const [userId, setUserId] = useState(initialUser);
  const [bookingsVersion, setBookingsVersion] = useState(0);
  const changeUser = (id: string) => { localStorage.setItem(STORAGE_KEY, id); setUserId(id); };
  const onBooked = useCallback(() => setBookingsVersion((v) => v + 1), []);

  return (
    <main>
      <header>
        <div className="topbar">
          <h1>Concert Tickets</h1>
          <UserSwitcher userId={userId} onChange={changeUser} />
        </div>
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
          <BookingPanel tiers={tiers} userId={userId} refreshTiers={refresh} onBooked={onBooked} />
          <MyBookings userId={userId} version={bookingsVersion} />
          <TicketList tiers={tiers} />
        </>
      )}
    </main>
  );
}
