import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { bearerToken, hashToken, newToken } from "./tokens.js";

export interface CreateSessionResponse {
  sessionId: string;
  joinToken: string;
  hostToken: string;
}

export type SessionStatus = "draft" | "open" | "locked";

export interface SnapshotParticipant {
  id: string;
  displayName: string;
  nameSuffix: number | null;
  isHost: boolean;
  phoneless: boolean;
  joinSeq: number;
  paid: boolean;
}

/** The whole session as every viewer sees it. Viewer-independent, so it can be broadcast as is (D14). */
export interface Snapshot {
  sessionId: string;
  status: SessionStatus;
  version: number;
  participants: SnapshotParticipant[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Spec §4.3: 1–30 characters after trimming. Counts code points, as Postgres char_length does. */
export function parseDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= 30 ? name : null;
}

type Viewer = { role: "host" };

/**
 * Resolves the bearer token to who is calling, or null. An unknown session and a wrong
 * token are indistinguishable to the caller.
 */
async function authenticate(pool: Pool, sessionId: string, authorization: string | undefined): Promise<Viewer | null> {
  const token = bearerToken(authorization);
  if (token === null || !UUID.test(sessionId)) return null;

  const { rows } = await pool.query<{ host_token_hash: Buffer }>(
    "SELECT host_token_hash FROM sessions WHERE id = $1",
    [sessionId],
  );
  const stored = rows[0]?.host_token_hash;
  if (stored && timingSafeEqual(stored, hashToken(token))) return { role: "host" };
  return null;
}

async function loadSnapshot(pool: Pool, sessionId: string): Promise<Snapshot> {
  const session = await pool.query<{ status: SessionStatus; version: string }>(
    "SELECT status, version FROM sessions WHERE id = $1",
    [sessionId],
  );
  const row = session.rows[0];
  if (!row) throw new Error(`session ${sessionId} vanished`);

  const participants = await pool.query<SnapshotParticipant>(
    `SELECT id, display_name AS "displayName", name_suffix AS "nameSuffix", is_host AS "isHost",
            phoneless, join_seq AS "joinSeq", paid_at IS NOT NULL AS paid
       FROM participants WHERE session_id = $1 ORDER BY join_seq`,
    [sessionId],
  );

  return {
    sessionId,
    status: row.status,
    version: Number(row.version),
    participants: participants.rows,
  };
}

export function sessionRoutes(app: FastifyInstance, pool: Pool): void {
  app.post<{ Body: { displayName?: unknown } | undefined }>("/api/sessions", async (req, reply) => {
    const displayName = parseDisplayName(req.body?.displayName);
    if (displayName === null) {
      return reply.code(400).send({ error: "invalid_name", message: "Display name must be 1–30 characters." });
    }

    const joinToken = newToken();
    const hostToken = newToken();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ id: string }>(
        "INSERT INTO sessions (join_token, host_token_hash) VALUES ($1, $2) RETURNING id",
        [joinToken, hashToken(hostToken)],
      );
      const sessionId = rows[0]?.id;
      if (sessionId === undefined) throw new Error("session insert returned no id");
      await client.query(
        "INSERT INTO participants (session_id, display_name, is_host, join_seq) VALUES ($1, $2, true, 0)",
        [sessionId, displayName],
      );
      await client.query("COMMIT");
      const body: CreateSessionResponse = { sessionId, joinToken, hostToken };
      return await reply.code(201).send(body);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  app.get<{ Params: { id: string } }>("/api/sessions/:id/snapshot", async (req, reply) => {
    const viewer = await authenticate(pool, req.params.id, req.headers.authorization);
    if (viewer === null) return reply.code(401).send({ error: "unauthorized" });
    return loadSnapshot(pool, req.params.id);
  });

  // Not in spec §7.2 originally: the web app is addressed by join token (/s/{joinToken}) but the
  // API by session id. Opening a host link on a new device, and guests joining (#7), need this.
  app.get<{ Params: { joinToken: string } }>("/api/join/:joinToken", async (req, reply) => {
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM sessions WHERE join_token = $1", [
      req.params.joinToken,
    ]);
    const sessionId = rows[0]?.id;
    if (sessionId === undefined) return reply.code(404).send({ error: "not_found" });
    return { sessionId };
  });
}
