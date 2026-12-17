import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { LIMITS, type Draft } from "@dibs/split-math";
import { buildApp } from "../src/app.js";
import type { CreateSessionResponse, Snapshot } from "../src/sessions.js";
import { hashToken, newToken } from "../src/tokens.js";
import { testDatabaseUrl } from "./db.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

const valid: Draft = {
  lines: [
    { name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
    { name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: true },
  ],
  taxCents: 302,
  serviceCents: null,
  printedSubtotalCents: 3400,
  printedTotalCents: 3702,
  tip: { mode: "percent", bps: 1800 },
};

/** A session whose draft has been saved; `version` is the draft the host is looking at. */
async function sessionWithDraft(draft: Draft = valid) {
  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName: "Rahul" } });
  const { sessionId, hostToken, joinToken } = created.json<CreateSessionResponse>();
  const put = await app.inject({
    method: "PUT",
    url: `/api/sessions/${sessionId}/draft`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: draft,
  });
  expect(put.statusCode).toBe(200);
  return { sessionId, hostToken, joinToken, version: put.json<Snapshot>().version };
}

function confirm(sessionId: string, token: string | null, payload: unknown) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/confirm`,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    payload: payload as object,
  });
}

async function snapshot(sessionId: string, token: string): Promise<Snapshot> {
  const res = await app.inject({
    method: "GET",
    url: `/api/sessions/${sessionId}/snapshot`,
    headers: { authorization: `Bearer ${token}` },
  });
  return res.json<Snapshot>();
}

async function rowCounts(sessionId: string) {
  const { rows } = await pool.query<{ units: string; opened: boolean }>(
    `SELECT (SELECT count(*) FROM units WHERE session_id = $1) AS units, opened_at IS NOT NULL AS opened
       FROM sessions WHERE id = $1`,
    [sessionId],
  );
  return { units: Number(rows[0]?.units), opened: rows[0]?.opened };
}

describe("POST /api/sessions/:id/confirm", () => {
  it("opens the session and expands every line into units that sum to its total (D4)", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft();

    const res = await confirm(sessionId, hostToken, { version });

    expect(res.statusCode).toBe(200);
    const body = res.json<Snapshot>();
    expect(body.status).toBe("open");
    expect(body.version).toBe(version + 1);
    const [nachos, beer] = body.receipt.lines;
    expect(body.units).toEqual([
      { id: expect.any(String) as string, lineId: nachos?.id, unitIndex: 0, amountCents: 1400 },
      { id: expect.any(String) as string, lineId: beer?.id, unitIndex: 0, amountCents: 667 },
      { id: expect.any(String) as string, lineId: beer?.id, unitIndex: 1, amountCents: 667 },
      { id: expect.any(String) as string, lineId: beer?.id, unitIndex: 2, amountCents: 666 },
    ]);
    expect(await rowCounts(sessionId)).toEqual({ units: 4, opened: true });
  });

  it("persists: a later snapshot is open with the same units", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft();
    const confirmed = (await confirm(sessionId, hostToken, { version })).json<Snapshot>();
    expect(await snapshot(sessionId, hostToken)).toEqual(confirmed);
  });

  it("allows the full 200 units", async () => {
    const lines = Array.from({ length: LIMITS.units / LIMITS.quantityMax }, () => ({
      name: "Shot",
      quantity: LIMITS.quantityMax,
      lineTotalCents: 1000,
      unreadable: false,
    }));
    const total = lines.length * 1000;
    const { sessionId, hostToken, version } = await sessionWithDraft({
      ...valid,
      lines,
      printedSubtotalCents: total,
      printedTotalCents: total + 302,
    });

    const res = await confirm(sessionId, hostToken, { version });

    expect(res.statusCode).toBe(200);
    const { units } = res.json<Snapshot>();
    expect(units).toHaveLength(LIMITS.units);
    expect(units.reduce((sum, u) => sum + u.amountCents, 0)).toBe(total);
  });

  it("names every rule the saved draft breaks, and changes nothing", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft({
      ...valid,
      lines: [...valid.lines, { name: "Fries", quantity: 1, lineTotalCents: null, unreadable: false }],
      printedTotalCents: 1,
    });

    const res = await confirm(sessionId, hostToken, { version });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "confirm_blocked",
      blockers: [{ rule: "missingAmount", line: 2 }, { rule: "subtotalCheck" }, { rule: "totalCheck" }],
    });
    expect(await rowCounts(sessionId)).toEqual({ units: 0, opened: false });
    expect((await snapshot(sessionId, hostToken)).status).toBe("draft");
  });

  it("rejects an empty draft with noLines", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft({
      ...valid,
      lines: [],
      taxCents: null,
      printedSubtotalCents: 0,
      printedTotalCents: 0,
    });
    const res = await confirm(sessionId, hostToken, { version });
    expect(res.json()).toEqual({ error: "confirm_blocked", blockers: [{ rule: "noLines" }, { rule: "zeroSubtotal" }] });
  });

  it("rejects confirming an older version than the saved draft with stale_draft", async () => {
    // The host's last edit was saved after the screen they confirmed from: what they saw isn't
    // what would open.
    const { sessionId, hostToken, version } = await sessionWithDraft();

    const res = await confirm(sessionId, hostToken, { version: version - 1 });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "stale_draft", version });
    expect(await rowCounts(sessionId)).toEqual({ units: 0, opened: false });
  });

  it("is host-only", async () => {
    const { sessionId, version } = await sessionWithDraft();
    const guestToken = newToken();
    await pool.query(
      `INSERT INTO participants (session_id, display_name, token_hash, join_seq) VALUES ($1, 'Guest', $2, 1)`,
      [sessionId, hashToken(guestToken)],
    );

    const res = await confirm(sessionId, guestToken, { version });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "not_host" });
    expect(await rowCounts(sessionId)).toEqual({ units: 0, opened: false });
  });

  it("rejects no token or another session's token as unauthorized", async () => {
    const { sessionId, version } = await sessionWithDraft();
    const other = await sessionWithDraft();
    expect((await confirm(sessionId, null, { version })).statusCode).toBe(401);
    expect((await confirm(sessionId, other.hostToken, { version })).statusCode).toBe(401);
  });

  it("is draft-only: confirming twice is wrong_status and creates no more units", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft();
    await confirm(sessionId, hostToken, { version });

    const res = await confirm(sessionId, hostToken, { version: version + 1 });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "wrong_status" });
    expect(await rowCounts(sessionId)).toEqual({ units: 4, opened: true });
  });

  it("rejects a locked session with wrong_status", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft();
    await pool.query("UPDATE sessions SET status = 'locked' WHERE id = $1", [sessionId]);
    expect((await confirm(sessionId, hostToken, { version })).json()).toEqual({ error: "wrong_status" });
  });

  it("serializes concurrent confirms: exactly one opens the session", async () => {
    const { sessionId, hostToken, version } = await sessionWithDraft();

    const results = await Promise.all([1, 2, 3].map(() => confirm(sessionId, hostToken, { version })));

    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect(await rowCounts(sessionId)).toEqual({ units: 4, opened: true });
  });

  it.each([
    ["no body", undefined],
    ["no version", {}],
    ["a string version", { version: "1" }],
    ["a fractional version", { version: 1.5 }],
  ])("rejects %s with invalid_request", async (_label, payload) => {
    const { sessionId, hostToken } = await sessionWithDraft();
    const res = await confirm(sessionId, hostToken, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_request" });
  });
});

describe("a draft's snapshot", () => {
  it("has no units", async () => {
    const { sessionId, hostToken } = await sessionWithDraft();
    expect((await snapshot(sessionId, hostToken)).units).toEqual([]);
  });
});
