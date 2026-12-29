import { confirmBlockers, expandUnits } from "@dibs/split-math";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { authenticate, loadSnapshot, type SessionStatus } from "./sessions.js";

/** The draft version the host confirmed from, or null if the body isn't `{version: integer}`. */
function parseVersion(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const { version } = body as Record<string, unknown>;
  return typeof version === "number" && Number.isSafeInteger(version) ? version : null;
}

export function confirmRoutes(app: FastifyInstance, pool: Pool): void {
  // draft → open (spec §6.3). Re-validates the saved draft: the client's button state is not the check.
  app.post<{ Params: { id: string } }>("/api/sessions/:id/confirm", async (req, reply) => {
    const sessionId = req.params.id;
    const viewer = await authenticate(pool, sessionId, req.headers.authorization);
    if (viewer === null) return reply.code(401).send({ error: "unauthorized" });
    if (viewer.role !== "host") return reply.code(403).send({ error: "not_host" });

    const expectedVersion = parseVersion(req.body);
    if (expectedVersion === null) return reply.code(400).send({ error: "invalid_request" });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Serializes against draft saves and other confirms: one confirm wins, the rest see `open`.
      const { rows } = await client.query<{ status: SessionStatus; version: string }>(
        "SELECT status, version FROM sessions WHERE id = $1 FOR NO KEY UPDATE",
        [sessionId],
      );
      const session = rows[0];
      if (session?.status !== "draft") {
        await client.query("ROLLBACK");
        return await reply.code(409).send({ error: "wrong_status" });
      }
      // The host must confirm the draft they're looking at, not one an in-flight save replaced.
      const version = Number(session.version);
      if (version !== expectedVersion) {
        await client.query("ROLLBACK");
        return await reply.code(409).send({ error: "stale_draft", version });
      }

      const { receipt } = await loadSnapshot(client, sessionId);
      const blockers = confirmBlockers(receipt);
      if (blockers.length > 0) {
        await client.query("ROLLBACK");
        return await reply.code(409).send({ error: "confirm_blocked", blockers });
      }

      const units = receipt.lines.flatMap((line) =>
        // confirmBlockers guarantees every line total is entered.
        expandUnits(line.lineTotalCents ?? 0, line.quantity).map((amount, index) => ({ lineId: line.id, index, amount })),
      );
      await client.query(
        `INSERT INTO units (session_id, line_item_id, unit_index, amount_cents)
         SELECT $1, line_id, unit_index, amount
           FROM unnest($2::uuid[], $3::int[], $4::bigint[]) AS u(line_id, unit_index, amount)`,
        [sessionId, units.map((u) => u.lineId), units.map((u) => u.index), units.map((u) => u.amount)],
      );
      await client.query(
        `UPDATE sessions
            SET status = 'open', opened_at = now(), version = version + 1, last_activity_at = now()
          WHERE id = $1`,
        [sessionId],
      );
      const snapshot = await loadSnapshot(client, sessionId);
      await client.query("COMMIT");
      return snapshot;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });
}
