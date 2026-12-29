-- Up Migration
-- Spec §4.2 claims: "this participant had a share of this unit". Claim is INSERT … ON CONFLICT DO
-- NOTHING and unclaim is DELETE, so the operations commute and are idempotent (D10).
--
-- Beyond the spec: claims carry session_id, and composite foreign keys make the unit and the
-- participant belong to that same session. A cross-session claim would make computeSplit throw
-- on every snapshot of the session, so the database refuses it rather than trusting each caller.

ALTER TABLE units ADD UNIQUE (id, session_id);
ALTER TABLE participants ADD UNIQUE (id, session_id);

CREATE TABLE claims (
  session_id     uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  unit_id        uuid NOT NULL,
  participant_id uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (unit_id, participant_id),
  FOREIGN KEY (unit_id, session_id) REFERENCES units (id, session_id) ON DELETE CASCADE,
  FOREIGN KEY (participant_id, session_id) REFERENCES participants (id, session_id) ON DELETE CASCADE
);

CREATE INDEX claims_session_id ON claims (session_id);
-- "Remove participant only if they have no claims" (§6.5), and the cascade from participants.
CREATE INDEX claims_participant_id ON claims (participant_id);

-- Down Migration
DROP TABLE claims;
ALTER TABLE participants DROP CONSTRAINT participants_id_session_id_key;
ALTER TABLE units DROP CONSTRAINT units_id_session_id_key;
