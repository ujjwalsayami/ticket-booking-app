# Concert Ticket Booking System

React + TypeScript frontend, Node.js + TypeScript (Express) backend, Postgres.
Core guarantee: **two users can never book the same ticket**, even under concurrent requests and client retries.

> Status: work in progress. Sections are filled in as each build stage lands; the
> [Decision Log](#decision-log) is updated in the same commit as the code it describes.

## Run steps

_Filled in as stages land._ Current stage: backend catalog API.

```bash
docker compose up --build   # Postgres + backend (schema + idempotent seed run on start)
curl localhost:4000/healthz
```

## API (so far)

All errors share one shape: `{ "code": "...", "message": "...", "retryable": false }`.
Identity is mocked: `/api/bookings*` requires an `X-User-Id` header (missing/invalid → 422).
Ids are returned as strings (Postgres `BIGINT`), so they never lose precision in JavaScript.

| Method & path | Purpose |
|---|---|
| `GET /healthz` | Liveness + DB check (503 if the DB is unreachable) |
| `GET /api/tiers` | Per-tier name, price (cents, USD), `available` and `total`. Display-only: counts include tickets locked by in-flight buyers, and `count(*)` would become a counter table/cache at scale. |
| `GET /api/tickets?tier=&limit=&cursor=` | Available tickets, keyset-paginated (`nextCursor` is `null` on the last page). `limit` 1-200, default 50. |
| `GET /api/bookings` | The current user's confirmed orders |

Status codes: 200/201 success, **422** validation, **404** unknown route, 500 unexpected. Booking-specific codes (409/402) arrive with the booking endpoint.

## Scope

Built: catalog, booking with strong double-booking protection, idempotent retries, simulated payment, mocked users.
**Not built (discussed only, as the assignment asks):** HA / multi-region, read replicas, Redis, CDN, waiting room, hold-then-confirm payment flow, real payments, auth.

## Decision Log

Every decision, with the stage it was made in. Entries are never deleted; a changed decision is marked *Superseded by Dxx*.

| ID | Stage | Decision | Alternatives | Why / trade-off |
|----|-------|----------|--------------|-----------------|
| D1 | Planning | Postgres via Docker Compose | In-memory store | Real transactional row locking and an honest scale story; costs a Docker dependency. |
| D2 | Planning | One row per numbered ticket | Per-tier counters | Matches "same ticket" wording and gives tickets identity; more rows, heavier availability counts. |
| D3 | Planning | Pessimistic locking: `SELECT ... FOR UPDATE SKIP LOCKED` | Optimistic versioning, SERIALIZABLE | Concurrent buyers never block each other and cannot deadlock; yields the contention case in D6. |
| D4 | Planning | Idempotency claimed by inserting the order row first (`ON CONFLICT DO NOTHING`), key scoped `UNIQUE(user_id, key)` | Read-then-write check | Read-then-write races with itself; scoping prevents cross-user order leakage. |
| D5 | Planning | No `'failed'` order status; failed payment rolls back; same-key retry is a fresh attempt | Persist failed orders | Simpler; no failed-key state to manage. |
| D6 | Planning | Distinguish `INSUFFICIENT_AVAILABILITY` (sold out) from `CONTENTION` (rows locked by in-flight buyers) | Single "sold out" 409 | Locked rows may be released if the other buyer's payment fails, so "sold out" would be wrong. |
| D7 | Planning | Payment simulated inside the transaction, with timeouts | Hold-then-confirm | Simple and correct; holds locks/connection during payment. Hold/confirm is the documented production evolution. |
| D8 | Planning | Per-order caps; duplicate tiers rejected with 422 | Merge duplicates | One request cannot lock the whole inventory. |
| D9 | Planning | Partial index on available tickets; idempotent seed auto-run on start | Full index; manual seed | Smaller/faster index; `docker compose up` gives a populated catalog. |
| D10 | Planning | `X-User-Id` header for mocked users; deterministic payment failure injection (header/env) | `?userId=`; random failures | One channel for identity; testable failures. |
| D11 | Planning | HA, multi-region, replicas, Redis, CDN are discussion only | Build them | Explicitly required by the assignment. |
| D12 | Planning | Client idempotency-key rule: reuse the key on network error/timeout and 409 `REQUEST_IN_PROGRESS`; regenerate after definitive results (success, 402, `CONTENTION`, `INSUFFICIENT_AVAILABILITY`, 422). Poll availability. A 200 replay counts as success. | Always new key; WebSockets | Regenerating when the outcome is unknown could buy tickets twice. Polling is simpler than WebSockets. |
| D13 | Planning | Explicit READ COMMITTED isolation | REPEATABLE READ | The idempotency replay `SELECT` must see the concurrent transaction's commit. |
| D14 | Planning | SQLSTATE `55P03` from the idempotency wait maps to 409 `REQUEST_IN_PROGRESS` (retry with the **same** key); `CONTENTION` retries rerun the whole transaction | Map to `CONTENTION`; raise `lock_timeout` | A new key while the first attempt may still commit could double-purchase. |
| D15 | Planning | `request_hash` stored; same key + different body → 422 `IDEMPOTENCY_KEY_REUSED` | Ignore body mismatch | Prevents a key silently returning an unrelated order. |
| D16 | Planning | `orders.status` dropped; `total_cents` nullable until booking completes; `UNIQUE(tier,label)`; `NODE_ENV` explicit in compose | — | Single-valued column is dead weight; unique key makes seeding idempotent. |
| D17 | Planning | `/api/tiers` counts include rows locked by in-flight buyers | Exact lock-aware count | Display-only approximation; cheap. |
| D18 | Planning | Simulated payment timeout = failure (402 + rollback); `CHECK ((status='booked') = (order_id IS NOT NULL))`; missing `X-User-Id` → 422 | — | Real providers need status lookup/webhook reconciliation after a timeout. |
| D19 | Stage 1 | Repo-local git identity for the personal GitHub account; schema applied under a Postgres advisory lock at start | Global git config; no lock | Keeps work identity separate; avoids `CREATE TABLE` races between replicas. |
| D20 | Stage 2 | Keyset pagination (`id > cursor`) for `/api/tickets`; all 4xx body-parse errors mapped to 422; ids serialized as strings; `/healthz` also pings the DB | `OFFSET` paging; 400 for bad JSON; numeric ids | Deep pages stay cheap and stable while tickets are being sold; one validation status for clients; no precision loss; a health check that ignores the DB would hide the most likely failure. |
