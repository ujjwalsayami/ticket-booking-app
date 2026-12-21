import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '../src/db/pool';
import { seed } from '../src/db/seed';
import { app, count, pool, resetDb } from './helpers';

beforeEach(() => resetDb());

describe('catalog', () => {
  it('lists tiers with USD prices in cents and availability', async () => {
    const r = await request(app).get('/api/tiers');
    expect(r.body.currency).toBe('USD');
    expect(r.body.tiers).toEqual([
      { tier: 'VIP', name: 'VIP', priceCents: 10000, available: 5, total: 5 },
      { tier: 'FRONT_ROW', name: 'Front Row', priceCents: 5000, available: 5, total: 5 },
      { tier: 'GA', name: 'General Admission', priceCents: 1000, available: 20, total: 20 },
    ]);
  });

  it('paginates available tickets by keyset cursor without gaps or repeats', async () => {
    const seen: string[] = [];
    let cursor = 0;
    for (let guard = 0; guard < 20; guard++) {
      const r = await request(app).get('/api/tickets').query({ tier: 'GA', limit: 7, cursor });
      expect(r.status).toBe(200);
      seen.push(...r.body.tickets.map((t: { id: string }) => t.id));
      if (r.body.nextCursor === null) break;
      cursor = Number(r.body.nextCursor);
    }
    expect(seen).toHaveLength(20);
    expect(new Set(seen).size).toBe(20);
  });

  it('rejects bad query params with 422', async () => {
    expect((await request(app).get('/api/tickets?limit=0')).status).toBe(422);
    expect((await request(app).get('/api/tickets?tier=NOPE')).status).toBe(422);
  });

  it('healthz reports ok', async () => {
    expect((await request(app).get('/healthz')).body).toEqual({ status: 'ok' });
  });
});

describe('seed', () => {
  it('running twice (and concurrently) never duplicates tickets', async () => {
    const before = await count('SELECT count(*) n FROM tickets');
    const other = createPool(process.env.DATABASE_URL, 2);
    await Promise.all([seed(pool, { VIP: 5, FRONT_ROW: 5, GA: 20 }), seed(other, { VIP: 5, FRONT_ROW: 5, GA: 20 })]);
    await other.end();
    expect(await count('SELECT count(*) n FROM tickets')).toBe(before);
  });
});
