import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { computeSplit, type DraftLine, type SplitResult, type Tip } from "@dibs/split-math";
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

export interface SnapshotLine extends DraftLine {
  id: string;
}

/** The receipt: the draft while `draft` (spec §6.3). Blank amounts are null. */
export interface SnapshotReceipt {
  lines: SnapshotLine[];
  taxCents: number | null;
  serviceCents: number | null;
  printedSubtotalCents: number | null;
  printedTotalCents: number | null;
  tip: Tip;
}

/** One claimable piece of a line (D4). None until the host confirms. */
export interface SnapshotUnit {
  id: string;
  lineId: string;
  unitIndex: number;
  amountCents: number;
}

/** "This participant had a share of this unit" (D10). */
export interface SnapshotClaim {
  unitId: string;
  participantId: string;
}

/** The whole session as every viewer sees it. Viewer-independent, so it can be broadcast as is (D14). */
export interface Snapshot {
  sessionId: string;
  status: SessionStatus;
  version: number;
  participants: SnapshotParticipant[];
  receipt: SnapshotReceipt;
  /** In receipt order: by line position, then unit index. */
  units: SnapshotUnit[];
  /** In unit order, then join order. */
  claims: SnapshotClaim[];
  /**
   * The server's split (D12): every total, Unclaimed included, summing to the grand total. Null
   * while draft, which has no units yet.
   */
  split: SplitResult | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres rejects a malformed uuid with an error; callers check first and answer 404 or 401. */
export const isUuid = (value: string) => UUID.test(value);

/** Spec §4.3: 1–30 characters after trimming. Counts code points, as Postgres char_length does. */
export function parseDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= 30 ? name : null;
}

export type Viewer = { role: "host" } | { role: "guest"; participantId: string };

/**
 * Resolves the bearer token to who is calling, or null. An unknown session and a wrong
 * token are indistinguishable to the caller.
 */
export async function authenticate(
  pool: Pool,
  sessionId: string,
  authorization: string | undefined,
): Promise<Viewer | null> {
  const token = bearerToken(authorization);
  if (token === null || !isUuid(sessionId)) return null;
  const hash = hashToken(token);

  // The guest lookup is by hash equality in the index; the host comparison is constant-time.
  const { rows } = await pool.query<{ host_token_hash: Buffer; participant_id: string | null }>(
    `SELECT s.host_token_hash,
            (SELECT p.id FROM participants p WHERE p.session_id = s.id AND p.token_hash = $2) AS participant_id
       FROM sessions s WHERE s.id = $1`,
    [sessionId, hash],
  );
  const row = rows[0];
  if (!row) return null;
  if (timingSafeEqual(row.host_token_hash, hash)) return { role: "host" };
  if (row.participant_id !== null) return { role: "guest", participantId: row.participant_id };
  return null;
}

interface SessionRow {
  status: SessionStatus;
  version: string;
  tax_cents: string | null;
  service_cents: string | null;
  printed_subtotal_cents: string | null;
  printed_total_cents: string | null;
  tip_mode: "percent" | "fixed";
  tip_bps: number | null;
  tip_fixed_cents: string | null;
}

// pg returns bigint as a string. Every money column is bounded far below 2^53 (§4.3).
const cents = (value: string | null) => (value === null ? null : Number(value));

function tipOf(row: SessionRow): Tip {
  return row.tip_mode === "fixed"
    ? { mode: "fixed", cents: Number(row.tip_fixed_cents) }
    : { mode: "percent", bps: Number(row.tip_bps) };
}

export async function loadSnapshot(pool: Pool | PoolClient, sessionId: string): Promise<Snapshot> {
  const session = await pool.query<SessionRow>(
    `SELECT status, version, tax_cents, service_cents, printed_subtotal_cents, printed_total_cents,
            tip_mode, tip_bps, tip_fixed_cents
       FROM sessions WHERE id = $1`,
    [sessionId],
  );
  const row = session.rows[0];
  if (!row) throw new Error(`session ${sessionId} vanished`);

  const lines = await pool.query<Omit<SnapshotLine, "lineTotalCents"> & { lineTotalCents: string | null }>(
    `SELECT id, name, quantity, line_total_cents AS "lineTotalCents", unreadable
       FROM line_items WHERE session_id = $1 ORDER BY position`,
    [sessionId],
  );

  const participants = await pool.query<SnapshotParticipant>(
    `SELECT id, display_name AS "displayName", name_suffix AS "nameSuffix", is_host AS "isHost",
            phoneless, join_seq AS "joinSeq", paid_at IS NOT NULL AS paid
       FROM participants WHERE session_id = $1 ORDER BY join_seq`,
    [sessionId],
  );

  const units = await pool.query<Omit<SnapshotUnit, "amountCents"> & { amountCents: string }>(
    `SELECT u.id, u.line_item_id AS "lineId", u.unit_index AS "unitIndex", u.amount_cents AS "amountCents"
       FROM units u JOIN line_items l ON l.id = u.line_item_id
      WHERE u.session_id = $1 ORDER BY l.position, u.unit_index`,
    [sessionId],
  );

  const claims = await pool.query<SnapshotClaim>(
    `SELECT c.unit_id AS "unitId", c.participant_id AS "participantId"
       FROM claims c
       JOIN units u ON u.id = c.unit_id
       JOIN line_items l ON l.id = u.line_item_id
       JOIN participants p ON p.id = c.participant_id
      WHERE c.session_id = $1
      ORDER BY l.position, u.unit_index, p.join_seq`,
    [sessionId],
  );

  const snapshotUnits = units.rows.map((unit) => ({ ...unit, amountCents: Number(unit.amountCents) }));
  const tip = tipOf(row);
  const split =
    row.status === "draft"
      ? null
      : computeSplit({
          units: snapshotUnits,
          claims: claims.rows,
          participants: participants.rows,
          // Blank tax and service count as zero, as on the review screen.
          taxCents: cents(row.tax_cents) ?? 0,
          serviceCents: cents(row.service_cents) ?? 0,
          tip,
        });

  return {
    sessionId,
    status: row.status,
    version: Number(row.version),
    participants: participants.rows,
    receipt: {
      lines: lines.rows.map((line) => ({ ...line, lineTotalCents: cents(line.lineTotalCents) })),
      taxCents: cents(row.tax_cents),
      serviceCents: cents(row.service_cents),
      printedSubtotalCents: cents(row.printed_subtotal_cents),
      printedTotalCents: cents(row.printed_total_cents),
      tip,
    },
    units: snapshotUnits,
    claims: claims.rows,
    split,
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
    const { rows } = await pool.query<{ id: string; status: SessionStatus }>(
      "SELECT id, status FROM sessions WHERE join_token = $1",
      [req.params.joinToken],
    );
    const row = rows[0];
    if (row === undefined) return reply.code(404).send({ error: "not_found" });
    // The status lets the page say "still setting up" or "locked" before asking a guest's name.
    return { sessionId: row.id, status: row.status };
  });
}
