# Concert Ticket Booking System

A concert ticket booking app: **React + TypeScript** frontend, **Node.js + TypeScript (Express)** backend, **Postgres**.

The core guarantee: **two users can never book the same ticket**, even under concurrent requests, client retries, payment failures and server crashes. Everything else (UI, API shape, tests, docs) is built around making that guarantee easy to verify.

## TL;DR (review in 5 minutes)

1. `docker compose up --build`, then open http://localhost:3000 (schema and seed run automatically).
2. `cd backend && npm run race-demo -- --reset` fires 80 simultaneous buyers at 50 VIP tickets and asserts that no ticket is sold twice.
3. Read `backend/src/services/bookingService.ts`: the whole concurrency design is in one transaction, with a comment on every step.

The idea in one paragraph: each booking is one Postgres transaction. It first claims the client's `Idempotency-Key` by inserting the order row (unique index), then locks the requested tickets with `SELECT ... FOR UPDATE SKIP LOCKED`, simulates payment, and commits. Row locks make double-booking impossible, `SKIP LOCKED` means buyers never block or deadlock, and the idempotency key makes client retries safe. UNIQUE/CHECK constraints are the backstop if the application logic were ever wrong.

## Assumptions

- **One event with three fixed tiers** (VIP $100, Front Row $50, GA $10), USD only, prices stored as integer cents.
- **Tickets are numbered but the server assigns them.** A buyer chooses a tier and a quantity, not specific seats; the server takes the lowest-id available tickets. There is no seat map. "View available tickets" is met by the per-tier counts plus a paginated list of the available numbered tickets.
- **Users are mocked** with an `X-User-Id` header (no auth). Payment is simulated, with no refunds or payment retries.
- **A failed or unconfirmed booking never leaves partial state.** Orders are all-or-nothing across tiers.

