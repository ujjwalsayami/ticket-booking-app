-- Schema is idempotent (IF NOT EXISTS) and applied on every backend start (see migrate.ts).

CREATE TABLE IF NOT EXISTS orders (
  id               BIGSERIAL PRIMARY KEY,
  user_id          TEXT        NOT NULL,
  idempotency_key  TEXT        NOT NULL,
  -- SHA-256 of the canonicalized request body; same key + different body => 422.
  request_hash     TEXT        NOT NULL,
  -- Nullable: the row is inserted first (idempotency claim) before tickets are known.
  -- It is set in the same transaction, so it is never NULL once committed.
  total_cents      INTEGER     CHECK (total_cents > 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Key is scoped per user: one user can never be handed another user's order.
  CONSTRAINT orders_user_key_uniq UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id);

CREATE TABLE IF NOT EXISTS tickets (
  id          BIGSERIAL PRIMARY KEY,
  tier        TEXT    NOT NULL CHECK (tier IN ('VIP', 'FRONT_ROW', 'GA')),
  label       TEXT    NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  status      TEXT    NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'booked')),
  order_id    BIGINT  REFERENCES orders (id),
  -- Needed so the seed's ON CONFLICT DO NOTHING really is idempotent.
  CONSTRAINT tickets_tier_label_uniq UNIQUE (tier, label),
  -- A ticket can never be half-booked.
  CONSTRAINT tickets_status_order_consistent CHECK ((status = 'booked') = (order_id IS NOT NULL))
);
-- Partial index: only available rows, so it shrinks as the event sells out.
CREATE INDEX IF NOT EXISTS tickets_available_idx ON tickets (tier, id) WHERE status = 'available';

CREATE TABLE IF NOT EXISTS order_items (
  order_id  BIGINT NOT NULL REFERENCES orders (id),
  -- Last line of defence against double-booking: a ticket can appear in at most one order,
  -- even if application logic (locking) were ever broken.
  ticket_id BIGINT NOT NULL UNIQUE REFERENCES tickets (id),
  PRIMARY KEY (order_id, ticket_id)
);
