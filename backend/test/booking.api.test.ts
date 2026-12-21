import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { app, assertInvariants, book, count, key, resetDb } from './helpers';

beforeEach(() => resetDb());

const vip1 = [{ tier: 'VIP', quantity: 1 }];

describe('payment failure', () => {
  it('declined payment returns 402, leaves inventory untouched, and the same key can retry', async () => {
    const failed = await book('alice', key('pay'), vip1, { 'X-Simulate-Payment': 'fail' });
    expect(failed.status).toBe(402);
    expect(failed.body.code).toBe('PAYMENT_FAILED');
    expect(await count(`SELECT count(*) n FROM tickets WHERE status = 'available'`)).toBe(30);
    expect(await count('SELECT count(*) n FROM orders')).toBe(0);

    const retry = await book('alice', key('pay'), vip1); // same key: a fresh attempt, not a stuck/failed key
    expect(retry.status).toBe(201);
    expect(retry.body.replayed).toBe(false);
    expect(await assertInvariants()).toMatchObject({ duplicated: 0, items: 1, booked: 1 });
  });

  it('a payment provider timeout is a failure: 402 and inventory unchanged', async () => {
    const r = await book('alice', key('timeout'), vip1, { 'X-Simulate-Payment': 'timeout' });
    expect(r.status).toBe(402);
    expect(r.body.message).toMatch(/timed out/i);
    expect(await count(`SELECT count(*) n FROM tickets WHERE status = 'booked'`)).toBe(0);
    expect(await count('SELECT count(*) n FROM orders')).toBe(0);
  });
});

describe('idempotency', () => {
  it('replaying the same key and body returns the same order with 200', async () => {
    const a = await book('alice', key('replay'), vip1);
    const b = await book('alice', key('replay'), vip1);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.replayed).toBe(true);
    expect(b.body.order).toEqual(a.body.order);
    expect(await count('SELECT count(*) n FROM orders')).toBe(1);
  });

  it('the key is scoped per user: the same key from two users creates two orders', async () => {
    const a = await book('alice', key('shared'), vip1);
    const b = await book('bob', key('shared'), vip1);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.order.id).not.toBe(b.body.order.id);
  });

  it('the same key with a different body is rejected (422 IDEMPOTENCY_KEY_REUSED)', async () => {
    await book('alice', key('reuse'), vip1);
    const r = await book('alice', key('reuse'), [{ tier: 'GA', quantity: 2 }]);
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await count('SELECT count(*) n FROM orders')).toBe(1);
  });

  it('body item order does not matter for the request hash', async () => {
    const items = [{ tier: 'VIP', quantity: 1 }, { tier: 'GA', quantity: 1 }];
    const a = await book('alice', key('canon'), items);
    const b = await book('alice', key('canon'), [...items].reverse());
    expect([a.status, b.status]).toEqual([201, 200]);
  });
});

describe('validation (all 422, nothing booked)', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) => {
    const h = { 'X-User-Id': 'alice', 'Idempotency-Key': key('valid'), ...headers };
    let r = request(app).post('/api/bookings');
    for (const [k, v] of Object.entries(h)) if (v !== '') r = r.set(k, v);
    return r.send(body as object);
  };

  it.each([
    ['duplicate tiers', { items: [{ tier: 'VIP', quantity: 1 }, { tier: 'VIP', quantity: 1 }] }],
    ['quantity 0', { items: [{ tier: 'VIP', quantity: 0 }] }],
    ['quantity over the per-item cap', { items: [{ tier: 'VIP', quantity: 11 }] }],
    ['total over the per-order cap', { items: [{ tier: 'VIP', quantity: 6 }, { tier: 'GA', quantity: 5 }] }],
    ['fractional quantity', { items: [{ tier: 'VIP', quantity: 1.5 }] }],
    ['unknown tier', { items: [{ tier: 'BALCONY', quantity: 1 }] }],
    ['empty items', { items: [] }],
    ['no body', {}],
  ])('%s', async (_name, body) => {
    const r = await post(body);
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'VALIDATION_ERROR', retryable: false });
    expect(await count('SELECT count(*) n FROM orders')).toBe(0);
  });

  it('missing or malformed Idempotency-Key', async () => {
    expect((await post({ items: vip1 }, { 'Idempotency-Key': '' })).status).toBe(422);
    expect((await post({ items: vip1 }, { 'Idempotency-Key': 'short' })).status).toBe(422);
  });

  it('missing X-User-Id on POST and on GET /api/bookings', async () => {
    expect((await post({ items: vip1 }, { 'X-User-Id': '' })).status).toBe(422);
    expect((await request(app).get('/api/bookings')).status).toBe(422);
  });
});
