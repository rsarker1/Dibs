-- Up Migration
-- Spec §4.2 applied_actions: idempotency for POST /actions (§7.3). A retried actionId gets the
-- stored response instead of being applied again.

CREATE TABLE applied_actions (
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  action_id  uuid NOT NULL,
  -- Written in the same transaction as the insert, so a committed row always has one.
  response   jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, action_id)
);

-- Down Migration
DROP TABLE applied_actions;
