// Users are mocked (assignment: no auth). Picking a user just changes the X-User-Id header, so two
// browser tabs on different users can race for the last ticket.
export const MOCK_USERS = ['alice', 'bob', 'carol', 'dave'] as const;

export function UserSwitcher({ userId, onChange }: { userId: string; onChange: (id: string) => void }) {
  return (
    <label className="user-switcher">
      Booking as{' '}
      <select value={userId} onChange={(e) => onChange(e.target.value)}>
        {MOCK_USERS.map((u) => <option key={u} value={u}>{u}</option>)}
      </select>
    </label>
  );
}
