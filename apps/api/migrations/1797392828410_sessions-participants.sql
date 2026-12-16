-- Up Migration
-- Spec §4.2. Money is bigint cents, never negative. Tokens are stored only as sha256 hashes,
-- except the join token, which is shared by design.

CREATE TABLE sessions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  join_token             text NOT NULL UNIQUE,
  host_token_hash        bytea NOT NULL CHECK (octet_length(host_token_hash) = 32),
  status                 text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'locked')),
  version                bigint NOT NULL DEFAULT 0,
  tax_cents              bigint CHECK (tax_cents >= 0),
  service_cents          bigint CHECK (service_cents >= 0),
  tip_mode               text CHECK (tip_mode IN ('percent', 'fixed')),
  tip_bps                int CHECK (tip_bps >= 0),
  tip_fixed_cents        bigint CHECK (tip_fixed_cents >= 0),
  printed_subtotal_cents bigint CHECK (printed_subtotal_cents >= 0),
  printed_total_cents    bigint CHECK (printed_total_cents >= 0),
  currency               text NOT NULL DEFAULT 'USD',
  created_at             timestamptz NOT NULL DEFAULT now(),
  last_activity_at       timestamptz NOT NULL DEFAULT now(),
  opened_at              timestamptz,
  locked_at              timestamptz
);

CREATE TABLE participants (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 30),
  name_suffix  int CHECK (name_suffix >= 2),
  -- The host authenticates with sessions.host_token_hash; phone-less people have no token.
  token_hash   bytea CHECK (octet_length(token_hash) = 32),
  is_host      boolean NOT NULL DEFAULT false,
  phoneless    boolean NOT NULL DEFAULT false,
  join_seq     int NOT NULL CHECK (join_seq >= 0),
  paid_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, join_seq),
  CHECK ((token_hash IS NULL) = (is_host OR phoneless)),
  CHECK (is_host = (join_seq = 0)),
  CHECK (NOT (is_host AND phoneless))
);

CREATE UNIQUE INDEX participants_token_hash ON participants (session_id, token_hash) WHERE token_hash IS NOT NULL;

-- Down Migration
DROP TABLE participants;
DROP TABLE sessions;
