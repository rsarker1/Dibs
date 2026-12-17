-- Up Migration
-- Spec §4.2 units: one claimable piece of a line, created when the host confirms (D4).

CREATE TABLE units (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  line_item_id uuid NOT NULL REFERENCES line_items (id) ON DELETE CASCADE,
  unit_index   int NOT NULL CHECK (unit_index >= 0),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  UNIQUE (line_item_id, unit_index)
);

CREATE INDEX units_session_id ON units (session_id);

-- Down Migration
DROP TABLE units;
