import type { TierInfo } from '../api/types';
import { formatUsd } from '../format';

export function TierCard({ info }: { info: TierInfo }) {
  const soldOut = info.available === 0;
  const pct = info.total === 0 ? 0 : Math.round((info.available / info.total) * 100);
  return (
    <article className={`card tier-${info.tier}${soldOut ? ' sold-out' : ''}`} aria-label={`${info.name} tickets`}>
      <h3>{info.name}</h3>
      <p className="price">{formatUsd(info.priceCents)}</p>
      <p className="remaining">
        {soldOut ? <span className="badge">Sold out</span> : <><strong>{info.available}</strong> of {info.total} left</>}
      </p>
      <div className="bar" role="presentation"><div style={{ width: `${pct}%` }} /></div>
    </article>
  );
}
