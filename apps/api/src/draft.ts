import { checkDraft, type Draft, type DraftLine, type Tip } from "@dibs/split-math";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { authenticate, loadSnapshot, type SessionStatus } from "./sessions.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCents = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isCentsOrNull = (value: unknown): value is number | null => value === null || isCents(value);

function parseLine(value: unknown): DraftLine | null {
  if (!isRecord(value)) return null;
  const { name, quantity, lineTotalCents, unreadable } = value;
  if (typeof name !== "string" || typeof unreadable !== "boolean") return null;
  // Range checks (1–50) are limits, reported as limit_exceeded by checkDraft; here only the type.
  if (typeof quantity !== "number" || !Number.isSafeInteger(quantity)) return null;
  if (!isCentsOrNull(lineTotalCents)) return null;
  return { name: name.trim(), quantity, lineTotalCents, unreadable };
}

function parseTip(value: unknown): Tip | null {
  if (!isRecord(value)) return null;
  if (value.mode === "percent" && isCents(value.bps)) return { mode: "percent", bps: value.bps };
  if (value.mode === "fixed" && isCents(value.cents)) return { mode: "fixed", cents: value.cents };
  return null;
}

/** The request body as a Draft, or null if any field has the wrong type. Never coerces. */
export function parseDraft(body: unknown): Draft | null {
  if (!isRecord(body) || !Array.isArray(body.lines)) return null;
  const lines = body.lines.map(parseLine);
  const tip = parseTip(body.tip);
  const { taxCents, serviceCents, printedSubtotalCents, printedTotalCents } = body;
  if (lines.some((line) => line === null) || tip === null) return null;
  if (![taxCents, serviceCents, printedSubtotalCents, printedTotalCents].every(isCentsOrNull)) return null;
  return {
    lines: lines as DraftLine[],
    taxCents: taxCents as number | null,
    serviceCents: serviceCents as number | null,
    printedSubtotalCents: printedSubtotalCents as number | null,
    printedTotalCents: printedTotalCents as number | null,
    tip,
  };
}

export function draftRoutes(app: FastifyInstance, pool: Pool): void {
  // Replaces the whole draft (spec §7.2). Failing checks don't block saving; they block confirm.
  app.put<{ Params: { id: string } }>("/api/sessions/:id/draft", async (req, reply) => {
    const sessionId = req.params.id;
    const viewer = await authenticate(pool, sessionId, req.headers.authorization);
    if (viewer === null) return reply.code(401).send({ error: "unauthorized" });
    if (viewer.role !== "host") return reply.code(403).send({ error: "not_host" });

    const draft = parseDraft(req.body);
    if (draft === null) return reply.code(400).send({ error: "invalid_draft" });
    const { violations } = checkDraft(draft);
    if (violations.length > 0) return reply.code(400).send({ error: "limit_exceeded", violations });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Locks the session row so a concurrent confirm can't slip between the check and the write.
      const { rows } = await client.query<{ status: SessionStatus }>(
        "SELECT status FROM sessions WHERE id = $1 FOR NO KEY UPDATE",
        [sessionId],
      );
      if (rows[0]?.status !== "draft") {
        await client.query("ROLLBACK");
        return await reply.code(409).send({ error: "wrong_status" });
      }

      await client.query("DELETE FROM line_items WHERE session_id = $1", [sessionId]);
      await client.query(
        `INSERT INTO line_items (session_id, position, name, quantity, line_total_cents, unreadable)
         SELECT $1, ord - 1, name, quantity, total, unreadable
           FROM unnest($2::text[], $3::int[], $4::bigint[], $5::bool[]) WITH ORDINALITY
                AS l(name, quantity, total, unreadable, ord)`,
        [
          sessionId,
          draft.lines.map((l) => l.name),
          draft.lines.map((l) => l.quantity),
          draft.lines.map((l) => l.lineTotalCents),
          draft.lines.map((l) => l.unreadable),
        ],
      );
      const { tip } = draft;
      await client.query(
        `UPDATE sessions
            SET tax_cents = $2, service_cents = $3, printed_subtotal_cents = $4, printed_total_cents = $5,
                tip_mode = $6, tip_bps = $7, tip_fixed_cents = $8,
                version = version + 1, last_activity_at = now()
          WHERE id = $1`,
        [
          sessionId,
          draft.taxCents,
          draft.serviceCents,
          draft.printedSubtotalCents,
          draft.printedTotalCents,
          tip.mode,
          tip.mode === "percent" ? tip.bps : null,
          tip.mode === "fixed" ? tip.cents : null,
        ],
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