| Assignment requirement | Where it is met |
|---|---|
| Tiers VIP $100 / Front Row $50 / GA $10 | Seeded in `backend/src/db/seed.ts` (stored as USD cents) |
| View available tickets and quantities per tier | Tier cards + paginated ticket list (`frontend/src/components/`) |
| Book 1+ tickets per tier (UI and API) | `POST /api/bookings`, order panel with steppers and summary |
| No double-booking | [How double-booking is prevented](#how-double-booking-is-prevented) + 29 backend tests + [race demo](#tests-and-race-demo) |
| Global users, single USD currency | [Global users](#global-users) (design) and USD-only integer-cents pricing (built) |
| Mocked users, simulated payments, no auth | `X-User-Id` header + user switcher; payment simulator with success/failure/timeout |
| 99.99% availability, 1M DAU / 50k concurrent, p95 < 500 ms | [Design discussion](#design-discussion-not-implemented-as-the-assignment-asks) |
| Trade-offs and decisions | [Decision Log](#decision-log) (D1-D26, by stage) and [Trade-offs](#trade-offs-and-known-limitations) |

## Run steps

Prerequisites: **Docker Desktop (Compose v2)** for the one-command path; **Node 22+** only for local development and running tests.

```bash
docker compose up --build    # Postgres + backend + frontend; schema and idempotent seed run on start
# open http://localhost:3000   (backend API also on :4000, Postgres on :5432)
```

First run seeds 50 VIP, 200 Front Row and 750 GA tickets and creates a separate `ticketing_test` database for the tests. `docker compose down -v` wipes everything.

> **Notes.** (1) Postgres is published on host port 5432; if you already run a local Postgres, stop it or change the host port mapping in `docker-compose.yml`. (2) The `ticketing_test` database is created by `docker/initdb` only when the Postgres volume is first initialised. If you started Postgres before that script existed and the tests report a missing database, run `docker compose down -v && docker compose up -d postgres` (this wipes dev data) or create it manually: `docker compose exec postgres createdb -U ticketing ticketing_test`.

Local development with hot reload (Postgres in Docker, apps on the host):

```bash
docker compose up -d postgres
cd backend  && npm install && npm run dev     # http://localhost:4000 (migrates + seeds on start)
cd frontend && npm install && npm run dev     # http://localhost:5173 (Vite proxies /api to :4000)
```

The frontend is a separate React + TypeScript (Vite) app in `frontend/`. In Docker, nginx serves it and proxies `/api` to the backend, so the browser talks to a single origin and no CORS setup exists to misconfigure.

### Configuration (backend environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgres://ticketing:ticketing@localhost:5432/ticketing` | Postgres connection |
| `PORT` | `4000` | HTTP port |
| `NODE_ENV` | `development` | **Must be `production` in a real deployment.** Outside production the `X-Simulate-Payment*` headers are honored; compose sets `development` explicitly so that is intentional. |
| `PG_POOL_MAX` | `20` | Connection pool size |
| `MAX_TICKETS_PER_ORDER` | `10` | Per-order cap (also caps each item), enforced by the server |
| `LOCK_TIMEOUT_MS` / `STATEMENT_TIMEOUT_MS` / `PAYMENT_TIMEOUT_MS` | `2000` / `5000` / `3000` | Bounds on every wait inside a booking transaction |
| `PAYMENT_FAILURE_RATE` | `0` | Probability (0-1) a simulated payment is declined |
| `SEED_VIP` / `SEED_FRONT_ROW` / `SEED_GA` | `50` / `200` / `750` | Tickets created per tier |

## Using the UI

Open http://localhost:3000. Pick a mock user (top right; stored in `localStorage`, sent as `X-User-Id`), choose quantities per tier, review the USD summary and press Book. "My bookings" lists that user's confirmed orders. Availability refreshes every 5 seconds.

- **Try the race:** open two tabs as different users, put the last tickets of a tier in both carts, press Book in each. One succeeds; the other gets a clear "not enough tickets left" message and refreshed counts.
- **Try a payment failure:** tick "Simulate payment failure (demo)". You get a "you were not charged" message and availability is unchanged.
- **Try a safe retry:** stop the backend (`docker compose stop backend`), press Book, then start it and press "Retry booking" in the "Unconfirmed booking" panel. The retry reuses the same `Idempotency-Key`, so you cannot be charged twice. Reloading the page in between does not lose the pending attempt.

### Client idempotency-key rule

(`frontend/src/idempotency.ts`, `pendingStore.ts`, `hooks/useBooking.ts`; unit-tested.)

**Guarantee: a fresh Idempotency-Key is never created while an earlier attempt's outcome is unknown.**

| Outcome of an attempt | What happens next |
|---|---|
| Network error, timeout (10 s), any 5xx/proxy error, 409 `REQUEST_IN_PROGRESS`, tab closed or reloaded mid-request (**outcome unknown or in flight**) | The attempt stays **unconfirmed**. The only way forward is *Retry booking*, which re-sends the **same key and the same items** (the server returns the original order if it committed). |
| 201/200 success | Cleared. The next booking is a new purchase with a new key. |
| 402, 409 `CONTENTION`, 409 `INSUFFICIENT_AVAILABILITY`, 422 (**definitive: nothing was booked**) | Cleared. The next attempt uses a new key. |

How it is enforced:
- The attempt (key + exact items) is written to `localStorage` **before** the request is sent, so a reload or crash cannot lose the key of a request that may have committed.
- While an attempt is unconfirmed, the cart is replaced by an "Unconfirmed booking" panel; editing quantities is impossible, and even if code passes different items to `submit()`, the original key and items are re-sent.
- The only exit without a server answer is an explicit **Discard**, which warns that the booking may already have completed and points to "My bookings".
- The pending attempt is stored per user, so it is never applied to another mock user and is restored when switching back.

`REQUEST_IN_PROGRESS` is polled automatically with the same key (up to 5 times) before the unconfirmed panel appears. The Book button is disabled while a request is in flight, and a synchronous guard also stops a double-click from starting two attempts.
Limitation: `localStorage` is per browser profile, so retrying from another device has no stored key; a production system would also let users review recent orders before re-buying.

## Architecture

```
Browser ──► nginx (:3000, static React build) ──/api──► Node/Express backend (:4000, stateless) ──► Postgres 16
                                                          │  validation (zod) · idempotency · row locking · payment simulator
                                                          └─ one transaction per booking
```

```
backend/src
  app.ts, index.ts, config.ts, errors.ts      app wiring, env config, one AppError type
  db/schema.sql, migrate.ts, seed.ts          idempotent schema (advisory-locked) and seed
  routes/catalog.ts, routes/bookings.ts       GET tiers/tickets, GET/POST bookings
  services/bookingService.ts                  THE concurrency-critical code (read its comments)
  services/paymentSimulator.ts                deterministic success / fail / timeout / delay
backend/test, backend/scripts/race-demo.ts    integration tests, race demo + reset
frontend/src
  api/client.ts                               typed fetch; every failure is an ApiError (status 0 = outcome unknown)
  idempotency.ts, pendingStore.ts, hooks/     the client retry guarantee
  cart.ts, components/                        cart math, tier cards, ticket list, order panel, my bookings
```

Data model (`backend/src/db/schema.sql`):
- `tickets(id, tier, label, price_cents, status, order_id)`: one row per numbered ticket; `UNIQUE(tier,label)`; `CHECK ((status='booked') = (order_id IS NOT NULL))`; partial index on available rows.
- `orders(id, user_id, idempotency_key, request_hash, total_cents, created_at)`: `UNIQUE(user_id, idempotency_key)`.
- `order_items(order_id, ticket_id UNIQUE)`: the last line of defence against double-booking.

## API

All errors share one shape: `{ "code": "...", "message": "...", "retryable": false }`.
Identity is mocked: `/api/bookings*` requires an `X-User-Id` header (missing/invalid → 422). Ids are returned as strings (Postgres `BIGINT`), so they never lose precision in JavaScript.

| Method & path | Purpose |
|---|---|
| `GET /healthz` | Liveness + DB check (503 if the DB is unreachable) |
| `GET /api/tiers` | Per-tier name, price (cents, USD), `available` and `total`. Display-only: counts include tickets locked by in-flight buyers, and `count(*)` would become a counter table/cache at scale. |
| `GET /api/tickets?tier=&limit=&cursor=` | Available tickets, keyset-paginated (`nextCursor` is `null` on the last page). `limit` 1-200, default 50. |
| `GET /api/bookings` | The current user's confirmed orders |
| `POST /api/bookings` | Book tickets. Body `{"items":[{"tier":"VIP","quantity":2}]}`. Requires `X-User-Id` and `Idempotency-Key` (8-128 chars `[A-Za-z0-9_-]`). Max 10 tickets per order, each tier at most once. |

Booking responses:

| Status | `code` | Meaning | Client action |
|---|---|---|---|
| 201 | - | Created | Success |
| 200 | - | Idempotent replay of an earlier identical request (`replayed: true`) | Success |
| 422 | `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_REUSED` | Bad input, or the key was already used with a different body | Fix the request; new key |
| 402 | `PAYMENT_FAILED` | Declined or provider timeout; nothing booked, nothing charged | New key |
| 409 | `INSUFFICIENT_AVAILABILITY` | Genuinely not enough tickets | New key after adjusting quantities |
| 409 | `CONTENTION` | Enough tickets exist but are locked by in-flight buyers who may yet fail payment | Retry with a **new** key |
| 409 | `REQUEST_IN_PROGRESS` | The same-key request is still being processed (`Retry-After`) | Retry with the **same** key |
| 5xx / network | - | Outcome unknown | Retry with the **same** key |

Payment is simulated. Outside production the headers `X-Simulate-Payment: success|fail|timeout` and `X-Simulate-Payment-Delay-Ms` force an outcome; otherwise `PAYMENT_FAILURE_RATE` applies. With `NODE_ENV=production` those headers are ignored.

## How double-booking is prevented

One database transaction per booking (`backend/src/services/bookingService.ts`; the comments there explain each step):

1. **Claim the idempotency key** by inserting the order row first (`ON CONFLICT (user_id, idempotency_key) DO NOTHING`). The unique index picks exactly one winner among concurrent retries; a duplicate waits for the winner, then replays its order (or proceeds fresh if the winner rolled back). A read-then-write check would race with itself.
2. **Lock the tickets** with `SELECT ... WHERE status='available' ORDER BY id LIMIT n FOR UPDATE SKIP LOCKED`. A row lock is exclusive, so two buyers can never receive the same ticket, and nobody blocks or deadlocks: locked rows are skipped.
3. **Shortfall:** if fewer rows came back than requested, a plain count tells genuine sell-out (`INSUFFICIENT_AVAILABILITY`) from rows merely locked by in-flight buyers (`CONTENTION`). The whole booking is retried up to 3 times in a fresh transaction (never inside the old one, which would keep its locks) before the client sees `CONTENTION`.
4. **Pay** (simulated). Failure or timeout rolls back, releasing locks and erasing the order row.
5. **Commit the sale:** mark tickets `booked`, insert `order_items`, set the order total.

Isolation is READ COMMITTED on purpose: the idempotency replay must see a concurrent commit; ticket safety comes from row locks, not from the isolation level. `lock_timeout`, `statement_timeout` and the payment timeout bound every wait. A `55P03` lock timeout while waiting on a same-key request maps to `REQUEST_IN_PROGRESS` (never `CONTENTION`, because that request may still commit and the client must retry with the same key).

Backstops if application logic were ever wrong: `order_items.ticket_id UNIQUE`, `CHECK ((status='booked') = (order_id IS NOT NULL))`, `UNIQUE(user_id, idempotency_key)`.

| Failure scenario | Outcome |
|---|---|
| Two buyers, one ticket left | One 201, one 409; exactly one order row |
| Tickets locked by an in-flight buyer | `CONTENTION` after short server-side retries; no stale "sold out" |
| Payment declined or provider timeout | 402; transaction rolled back; inventory untouched; nothing was booked, so the next try is a fresh attempt (the server would accept the same key again, but the client mints a new one) |
| Response lost, client retries | Same key returns the original order (200); no second purchase |
| Two identical requests at once | One order; the other replays it or gets `REQUEST_IN_PROGRESS` |
| Same key, different body | 422 `IDEMPOTENCY_KEY_REUSED` |
| Backend crashes mid-transaction | Postgres rolls back; locks released; no partial state |
| A future bug bypasses the locking | The UNIQUE/CHECK constraints abort the transaction |
| Database failover during commit | Outcome unknown to the client; a same-key retry returns the truth |

## Tests and race demo

Needs Postgres running (`docker compose up -d postgres`; compose also creates the separate `ticketing_test` database).

```bash
cd backend  && npm install && npm test      # 29 integration tests against ticketing_test (never touches dev data)
cd frontend && npm install && npm test      # 32 unit/hook tests (idempotency rule, cart logic, retries)
cd backend && npm run race-demo -- --reset  # needs the full stack up (docker compose up -d --build); wipes dev bookings
cd backend && npm run reset-db              # delete all dev orders, mark every ticket available and re-seed any deleted ones; no demo (the demo sells out VIP)
```

> **Run `race-demo` and `reset-db` from the `backend/` folder.** The scripts are defined in `backend/package.json`; there is no `package.json` at the repo root, so `npm run race-demo` from the root fails with "missing script". From the repo root you can use `npm --prefix backend run race-demo -- --reset` instead (environment variables like `QTY=1` still work in front of it).

The backend suite fires real concurrent HTTP requests and checks database invariants afterwards. It covers: exactly M of N buyers win the last M tickets; all-or-nothing multi-tier orders; same-key concurrent retries (one order); a same-key request during a slow payment returns `REQUEST_IN_PROGRESS`; deterministic `CONTENTION` (the test holds row locks itself) vs `INSUFFICIENT_AVAILABILITY`; payment decline and timeout leave inventory unchanged and the key retryable; per-user key scoping; key reuse with a different body; validation (422s, caps, missing headers); keyset pagination; concurrent idempotent seeding.
The frontend suite covers the key rule (table test), the real `useBooking` hook against a mocked API (write-ahead persistence, reload recovery, cart changes while unconfirmed, user switching, discard, polling, double-click), and cart logic.

Both suites were checked by hand-applied mutations (not automated; reproduce by making the change and running the suite): removing `FOR UPDATE SKIP LOCKED` fails the race tests; mapping the key wait to `CONTENTION` fails the in-progress test; removing the write-ahead persistence or letting the caller's cart override a pending attempt fails the frontend tests.

The race demo prints the response histogram, latency and database invariants.

Settings (environment variables placed in front of the command; **run every command below from `backend/`**, i.e. `cd backend` first): `BUYERS` (default 80), `QTY` tickets per order (default 2, max 10), `TIER` (`VIP` default, `FRONT_ROW` or `GA`). Each buyer sends one booking request for `QTY` tickets, all at once. Ready-to-run scenarios (catalog sizes: VIP 50, Front Row 200, GA 750):

| Scenario | Command (from `backend/`) | Best-case result |
|---|---|---|
| Default: VIP sells out | `npm run race-demo -- --reset` | 25 orders (50 tickets), 55 refused |
| One ticket per order | `QTY=1 npm run race-demo -- --reset` | 50 orders (50 tickets), 30 refused |
| Front Row, contested | `TIER=FRONT_ROW BUYERS=250 npm run race-demo -- --reset` | 100 orders (200 tickets), 150 refused |
| GA, contested | `TIER=GA BUYERS=400 npm run race-demo -- --reset` | 375 orders (750 tickets), 25 refused |
| GA, everyone fits | `TIER=GA BUYERS=250 npm run race-demo -- --reset` | 250 orders (500 tickets), none refused |

"Refused" means a 409. Near sell-out some buyers can get `CONTENTION` instead of `INSUFFICIENT_AVAILABILITY` (the last tickets are momentarily locked by other buyers' in-flight bookings); that is expected, and on rare runs one fewer order than the best case may succeed. What must always hold, and what the demo asserts, is that no ticket is sold twice, sold tickets equal order items, and nothing is oversold. Run `npm run reset-db` afterwards to restore the catalog. Example (80 simultaneous buyers x 2 VIP, 50 available, local Docker): 25 orders succeed, 55 get `INSUFFICIENT_AVAILABILITY`, zero duplicate tickets, zero 5xx, p95 about 140 ms. This is a correctness demo with an instant simulated payment, not a load test.

## Design discussion (not implemented, as the assignment asks)

None of this is built; it describes how this design would be taken to the stated targets. Numbers are back-of-envelope estimates to be confirmed by load testing, not measurements.

### Availability: 99.99% (about 52 minutes of downtime a year, 4.4 minutes a month)

- **No single point of failure.** Stateless backends (this one is: all state is in Postgres) run as many instances across at least 3 availability zones behind a load balancer with health checks. Rolling or blue/green deploys with graceful shutdown (SIGTERM handling exists) mean deploys cost no downtime. `/healthz` pings the database, so it is a readiness check; a production setup would add a separate cheap liveness endpoint so a database blip does not restart healthy processes.
- **Database.** One Postgres primary with a **synchronous standby in another AZ** (RPO 0, so a committed booking is never lost) and automated failover (managed Multi-AZ or Patroni). A failover takes tens of seconds, which fits inside the monthly budget a few times over but not much more, so failover is rehearsed and alerted on. Backups plus point-in-time recovery cover corruption and operator error.
- **Cross-region.** A second region as warm standby (async replica, tested promotion, DNS/anycast failover). The honest trade-off: async replication can lose the last committed bookings on a regional failover, and the standby could resell those tickets. Mitigations: semi-synchronous replication for the booking tables if the latency is acceptable, fencing the old primary, and reconciling against the payment ledger after promotion. Active-active writes are deliberately avoided: they make "no double-booking" a distributed-consensus problem.
- **Graceful degradation.** The catalog (reads) can be served from cache/CDN while the write path is degraded, so users still see inventory. When the database is unavailable, bookings return 503 with `Retry-After`. Because every booking is idempotent and the client keeps unresolved attempts (D25), aggressive retries from the load balancer, the client or a queue are safe.
- **Fewer, simpler dependencies on the critical path.** Availability multiplies across serial dependencies, so the request path is load balancer, app, Postgres and nothing else. The payment provider must not be on that path while holding locks (see hold/confirm below). Email and analytics happen after commit through an outbox and a queue.
- **Operate it.** SLOs with error-budget burn-rate alerts on booking success rate and latency; dashboards for lock waits, pool wait time, `CONTENTION` and `REQUEST_IN_PROGRESS` rates; runbooks; game days that kill a primary and a zone; expand/contract migrations so a rollback never needs a restore.

### Scale: about 1,000,000 DAU and about 50,000 concurrent users

The load is read-heavy and bursty; the inventory is small and finite. That shapes everything.

- **Reads (the bulk).** 50,000 concurrent users polling `/api/tiers` every 5 s is about 10,000 requests/s. That response is identical for everyone, so it is cached at the CDN/edge with a 1-2 s TTL (stale-while-revalidate); the origin sees a few requests per second per edge location instead. The ticket list is cached the same way. Static assets are immutable and cached indefinitely. Server push (SSE) could replace polling later.
- **Early reject for sold-out tiers.** When the cached count for a tier is 0, the app can answer 409 without touching the database. This is an optimization only: the database remains the arbiter, and a stale cache can only ever cause a false "sold out" for a moment, never an oversell.
- **Writes (the hard part).** Even if 10% of 50,000 users press Book within seconds, inventory runs out quickly and most attempts end at step 2/3 (one `SKIP LOCKED` select plus a count), which is cheap. A **virtual waiting room** (token-based queue in front of the booking endpoint) admits only as many concurrent bookers as the database sustains, so overload becomes a queue instead of timeouts. Add per-user/IP rate limiting and load shedding (`429` + `Retry-After`).
- **Database capacity.** A booking is about 8-10 short statements, a few milliseconds each in-AZ. With a short transaction, one well-sized primary can plausibly sustain low thousands of bookings/s if lock contention is spread out (to be load-tested). By Little's law, 2,000 bookings/s x 30 ms is about 60 busy connections, so use a small pool per instance and **PgBouncer in transaction mode** in front of Postgres (the booking code is compatible: it uses transaction-scoped settings via `set_config(..., true)`; the migration's session advisory lock must go through a direct connection).
- **Contention.** Buyers aiming at the lowest free ids contend on the same rows. `SKIP LOCKED` already avoids blocking; at larger scale, spread buyers across sections/blocks of inventory or pick candidate rows with a random offset.
- **More events.** Partition or shard by event: events are independent, so more events means more primaries rather than a bigger one. A single very hot event is bounded by one primary, which is what the waiting room protects.
- **Counts.** `count(*) GROUP BY tier` is fine at hundreds of rows and not at millions; replace with a per-tier counter table updated in the booking transaction (or a cache), accepting eventual consistency for display only.

### Booking latency: p95 < 500 ms

- **Short transactions.** The booking path is a handful of indexed statements (partial index `tickets_available_idx`), `SKIP LOCKED` (never waits), bounded by `lock_timeout`/`statement_timeout`, with the app in the same region and AZ as the database. Local demo: p95 about 140 ms at 80 simultaneous buyers with an instant simulated payment.
- **No slow calls under lock.** Today the simulated payment runs inside the transaction, holding row locks and a pooled connection. A real provider (hundreds of ms to seconds) would dominate p95 and cap throughput. The production design is **hold/confirm**: transaction 1 (milliseconds) marks tickets `held` with `held_until`; the payment runs outside any transaction; transaction 2 confirms or releases; an expiry job reclaims abandoned holds. Idempotency and the response codes stay the same.
- **Latency budget.** 500 ms is end to end. A long-haul user (about 150-250 ms round trip) spends much of it on the network, so define the SLO at the API edge (server-side p95, e.g. under 150-200 ms) and track real-user timings separately. Edge TLS termination, HTTP/2 or HTTP/3 and persistent connections to the origin remove handshake round trips.
- **Pools and backpressure.** A pool sized to the database's cores, with a bounded wait and fast failure, protects p95 better than unbounded queues. Trim redundant reads in the booking path (the final order reload can become a `RETURNING` clause).
- **Async everything else.** Confirmation emails, analytics and notifications are published from an outbox after commit and never delay the response.

### Global users

- **One writer for each piece of inventory.** Strong consistency ("never double-book") is simplest and safest with a single writer per event. Run the write path in one primary region, or make each event's primary region the one nearest its audience ("follow the event"), so global traffic is spread without multi-writer conflicts.
- **Reads close to the user.** CDN/anycast edges serve the static app and cached catalog responses worldwide; regional read replicas can serve non-critical reads such as "My bookings".
- **Latency for distant bookers.** They pay one cross-region round trip for the booking write. Edge termination, persistent connections over the provider backbone and the waiting room keep it predictable. We accept that cost to avoid multi-region write conflicts.
- **Currency and formats.** USD only, as specified: prices are integer cents end to end and formatted at the edge (`Intl.NumberFormat`). Timestamps are stored as UTC `timestamptz`, sent as ISO 8601 and rendered in the viewer's locale. Real localization and data-residency (e.g. GDPR) questions are out of scope here, but would constrain where order data lives.
- **Abuse.** Global on-sales attract bots: per-user caps (already enforced per order), rate limits, bot detection/CAPTCHA at the waiting room, and real authentication.

## Trade-offs and known limitations

Each of these is recorded with its reasoning in the Decision Log below.

- **Pessimistic row locks (`SKIP LOCKED`) over counters or optimistic versioning.** Per-ticket identity and no blocking, at the cost of more rows, heavier availability counts and the `CONTENTION` case that needs explaining to users.
- **Payment inside the transaction** (simple, correct) instead of hold/confirm (production-grade). It holds locks during payment and would hurt p95 with a real provider.
- **Polling instead of WebSockets/SSE.** Trivially cacheable and robust; up to 5 s stale, which is fine because the server enforces correctness at booking time.
- **`localStorage` for the pending attempt.** Survives reloads, but is per browser profile; another device has no stored key.
- **Mocked users, no auth.** Per assignment. The idempotency key is scoped per user, so real auth drops in via the `X-User-Id` middleware.
- **No seat map, no refunds, no holds with expiry, no admin.** Not required; hold/confirm is the first thing to add.
- **Idempotency records are kept forever.** Production would expire them after a retention window.
- **Not built:** CI pipeline, browser end-to-end tests, load tests (k6), metrics/tracing. The tests here target the concurrency and retry logic, which is where the risk is.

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
| D19 | Stage 1 | Schema applied under a Postgres advisory lock at start | No lock | Avoids `CREATE TABLE` races when several backend instances start at once. |
| D20 | Stage 2 | Keyset pagination (`id > cursor`) for `/api/tickets`; all 4xx body-parse errors mapped to 422; ids serialized as strings; `/healthz` also pings the DB | `OFFSET` paging; 400 for bad JSON; numeric ids | Deep pages stay cheap and stable while tickets are being sold; one validation status for clients; no precision loss; a health check that ignores the DB would hide the most likely failure. |
| D21 | Stage 3 | Contention is retried server-side up to 3 whole-booking attempts with jitter; `REQUEST_IN_PROGRESS` is never retried server-side; payment timeout/delay/outcome controllable by dev-only headers; 402 marked `retryable: true` (user may try again with a new key); timeouts configurable by env (lock 2s, statement 5s, payment 3s) | Fail fast on first contention; retry in-transaction | Most contention clears within milliseconds, so a short bounded retry hides it from users without holding locks across attempts. In-progress requests must be answered by the client reusing its key. |
| D22 | Stage 4 | Integration tests run real concurrent requests against a real Postgres test database (truncate + small reseed per test); deterministic hooks (header-injected payment outcome/delay, test-held row locks) instead of sleeps/randomness; short `LOCK_TIMEOUT_MS`/`PAYMENT_TIMEOUT_MS` via test env; standalone race-demo script | Mocked DB; random failure injection | Mocks cannot prove locking behavior. Determinism keeps the suite non-flaky (3 consecutive clean runs). Demo gives reviewers a one-command proof. |
| D23 | Stage 5 | Frontend is a separate Vite + React + TS app; same-origin `/api` (Vite proxy in dev, nginx in Docker); availability by 5s polling that pauses when the tab is hidden; ticket list restarts from page 1 when counts change; one `ApiError` shape (status 0 = network/outcome unknown); no UI or state libraries | CORS + absolute API URL; WebSockets/SSE; component library, React Query | No CORS surface to misconfigure; polling is enough for a display-only number and trivially cacheable; the `status 0` distinction is what the booking flow's idempotency-key rule needs; minimal dependencies keep the code easy to review. |
| D24 | Stage 6 | One pure, table-tested rule decides key reuse (reuse when the outcome is unknown or in flight, including **any 5xx/proxy error**; new key after definitive results); 10s client timeout makes a hung request an *unknown* outcome; `REQUEST_IN_PROGRESS` auto-polled with the same key; Book disabled while in flight plus a synchronous in-flight guard; cart clamped when availability drops; client cap (10) mirrors the server's, which stays the authority | Always new key; treat 5xx as failure; rely on `disabled` alone for double-clicks | A 502/504 from a proxy can hide a committed booking, so a new key there could double-purchase. A disabled button is applied after React re-renders, so a fast double-click could still fire twice. *Superseded in part by D25: an earlier "new key when the cart/user changed" clause was unsafe.* |
| D25 | Stage 6 (fix) | An unresolved booking attempt is persisted write-ahead (`localStorage`, per user) and **locks the UI to retrying exactly that attempt** (same key, same items) until a definitive answer arrives; the only other exit is an explicit, warned **Discard**. Replaces D24's "new key if the cart/user changed". | Mint a new key when the cart changed or after reload; keep the key in memory only | Review found two paths where a fresh key could buy tickets twice: editing the cart after an unknown outcome, and reloading the page (in-memory key lost). Both are unacceptable for a payment flow, so the client can no longer reach a state where a new key is possible while an old attempt may have committed. Cost: a user with an unconfirmed booking must resolve it first. |
| D26 | Stage 7 | Scaling, availability, latency and global-user design are **documented, not built**; the assignment PDF and any CI workflow are not committed | Build a partial HA/CDN/cache layer | The assignment asks for discussion only; half-built infrastructure would add review surface without proving anything. |

