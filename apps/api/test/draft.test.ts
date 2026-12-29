import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { LIMITS, type Draft } from "@dibs/split-math";
import { buildApp } from "../src/app.js";
import type { CreateSessionResponse, Snapshot } from "../src/sessions.js";
import { hashToken, newToken } from "../src/tokens.js";
import { testDatabaseUrl } from "./db.js";
import { openSession } from "./fixtures.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

async function createSession(): Promise<CreateSessionResponse> {
  const res = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName: "Rahul" } });
  expect(res.statusCode).toBe(201);
  return res.json<CreateSessionResponse>();
}

/** Guests join through #7's endpoint; until then, seed one directly. */
async function addGuest(sessionId: string): Promise<string> {
  const token = newToken();
  await pool.query(
    `INSERT INTO participants (session_id, display_name, token_hash, join_seq)
     VALUES ($1, 'Guest', $2, (SELECT max(join_seq) + 1 FROM participants WHERE session_id = $1))`,
    [sessionId, hashToken(token)],
  );
  return token;
}

function putDraft(sessionId: string, token: string, payload: unknown) {
  return app.inject({
    method: "PUT",
    url: `/api/sessions/${sessionId}/draft`,
    headers: { authorization: `Bearer ${token}` },
    payload: payload as object,
  });
}

