import { LIMITS } from "@dibs/split-math";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { isUuid, parseDisplayName, type SessionStatus } from "./sessions.js";
import { hashToken, newToken } from "./tokens.js";

export interface JoinResponse {
  participantId: string;
  participantToken: string;
}

/**
 * The suffix for `name` in this session (D23): null if nobody else has it, else one more than the
 * highest suffix among those who do. Names compare ignoring case, since "Alex" and "alex" look
 * like the same person at the table. Call with the session row locked, or two callers can pick
 * the same suffix.
 */
export async function nextNameSuffix(
  client: PoolClient,
  sessionId: string,
  name: string,
  excludeParticipantId: string | null = null,
): Promise<number | null> {
  const { rows } = await client.query<{ highest: number | null }>(
    `SELECT max(coalesce(name_suffix, 1)) AS highest
       FROM participants
      WHERE session_id = $1 AND lower(display_name) = lower($2) AND id IS DISTINCT FROM $3`,
    [sessionId, name, excludeParticipantId],
  );
  const highest = rows[0]?.highest ?? null;
  return highest === null ? null : highest + 1;
}

export function participantRoutes(app: FastifyInstance, pool: Pool): void {
  // Spec §6.4. Unauthenticated apart from the join token, which is the capability: the session id
  // alone admits nobody, since it travels in every API path and is easier to leak.
  app.post<{ Params: { id: string }; Body: { joinToken?: unknown; displayName?: unknown } | undefined }>(
    "/api/sessions/:id/participants",
    async (req, reply) => {
      const sessionId = req.params.id;
      const joinToken = req.body?.joinToken;
      if (!isUuid(sessionId) || typeof joinToken !== "string") return reply.code(404).send({ error: "not_found" });
      const displayName = parseDisplayName(req.body?.displayName);

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Serializes joins: the participant count, join_seq and name suffix are read-then-write.
        const { rows } = await client.query<{ status: SessionStatus }>(
          "SELECT status FROM sessions WHERE id = $1 AND join_token = $2 FOR NO KEY UPDATE",
          [sessionId, joinToken],
        );
        const session = rows[0];
        const refuse = async (code: number, body: object) => {
          await client.query("ROLLBACK");
          return reply.code(code).send(body);
        };
        if (!session) return await refuse(404, { error: "not_found" });
        if (displayName === null) return await refuse(400, { error: "invalid_name" });
        if (session.status !== "open") return await refuse(409, { error: "wrong_status", status: session.status });

        const counts = await client.query<{ count: number; next_seq: number }>(
          "SELECT count(*)::int AS count, max(join_seq) + 1 AS next_seq FROM participants WHERE session_id = $1",
          [sessionId],
        );
        const { count, next_seq: joinSeq } = counts.rows[0] ?? { count: 0, next_seq: 0 };
        if (count >= LIMITS.participants) return await refuse(409, { error: "limit_exceeded" });

        const participantToken = newToken();
        const suffix = await nextNameSuffix(client, sessionId, displayName);
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO participants (session_id, display_name, name_suffix, token_hash, join_seq)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [sessionId, displayName, suffix, hashToken(participantToken), joinSeq],
        );
        const participantId = inserted.rows[0]?.id;
        if (participantId === undefined) throw new Error("participant insert returned no id");
        await client.query(
          "UPDATE sessions SET version = version + 1, last_activity_at = now() WHERE id = $1",
          [sessionId],
        );
        await client.query("COMMIT");
        const body: JoinResponse = { participantId, participantToken };
        return await reply.code(201).send(body);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
  );
}
