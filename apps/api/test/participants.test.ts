import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { JoinResponse } from "../src/participants.js";
import type { CreateSessionResponse, SessionStatus, Snapshot } from "../src/sessions.js";
import { testDatabaseUrl } from "./db.js";
import { openSession } from "./fixtures.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

const TOKEN = /^[A-Za-z0-9_-]{22}$/;

/**
 * A session in the given status. Open is reached by a real confirm; locked is then set directly,
 * since locking isn't built yet.
 */
async function session(status: SessionStatus = "open") {
  if (status === "draft") {
    const res = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName: "Rahul" } });
    return res.json<CreateSessionResponse>();
  }
  const created = await openSession(app);
  if (status === "locked") await pool.query("UPDATE sessions SET status = 'locked' WHERE id = $1", [created.sessionId]);
  return created;
}

function join(sessionId: string, payload: unknown) {
  return app.inject({ method: "POST", url: `/api/sessions/${sessionId}/participants`, payload: payload as object });
}

async function joined(s: CreateSessionResponse, displayName: string): Promise<JoinResponse> {
  const res = await join(s.sessionId, { joinToken: s.joinToken, displayName });
  expect(res.statusCode).toBe(201);
  return res.json<JoinResponse>();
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

const labels = (snap: Snapshot) =>
  snap.participants.map((p) => (p.nameSuffix === null ? p.displayName : `${p.displayName} (${String(p.nameSuffix)})`));

async function version(sessionId: string): Promise<number> {
  const { rows } = await pool.query<{ version: string }>("SELECT version FROM sessions WHERE id = $1", [sessionId]);
  return Number(rows[0]?.version);
}

describe("POST /api/sessions/:id/participants", () => {
  it("adds a guest and returns a participant token that reads the snapshot", async () => {
    const s = await session();

    const { participantId, participantToken } = await joined(s, "  Alex  ");

    expect(participantToken).toMatch(TOKEN);
    const snap = await snapshot(s.sessionId, participantToken);
    expect(snap.participants).toEqual([
      expect.objectContaining({ displayName: "Rahul", isHost: true, joinSeq: 0 }),
      { id: participantId, displayName: "Alex", nameSuffix: null, isHost: false, phoneless: false, joinSeq: 1, paid: false },
    ]);
  });

  it("stores only a hash of the participant token", async () => {
    const s = await session();
    const { participantId, participantToken } = await joined(s, "Alex");
    const { rows } = await pool.query<{ token_hash: Buffer }>("SELECT token_hash FROM participants WHERE id = $1", [
      participantId,
    ]);
    expect(rows[0]?.token_hash.toString("utf8")).not.toContain(participantToken);
    expect(rows[0]?.token_hash).toHaveLength(32);
  });

  it("bumps the session version", async () => {
    const s = await session();
    const before = await version(s.sessionId);
    await joined(s, "Alex");
    expect(await version(s.sessionId)).toBe(before + 1);
  });

  it("gives each duplicate name the next suffix, ignoring case (D23)", async () => {
    const s = await session();
    await joined(s, "Alex");
    await joined(s, "alex");
    await joined(s, "Sam");
    const last = await joined(s, "ALEX");

    expect(labels(await snapshot(s.sessionId, last.participantToken))).toEqual([
      "Rahul",
      "Alex",
      "alex (2)",
      "Sam",
      "ALEX (3)",
    ]);
  });

  it("suffixes a guest who shares the host's name", async () => {
    const s = await session();
    const guest = await joined(s, "Rahul");
    expect(labels(await snapshot(s.sessionId, guest.participantToken))).toEqual(["Rahul", "Rahul (2)"]);
  });

  it("gives simultaneous joins with the same name distinct suffixes and join order", async () => {
    const s = await session();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => join(s.sessionId, { joinToken: s.joinToken, displayName: "Alex" })),
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(201));
    const snap = await snapshot(s.sessionId, s.hostToken);
    expect(snap.participants.map((p) => p.joinSeq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(snap.participants.slice(1).map((p) => p.nameSuffix).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      null, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  it("allows 30 participants, host included, and refuses the next with limit_exceeded", async () => {
    const s = await session();
    for (let i = 1; i < 30; i++) await joined(s, `Guest ${String(i)}`);
    const before = await version(s.sessionId);

    const res = await join(s.sessionId, { joinToken: s.joinToken, displayName: "One too many" });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "limit_exceeded" });
    expect((await snapshot(s.sessionId, s.hostToken)).participants).toHaveLength(30);
    expect(await version(s.sessionId)).toBe(before);
  });

  it.each(["draft", "locked"] as const)("refuses a %s session with wrong_status", async (status) => {
    const s = await session(status);

    const res = await join(s.sessionId, { joinToken: s.joinToken, displayName: "Alex" });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "wrong_status", status });
    expect((await snapshot(s.sessionId, s.hostToken)).participants).toHaveLength(1);
  });

  it.each([
    ["an empty name", ""],
    ["a blank name", "   "],
    ["a 31-character name", "x".repeat(31)],
    ["a non-string name", 42],
  ])("rejects %s with invalid_name", async (_label, displayName) => {
    const s = await session();
    const res = await join(s.sessionId, { joinToken: s.joinToken, displayName });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_name" });
  });

  it("accepts a 30-character name counted in characters, not UTF-16 units", async () => {
    const s = await session();
    await joined(s, "🍕".repeat(30));
  });

  it("requires the session's join token: the session id alone doesn't admit anyone", async () => {
    const s = await session();
    const other = await session();
    for (const payload of [{ displayName: "Alex" }, { joinToken: other.joinToken, displayName: "Alex" }]) {
      const res = await join(s.sessionId, payload);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "not_found" });
    }
  });

  it("returns not_found for an unknown or malformed session id", async () => {
    const s = await session();
    for (const id of ["00000000-0000-4000-8000-000000000000", "not-a-uuid"]) {
      expect((await join(id, { joinToken: s.joinToken, displayName: "Alex" })).statusCode).toBe(404);
    }
  });
});
