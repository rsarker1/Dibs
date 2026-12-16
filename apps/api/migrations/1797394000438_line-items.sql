-- Up Migration
-- Spec §4.2 line_items, plus draft defaults. Per-row limits from §4.3 are CHECKs; count limits
-- (lines, units, grand total) are enforced by the API with split-math's checkDraft.

CREATE TABLE line_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id       uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  position         int NOT NULL CHECK (position >= 0),
  name             text NOT NULL CHECK (char_length(name) <= 100),
  quantity         int NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  -- null while the host hasn't entered it; confirm (#6) requires every total.
  line_total_cents bigint CHECK (line_total_cents BETWEEN 0 AND 1000000),
  unreadable       boolean NOT NULL DEFAULT false,
  UNIQUE (session_id, position)
);

-- A new draft has a 0% tip until the host picks one.
UPDATE sessions SET tip_mode = 'percent', tip_bps = 0 WHERE tip_mode IS NULL;
ALTER TABLE sessions
  ALTER COLUMN tip_mode SET DEFAULT 'percent',
  ALTER COLUMN tip_mode SET NOT NULL,
  ALTER COLUMN tip_bps SET DEFAULT 0,
  ADD CONSTRAINT sessions_tip_amount CHECK (
    (tip_mode = 'percent' AND tip_bps IS NOT NULL) OR (tip_mode = 'fixed' AND tip_fixed_cents IS NOT NULL)
  );

-- Down Migration
ALTER TABLE sessions
  DROP CONSTRAINT sessions_tip_amount,
  ALTER COLUMN tip_bps DROP DEFAULT,
  ALTER COLUMN tip_mode DROP NOT NULL,
  ALTER COLUMN tip_mode DROP DEFAULT;
DROP TABLE line_items;
