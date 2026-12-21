# Concert Ticket Booking System

React + TypeScript frontend, Node.js + TypeScript (Express) backend, Postgres.
Core guarantee: **two users can never book the same ticket**, even under concurrent requests and client retries.

> Status: work in progress. Sections are filled in as each build stage lands; the
> [Decision Log](#decision-log) is updated in the same commit as the code it describes.

## Run steps

Prerequisites: Docker Desktop (Compose v2) for the one-command path; Node 22+ only for local development.

```bash
docker compose up --build    # Postgres + backend + frontend; schema and idempotent seed run on start
# open http://localhost:3000   (backend API also on :4000, Postgres on :5432)
```

Local development with hot reload (Postgres via Docker, apps on the host):

```bash
docker compose up -d postgres
cd backend  && npm install && npm run dev     # http://localhost:4000 (migrates + seeds on start)
cd frontend && npm install && npm run dev     # http://localhost:5173 (Vite proxies /api to :4000)
```

The frontend is a separate React + TypeScript (Vite) app in `frontend/`; in Docker, nginx serves it and proxies `/api` to the backend so the browser only talks to one origin (no CORS setup).

## Tests and race demo

Needs Postgres running (`docker compose up -d postgres`; compose also creates the separate `ticketing_test` database).

```bash
cd backend && npm install
npm test                      # 29 integration tests against ticketing_test (never touches dev data)
cd ../frontend && npm install && npm test   # 29 unit/hook tests (idempotency-key rule, cart logic, double-click guard)
npm run race-demo -- --reset  # needs the full stack up (docker compose up -d --build); wipes dev bookings
npm run reset-db              # restore a full catalog and delete all dev orders, no demo (the demo itself sells out VIP)
```

The suite fires real concurrent HTTP requests and checks database invariants afterwards. It covers: exactly M of N buyers win the last M tickets; all-or-nothing multi-tier orders; same-key concurrent retries (one order); a same-key request during a slow payment returns `REQUEST_IN_PROGRESS`; deterministic `CONTENTION` (the test holds row locks itself) vs `INSUFFICIENT_AVAILABILITY`; payment decline and timeout leave inventory unchanged and the same key retryable; per-user key scoping; key reuse with a different body; validation (422s, caps, missing headers); keyset pagination; concurrent idempotent seeding.
I mutation-checked it: removing `FOR UPDATE SKIP LOCKED` fails the race tests, and mapping the key wait to `CONTENTION` fails the in-progress test.

The race demo prints the response histogram, latency and database invariants. Example (80 buyers x 2 VIP, 50 available): 25 orders succeed, 55 get `INSUFFICIENT_AVAILABILITY`, zero duplicates, zero 5xx.

## Using the UI

Open http://localhost:3000. Pick a mock user (top right; stored in `localStorage`, sent as `X-User-Id`), choose quantities per tier, review the USD summary and press Book. "My bookings" lists that user's confirmed orders.

- **Try the race:** open two tabs as different users, put the last tickets of a tier in both carts, press Book in each. One succeeds, the other gets a clear "not enough tickets left" message and refreshed counts.
- **Try a payment failure:** tick "Simulate payment failure (demo)": you get a "you were not charged" message and availability is unchanged.
- **Try a safe retry:** stop the backend (`docker compose stop backend`), press Book, then start it and press "Retry booking". The retry reuses the same `Idempotency-Key`, so you can never be charged twice.

### Client idempotency-key rule (`frontend/src/idempotency.ts`, `pendingStore.ts`, `hooks/useBooking.ts`; unit-tested)

**Guarantee: a fresh Idempotency-Key is never created while an earlier attempt's outcome is unknown.**

| Outcome of an attempt | What happens next |
|---|---|
| Network error, timeout (10s), any 5xx/proxy error, 409 `REQUEST_IN_PROGRESS`, tab closed/reloaded mid-request (**outcome unknown or in flight**) | The attempt stays **unconfirmed**. The only way forward is *Retry booking*, which re-sends the **same key and the same items** (the server returns the original order if it committed). |
| 201/200 success | Cleared. The next booking is a new purchase with a new key. |
| 402, 409 `CONTENTION`, 409 `INSUFFICIENT_AVAILABILITY`, 422 (**definitive: nothing was booked**) | Cleared. The next attempt uses a new key. |

How the guarantee is enforced:
- The attempt (key + exact items) is written to `localStorage` **before** the request is sent, so a reload or crash cannot lose the key of a request that may have committed.
- While an attempt is unconfirmed, the cart is replaced by an "Unconfirmed booking" panel: editing quantities is not possible, and even if code passes different items to `submit()`, the original key and items are re-sent.
- The only exit without a server answer is an explicit **Discard**, which warns that the booking may already have completed and points to "My bookings".
- The pending attempt is stored per user, so it is never applied to another mock user and is restored when switching back.

`REQUEST_IN_PROGRESS` is polled automatically with the same key (up to 5 times) before the user sees the unconfirmed panel. The Book button is disabled while a request is in flight, and a synchronous guard also stops a double-click from starting two attempts.
Limitation: `localStorage` is per browser profile, so a user who retries from a different device has no stored key; a production system would also let users review recent orders (the "Check my bookings" action) before re-buying.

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
| `POST /api/bookings` | Book tickets. Body `{"items":[{"tier":"VIP","quantity":2}]}`. Requires `X-User-Id` and `Idempotency-Key` (8-128 chars `[A-Za-z0-9_-]`). Max 10 tickets per order, each tier at most once. |

Booking responses: **201** created, **200** idempotent replay (`replayed: true`; clients treat it as success), **422** validation / `IDEMPOTENCY_KEY_REUSED`, **402** `PAYMENT_FAILED`, **409** with one of `INSUFFICIENT_AVAILABILITY` (not retryable), `CONTENTION` (retry with a **new** key) or `REQUEST_IN_PROGRESS` (retry with the **same** key, honor `Retry-After`).

Payment is simulated. Outside production (`NODE_ENV != production`, set explicitly in `docker-compose.yml`) the headers `X-Simulate-Payment: success|fail|timeout` and `X-Simulate-Payment-Delay-Ms` force an outcome; otherwise `PAYMENT_FAILURE_RATE` (default 0) applies. Production must set `NODE_ENV=production`, which ignores those headers.

## How double-booking is prevented

One database transaction per booking (`backend/src/services/bookingService.ts`, read the comments there):

1. **Claim the idempotency key** by inserting the order row first (`ON CONFLICT (user_id, idempotency_key) DO NOTHING`). The unique index picks exactly one winner among concurrent retries; a duplicate waits for the winner, then replays its order (or proceeds fresh if the winner rolled back).
2. **Lock the tickets** with `SELECT ... WHERE status='available' ORDER BY id LIMIT n FOR UPDATE SKIP LOCKED`. A row lock is exclusive, so two buyers can never receive the same ticket, and nobody blocks or deadlocks: locked rows are skipped.
3. **Shortfall:** if fewer rows came back than requested, a plain count tells genuine sell-out (`INSUFFICIENT_AVAILABILITY`) from rows merely locked by in-flight buyers who may still fail payment (`CONTENTION`). The whole booking is retried a couple of times in a fresh transaction before the client sees `CONTENTION`.
4. **Pay** (simulated). Failure or timeout rolls back, releasing locks and erasing the order row.
5. **Commit the sale:** mark tickets `booked`, insert `order_items`, set the order total.

Backstops if application logic were ever wrong: `order_items.ticket_id UNIQUE`, `CHECK ((status='booked') = (order_id IS NOT NULL))`, and `UNIQUE(user_id, idempotency_key)`.
Isolation is READ COMMITTED on purpose: the idempotency replay must see a concurrent commit; ticket safety comes from row locks, not isolation level. `lock_timeout`/`statement_timeout`/payment timeout bound every wait.

Known limitations / consequences:
- Payment runs while row locks and a pooled connection are held (bounded by timeouts). Production evolution: a short transaction marks tickets `held` with `held_until`, payment runs outside any transaction, then confirm or release, with an expiry sweep.
- `ORDER BY id` makes buyers contend for the lowest free ids; correct but slightly wasteful. Fine at this scale; sharding by section or random offsets would spread it.

Status codes: 200/201 success, **422** validation, **404** unknown route, 500 unexpected (booking-specific codes above).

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
| D21 | Stage 3 | Contention is retried server-side up to 3 whole-booking attempts with jitter; `REQUEST_IN_PROGRESS` is never retried server-side; payment timeout/delay/outcome controllable by dev-only headers; 402 marked `retryable: true` (user may try again with a new key); timeouts configurable by env (lock 2s, statement 5s, payment 3s) | Fail fast on first contention; retry in-transaction | Most contention clears within milliseconds, so a short bounded retry hides it from users without holding locks across attempts. In-progress requests must be answered by the client reusing its key. |
| D22 | Stage 4 | Integration tests run real concurrent requests against a real Postgres test database (truncate + small reseed per test); deterministic hooks (header-injected payment outcome/delay, test-held row locks) instead of sleeps/randomness; short `LOCK_TIMEOUT_MS`/`PAYMENT_TIMEOUT_MS` via test env; standalone race-demo script | Mocked DB; random failure injection | Mocks cannot prove locking behavior. Determinism keeps the suite non-flaky (3 consecutive clean runs). Demo gives reviewers a one-command proof. |
| D23 | Stage 5 | Frontend is a separate Vite + React + TS app; same-origin `/api` (Vite proxy in dev, nginx in Docker); availability by 5s polling that pauses when the tab is hidden; ticket list restarts from page 1 when counts change; one `ApiError` shape (status 0 = network/outcome unknown); no UI or state libraries | CORS + absolute API URL; WebSockets/SSE; component library, React Query | No CORS surface to misconfigure; polling is enough for a display-only number and trivially cacheable; the `status 0` distinction is what the booking flow's idempotency-key rule needs; minimal dependencies keep the code easy to review. |
| D24 | Stage 6 | One pure, table-tested rule decides key reuse (reuse when the outcome is unknown or in flight, including **any 5xx/proxy error**; new key after definitive results). *Superseded in part by D25: the "new key when the cart/user changed" clause was unsafe.*; 10s client timeout makes a hung request an *unknown* outcome; `REQUEST_IN_PROGRESS` auto-polled with the same key; Book disabled while in flight plus a synchronous in-flight guard; cart clamped when availability drops; client cap (10) mirrors the server's, which stays the authority | Always new key; treat 5xx as failure; rely on `disabled` alone for double-clicks | A 502/504 from a proxy can hide a committed booking, so a new key there could double-purchase. A disabled button is applied after React re-renders, so a fast double-click could still fire twice. |
| D25 | Stage 6 (fix) | An unresolved booking attempt is persisted write-ahead (`localStorage`, per user) and **locks the UI to retrying exactly that attempt** (same key, same items) until a definitive answer arrives; the only other exit is an explicit, warned **Discard**. Replaces D24's "new key if the cart/user changed". | Mint a new key when the cart changed or after reload; keep the key in memory only | Review found two paths where a fresh key could buy tickets twice: editing the cart after an unknown outcome, and reloading the page (in-memory key lost). Both are unacceptable for a payment flow, so the client can no longer reach a state where a new key is possible while an old attempt may have committed. Cost: a user with an unconfirmed booking must resolve it first. |