async function snapshot(sessionId: string, token: string): Promise<Snapshot> {
  const res = await app.inject({
    method: "GET",
    url: `/api/sessions/${sessionId}/snapshot`,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.statusCode).toBe(200);
  return res.json<Snapshot>();
}

const receipt: Draft = {
  lines: [
    { name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
    { name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: true },
    { name: "Fries", quantity: 1, lineTotalCents: null, unreadable: false },
  ],
  taxCents: 302,
  serviceCents: null,
  printedSubtotalCents: 3400,
  printedTotalCents: 3702,
  tip: { mode: "percent", bps: 1800 },
};

describe("a new session's receipt", () => {
  it("is empty, with no tip", async () => {
    const { sessionId, hostToken } = await createSession();
    expect((await snapshot(sessionId, hostToken)).receipt).toEqual({
      lines: [],
      taxCents: null,
      serviceCents: null,
      printedSubtotalCents: null,
      printedTotalCents: null,
      tip: { mode: "percent", bps: 0 },
    });
  });
});

describe("PUT /api/sessions/:id/draft", () => {
  it("replaces the draft and returns the new snapshot with the version bumped", async () => {
    const { sessionId, hostToken } = await createSession();

    const res = await putDraft(sessionId, hostToken, receipt);

    expect(res.statusCode).toBe(200);
    const body = res.json<Snapshot>();
    expect(body.version).toBe(1);
    expect(body.receipt).toEqual({
      ...receipt,
      lines: receipt.lines.map((line) => ({ ...line, id: expect.any(String) as string })),
    });
  });

  it("persists, so a later snapshot returns the same receipt in the same order", async () => {
    const { sessionId, hostToken } = await createSession();
    await putDraft(sessionId, hostToken, receipt);

    const reloaded = await snapshot(sessionId, hostToken);

    expect(reloaded.receipt.lines.map((l) => l.name)).toEqual(["Nachos", "Beer", "Fries"]);
    expect(reloaded.receipt.lines.every((l) => typeof l.id === "string")).toBe(true);
    expect(reloaded.receipt.tip).toEqual({ mode: "percent", bps: 1800 });
  });

  it("replaces rather than appends: removed lines are gone", async () => {
    const { sessionId, hostToken } = await createSession();
    await putDraft(sessionId, hostToken, receipt);
    const res = await putDraft(sessionId, hostToken, { ...receipt, lines: [receipt.lines[1]] });

    expect(res.json<Snapshot>().version).toBe(2);
    expect((await snapshot(sessionId, hostToken)).receipt.lines.map((l) => l.name)).toEqual(["Beer"]);
  });

  it("stores a fixed tip", async () => {
    const { sessionId, hostToken } = await createSession();
    await putDraft(sessionId, hostToken, { ...receipt, tip: { mode: "fixed", cents: 750 } });
    expect((await snapshot(sessionId, hostToken)).receipt.tip).toEqual({ mode: "fixed", cents: 750 });
  });

  it("trims line names", async () => {
    const { sessionId, hostToken } = await createSession();
    const lines = [{ name: "  Nachos ", quantity: 1, lineTotalCents: 100, unreadable: false }];
    await putDraft(sessionId, hostToken, { ...receipt, lines });
    expect((await snapshot(sessionId, hostToken)).receipt.lines[0]?.name).toBe("Nachos");
  });

  it("rejects a guest token with not_host", async () => {
    const { sessionId, hostToken } = await createSession();
    const guestToken = await addGuest(sessionId);

    const res = await putDraft(sessionId, guestToken, receipt);

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "not_host" });
    expect((await snapshot(sessionId, hostToken)).version).toBe(0);
  });

  it("rejects no token or a wrong token as unauthorized", async () => {
    const { sessionId } = await createSession();
    const other = await createSession();
    expect((await putDraft(sessionId, other.hostToken, receipt)).statusCode).toBe(401);
    const res = await app.inject({ method: "PUT", url: `/api/sessions/${sessionId}/draft`, payload: receipt });
    expect(res.statusCode).toBe(401);
  });

  it.each(["open", "locked"])("rejects edits once the session is %s with wrong_status", async (status) => {
    const { sessionId, hostToken } = await openSession(app);
    if (status === "locked") await pool.query("UPDATE sessions SET status = 'locked' WHERE id = $1", [sessionId]);
    const before = await snapshot(sessionId, hostToken);

    const res = await putDraft(sessionId, hostToken, receipt);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "wrong_status" });
    expect(await snapshot(sessionId, hostToken)).toEqual(before);
  });

  it.each([
    ["no body", undefined],
    ["lines that aren't an array", { ...receipt, lines: "nope" }],
    ["a negative line total", { ...receipt, lines: [{ ...receipt.lines[0], lineTotalCents: -1 }] }],
    ["a fractional line total", { ...receipt, lines: [{ ...receipt.lines[0], lineTotalCents: 12.5 }] }],
    ["a line total as a decimal string", { ...receipt, lines: [{ ...receipt.lines[0], lineTotalCents: "12.50" }] }],
    ["a fractional quantity", { ...receipt, lines: [{ ...receipt.lines[0], quantity: 1.5 }] }],
    ["a missing unreadable flag", { ...receipt, lines: [{ name: "x", quantity: 1, lineTotalCents: 1 }] }],
    ["a non-string name", { ...receipt, lines: [{ ...receipt.lines[0], name: 5 }] }],
    ["negative tax", { ...receipt, taxCents: -1 }],
    ["an unsafe integer", { ...receipt, printedTotalCents: Number.MAX_SAFE_INTEGER + 1 }],
    ["an unknown tip mode", { ...receipt, tip: { mode: "vibes", bps: 1800 } }],
    ["a fixed tip with no amount", { ...receipt, tip: { mode: "fixed", cents: null } }],
    ["fractional tip bps", { ...receipt, tip: { mode: "percent", bps: 1800.5 } }],
  ])("rejects %s with invalid_draft and never coerces", async (_label, payload) => {
    const { sessionId, hostToken } = await createSession();

    const res = await putDraft(sessionId, hostToken, payload);

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "invalid_draft" });
    expect((await snapshot(sessionId, hostToken)).version).toBe(0);
  });

  it.each([
    [
      "101 lines",
      { lines: Array.from({ length: LIMITS.lines + 1 }, () => ({ name: "x", quantity: 1, lineTotalCents: 1, unreadable: false })) },
      { limit: "lines" },
    ],
    ["quantity 51", { lines: [{ name: "x", quantity: 51, lineTotalCents: 1, unreadable: false }] }, { limit: "quantity", line: 0 }],
    ["quantity 0", { lines: [{ name: "x", quantity: 0, lineTotalCents: 1, unreadable: false }] }, { limit: "quantity", line: 0 }],
    [
      "a $10,000.01 line",
      { lines: [{ name: "x", quantity: 1, lineTotalCents: LIMITS.lineTotalCents + 1, unreadable: false }] },
      { limit: "lineTotal", line: 0 },
    ],
    ["a grand total over $100,000", { lines: [], taxCents: LIMITS.grandTotalCents + 1 }, { limit: "grandTotal" }],
  ])("rejects %s with limit_exceeded", async (_label, extra, violation) => {
    const { sessionId, hostToken } = await createSession();

    const res = await putDraft(sessionId, hostToken, { ...receipt, ...extra });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "limit_exceeded", violations: [violation] });
    expect((await snapshot(sessionId, hostToken)).version).toBe(0);
  });

  it("accepts a draft whose checks fail: checks gate confirm, not saving", async () => {
    const { sessionId, hostToken } = await createSession();
    const res = await putDraft(sessionId, hostToken, { ...receipt, printedSubtotalCents: 1 });
    expect(res.statusCode).toBe(200);
  });
});

describe("GET /api/sessions/:id/snapshot with a guest token", () => {
  it("is allowed: any participant's token can read the snapshot", async () => {
    const { sessionId } = await createSession();
    const guestToken = await addGuest(sessionId);
    expect((await snapshot(sessionId, guestToken)).participants).toHaveLength(2);
  });
});
