import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { nextNameSuffix } from "./participants.js";
import {
  authenticate,
  isUuid,
  loadSnapshot,
  parseDisplayName,
  type SessionStatus,
  type Snapshot,
  type Viewer,
} from "./sessions.js";

// POST /api/sessions/:id/actions (spec §7.2, §7.3): every open/locked mutation. Each new type adds
// a case to `parseAction` and `applyAction`.

export interface ActionResponse {
  version: number;
  snapshot: Snapshot;
}

type Action =
  | { type: "rename"; name: string }
  // participantId null: the caller's own row.
  | { type: "claim" | "unclaim"; unitId: string; participantId: string | null };

type Parsed = { ok: true; actionId: string; action: Action } | { ok: false; error: string };

function parseAction(body: unknown): Parsed {
  if (typeof body !== "object" || body === null) return { ok: false, error: "invalid_request" };
  const { actionId, type, ...payload } = body as Record<string, unknown>;
  if (typeof actionId !== "string" || !isUuid(actionId)) return { ok: false, error: "invalid_request" };
  switch (type) {
    case "rename": {
      const name = parseDisplayName(payload.name);
      return name === null ? { ok: false, error: "invalid_name" } : { ok: true, actionId, action: { type, name } };
    }
    case "claim":
    case "unclaim": {
      const { unitId, participantId } = payload;
      if (typeof unitId !== "string" || !isUuid(unitId)) return { ok: false, error: "invalid_request" };
      if (participantId === undefined) return { ok: true, actionId, action: { type, unitId, participantId: null } };
      if (typeof participantId !== "string" || !isUuid(participantId)) return { ok: false, error: "invalid_request" };
      return { ok: true, actionId, action: { type, unitId, participantId } };
    }
    default:
      return { ok: false, error: "invalid_request" };
  }
}

/** A refusal: the transaction rolls back and the actionId stays unrecorded, so a retry is re-evaluated. */
class Refusal extends Error {
  constructor(
    readonly statusCode: number,
    readonly body: object,
  ) {
    super(`action refused: ${JSON.stringify(body)}`);
  }
}

async function callerParticipantId(client: PoolClient, sessionId: string, viewer: Viewer): Promise<string> {
  if (viewer.role === "guest") return viewer.participantId;
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM participants WHERE session_id = $1 AND is_host",
    [sessionId],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`session ${sessionId} has no host participant`);
  return id;
}

/** Checks permission and status, then makes the change. Runs with the session row locked. */
async function applyAction(
  client: PoolClient,
  sessionId: string,
  status: SessionStatus,
  viewer: Viewer,
  action: Action,
): Promise<void> {
  switch (action.type) {
    case "rename":
      return rename(client, sessionId, status, viewer, action.name);
    case "claim":
    case "unclaim":
      return setClaim(client, sessionId, status, viewer, action);
  }
}

async function rename(
  client: PoolClient,
  sessionId: string,
  status: SessionStatus,
  viewer: Viewer,
  name: string,
): Promise<void> {
  // Open only: a locked bill is read-only (§6.4), and a draft has nobody but the host.
  if (status !== "open") throw new Refusal(409, { error: "wrong_status" });
  const participantId = await callerParticipantId(client, sessionId, viewer);
  const { rows } = await client.query<{ display_name: string }>(
    "SELECT display_name FROM participants WHERE id = $1",
    [participantId],
  );
  // Same name as now: keep the suffix rather than jump past everyone else's.
  if (rows[0]?.display_name === name) return;
  const suffix = await nextNameSuffix(client, sessionId, name, participantId);
  await client.query("UPDATE participants SET display_name = $2, name_suffix = $3 WHERE id = $1", [
    participantId,
    name,
    suffix,
  ]);
}

/**
 * Claim is INSERT … ON CONFLICT DO NOTHING and unclaim is DELETE, so both are idempotent and
 * commute (D10): repeating one, or racing someone else's, never loses a claim.
 */
