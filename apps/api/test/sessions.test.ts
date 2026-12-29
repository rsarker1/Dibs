import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { CreateSessionResponse, Snapshot } from "../src/sessions.js";
import { testDatabaseUrl } from "./db.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

const TOKEN = /^[A-Za-z0-9_-]{22}$/; // 128 bits, base64url, unpadded

async function createSession(displayName = "Rahul"): Promise<CreateSessionResponse> {
  const res = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName } });
  expect(res.statusCode).toBe(201);
  return res.json<CreateSessionResponse>();
}

function getSnapshot(sessionId: string, authorization?: string) {
  return app.inject({
    method: "GET",
    url: `/api/sessions/${sessionId}/snapshot`,
    headers: authorization === undefined ? {} : { authorization },
  });
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();

describe("POST /api/sessions", () => {
  it("returns a session id and two distinct 128-bit base64url tokens", async () => {
    const created = await createSession();

    expect(created.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.joinToken).toMatch(TOKEN);
    expect(created.hostToken).toMatch(TOKEN);
    expect(created.hostToken).not.toBe(created.joinToken);
  });

  it("stores only the hash of the host token", async () => {
    const { sessionId, hostToken } = await createSession();

    const { rows } = await pool.query<Record<string, unknown>>("SELECT * FROM sessions WHERE id = $1", [sessionId]);
    const row = rows[0];
    expect(row?.host_token_hash).toEqual(sha256(hostToken));
    expect(JSON.stringify(row)).not.toContain(hostToken);
  });

  it("creates the host participant with join_seq 0 and a trimmed name", async () => {
    const { sessionId } = await createSession("  Rahul  ");

    const { rows } = await pool.query(
      "SELECT display_name, is_host, join_seq, token_hash FROM participants WHERE session_id = $1",
      [sessionId],
    );
    expect(rows).toEqual([{ display_name: "Rahul", is_host: true, join_seq: 0, token_hash: null }]);
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["31 characters", "x".repeat(31)],
  ])("rejects a %s display name", async (_label, displayName) => {
    const res = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName } });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "invalid_name" });
  });

  it("counts characters, not UTF-16 units, toward the 30 limit", async () => {
    const created = await createSession("🍕".repeat(30));
    expect(created.sessionId).toBeDefined();
  });

  it("rejects a missing body", async () => {
    const res = await app.inject({ method: "POST", url: "/api/sessions" });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET /api/sessions/:id/snapshot", () => {
  it("accepts the host token and returns the draft session", async () => {
    const { sessionId, hostToken } = await createSession("Rahul");

    const res = await getSnapshot(sessionId, `Bearer ${hostToken}`);

    expect(res.statusCode).toBe(200);
    const snapshot = res.json<Snapshot>();
    expect(snapshot).toMatchObject({ sessionId, status: "draft", version: 0 });
    expect(snapshot.participants).toEqual([
      {
        id: expect.any(String) as string,
        displayName: "Rahul",
        nameSuffix: null,
        isHost: true,
        phoneless: false,
        joinSeq: 0,
        paid: false,
      },
    ]);
  });

  it.each([
    ["no Authorization header", undefined],
    ["a non-Bearer scheme", "Basic abc"],
    ["a malformed token", "Bearer not a token"],
    ["a wrong token", `Bearer ${"A".repeat(22)}`],
  ])("rejects %s", async (_label, authorization) => {
    const { sessionId } = await createSession();

    const res = await getSnapshot(sessionId, authorization);

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
  });

  it("rejects the join token used as a bearer token", async () => {
    const { sessionId, joinToken } = await createSession();
    expect((await getSnapshot(sessionId, `Bearer ${joinToken}`)).statusCode).toBe(401);
  });

  it("rejects another session's host token", async () => {
    const a = await createSession();
    const b = await createSession();
    expect((await getSnapshot(a.sessionId, `Bearer ${b.hostToken}`)).statusCode).toBe(401);
  });

  it("answers an unknown session the same way as a wrong token", async () => {
    const { hostToken } = await createSession();

    const unknown = await getSnapshot("00000000-0000-4000-8000-000000000000", `Bearer ${hostToken}`);
    const malformed = await getSnapshot("not-a-uuid", `Bearer ${hostToken}`);

    expect(unknown.statusCode).toBe(401);
    expect(malformed.statusCode).toBe(401);
  });
});

describe("GET /api/join/:joinToken", () => {
  it("resolves a join token to its session id and status", async () => {
    const { sessionId, joinToken } = await createSession();

    const res = await app.inject({ method: "GET", url: `/api/join/${joinToken}` });

    // The status lets the join page explain a draft or locked bill before asking for a name.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId, status: "draft" });
  });

  it("returns 404 for an unknown join token", async () => {
    const res = await app.inject({ method: "GET", url: `/api/join/${"A".repeat(22)}` });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
  });
});