async function setClaim(
  client: PoolClient,
  sessionId: string,
  status: SessionStatus,
  viewer: Viewer,
  action: Extract<Action, { type: "claim" | "unclaim" }>,
): Promise<void> {
  // Before anything else, so a guest can't learn whether some other id exists (§6.7).
  if (viewer.role === "guest" && action.participantId !== null && action.participantId !== viewer.participantId) {
    throw new Refusal(403, { error: "not_host" });
  }
  if (status !== "open") throw new Refusal(409, { error: "wrong_status" });

  const participantId = action.participantId ?? (await callerParticipantId(client, sessionId, viewer));
  const known = await client.query<{ unit: boolean; participant: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM units WHERE id = $2 AND session_id = $1) AS unit,
            EXISTS (SELECT 1 FROM participants WHERE id = $3 AND session_id = $1) AS participant`,
    [sessionId, action.unitId, participantId],
  );
  if (!known.rows[0]?.unit) throw new Refusal(404, { error: "unknown_unit" });
  if (!known.rows[0].participant) throw new Refusal(404, { error: "unknown_participant" });

  if (action.type === "claim") {
    await client.query(
      `INSERT INTO claims (session_id, unit_id, participant_id) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [sessionId, action.unitId, participantId],
    );
  } else {
    await client.query("DELETE FROM claims WHERE unit_id = $1 AND participant_id = $2", [
      action.unitId,
      participantId,
    ]);
  }
}

export function actionRoutes(app: FastifyInstance, pool: Pool): void {
  app.post<{ Params: { id: string } }>("/api/sessions/:id/actions", async (req, reply) => {
    const sessionId = req.params.id;
    const viewer = await authenticate(pool, sessionId, req.headers.authorization);
    if (viewer === null) return reply.code(401).send({ error: "unauthorized" });

    const parsed = parseAction(req.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const { actionId, action } = parsed;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // A concurrent copy of this action blocks here until the first commits, then sees the conflict.
      const claimed = await client.query(
        "INSERT INTO applied_actions (session_id, action_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [sessionId, actionId],
      );
      if (claimed.rowCount === 0) {
        await client.query("ROLLBACK");
        const { rows } = await client.query<{ response: ActionResponse }>(
          "SELECT response FROM applied_actions WHERE session_id = $1 AND action_id = $2",
          [sessionId, actionId],
        );
        return rows[0]?.response;
      }

      // Serializes every write to this session, so status checks can't race (§7.3). NO KEY UPDATE,
      // not FOR UPDATE: the applied_actions insert above already holds a KEY SHARE lock on this row
      // (its foreign key), which FOR UPDATE conflicts with, so two concurrent actions would deadlock.
      const { rows } = await client.query<{ status: SessionStatus }>(
        "SELECT status FROM sessions WHERE id = $1 FOR NO KEY UPDATE",
        [sessionId],
      );
      const status = rows[0]?.status;
      if (status === undefined) throw new Error(`session ${sessionId} vanished`);

      try {
        await applyAction(client, sessionId, status, viewer, action);
      } catch (err) {
        if (!(err instanceof Refusal)) throw err;
        await client.query("ROLLBACK");
        return await reply.code(err.statusCode).send(err.body);
      }

      await client.query("UPDATE sessions SET version = version + 1, last_activity_at = now() WHERE id = $1", [
        sessionId,
      ]);
      const snapshot = await loadSnapshot(client, sessionId);
      const response: ActionResponse = { version: snapshot.version, snapshot };
      // Answer with what was stored, read back through jsonb, so a retry's body is byte-identical.
      const stored = await client.query<{ response: ActionResponse }>(
        "UPDATE applied_actions SET response = $3 WHERE session_id = $1 AND action_id = $2 RETURNING response",
        [sessionId, actionId, response],
      );
      await client.query("COMMIT");
      return stored.rows[0]?.response;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });
}
