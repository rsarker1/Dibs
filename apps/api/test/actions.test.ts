import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import type { ActionResponse } from "../src/actions.js";
import { buildApp } from "../src/app.js";
import type { JoinResponse } from "../src/participants.js";
import type { CreateSessionResponse, SessionStatus, Snapshot } from "../src/sessions.js";
import { testDatabaseUrl } from "./db.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

/** An open session with the host "Rahul" and one guest per name given. */
async function openSession(...guests: string[]) {
  const res = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName: "Rahul" } });
  const s = res.json<CreateSessionResponse>();
  await setStatus(s.sessionId, "open");
  const joined: JoinResponse[] = [];
  for (const displayName of guests) {
    const j = await app.inject({
      method: "POST",
      url: `/api/sessions/${s.sessionId}/participants`,
      payload: { joinToken: s.joinToken, displayName },
    });
    joined.push(j.json<JoinResponse>());
  }
  return { ...s, guests: joined };
}

async function setStatus(sessionId: string, status: SessionStatus) {
  await pool.query("UPDATE sessions SET status = $2 WHERE id = $1", [sessionId, status]);
}

function act(sessionId: string, token: string | null, payload: unknown) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/actions`,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    payload: payload as object,
  });
}

const rename = (name: unknown, actionId: string = randomUUID()) => ({ actionId, type: "rename", name });

const labels = (snap: Snapshot) =>
  snap.participants.map((p) => (p.nameSuffix === null ? p.displayName : `${p.displayName} (${String(p.nameSuffix)})`));

async function version(sessionId: string): Promise<number> {
  const { rows } = await pool.query<{ version: string }>("SELECT version FROM sessions WHERE id = $1", [sessionId]);
  return Number(rows[0]?.version);
}

describe("POST /api/sessions/:id/actions rename", () => {
  it("renames the calling guest and returns the new version and snapshot", async () => {
    const s = await openSession("Alex");
    const before = await version(s.sessionId);

    const res = await act(s.sessionId, s.guests[0]?.participantToken ?? null, rename("  Sam "));

    expect(res.statusCode).toBe(200);
    const body = res.json<ActionResponse>();
    expect(body.version).toBe(before + 1);
    expect(body.snapshot.version).toBe(before + 1);
    expect(labels(body.snapshot)).toEqual(["Rahul", "Sam"]);
  });

  it("renames the host's own row when called with the host token", async () => {
    const s = await openSession("Alex");
    const res = await act(s.sessionId, s.hostToken, rename("Rahul S"));
    expect(labels(res.json<ActionResponse>().snapshot)).toEqual(["Rahul S", "Alex"]);
  });

  it("suffixes a rename onto a taken name, and drops the suffix when renaming away (D23)", async () => {
    const s = await openSession("Alex", "Sam");
    const sam = s.guests[1]?.participantToken ?? null;

    const taken = await act(s.sessionId, sam, rename("alex"));
    expect(labels(taken.json<ActionResponse>().snapshot)).toEqual(["Rahul", "Alex", "alex (2)"]);

    const away = await act(s.sessionId, sam, rename("Sam"));
    expect(labels(away.json<ActionResponse>().snapshot)).toEqual(["Rahul", "Alex", "Sam"]);
  });

  it("keeps a participant's suffix when they rename to the name they already have", async () => {
    const s = await openSession("Alex", "Alex", "Alex");
    const res = await act(s.sessionId, s.guests[1]?.participantToken ?? null, rename("Alex"));
    expect(labels(res.json<ActionResponse>().snapshot)).toEqual(["Rahul", "Alex", "Alex (2)", "Alex (3)"]);
  });

  it.each([
    ["an empty name", ""],
    ["a 31-character name", "x".repeat(31)],
    ["no name", undefined],
  ])("rejects %s with invalid_name", async (_label, name) => {
    const s = await openSession("Alex");
    const res = await act(s.sessionId, s.hostToken, rename(name));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_name" });
  });

  it.each(["draft", "locked"] as const)("is open-only: a %s session is wrong_status", async (status) => {
    const s = await openSession("Alex");
    await setStatus(s.sessionId, status);
    const before = await version(s.sessionId);

    const res = await act(s.sessionId, s.guests[0]?.participantToken ?? null, rename("Sam"));

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "wrong_status" });
    expect(await version(s.sessionId)).toBe(before);
  });
});

describe("POST /api/sessions/:id/actions", () => {
  it("applies a repeated actionId once and returns the identical response (§7.3)", async () => {
    const s = await openSession("Alex");
    const token = s.guests[0]?.participantToken ?? null;
    const actionId = randomUUID();
    const before = await version(s.sessionId);

    const first = await act(s.sessionId, token, rename("Sam", actionId));
    // A later action, so a re-applied retry would show up in the version.
    await act(s.sessionId, token, rename("Jo"));
    const retry = await act(s.sessionId, token, rename("Sam", actionId));

    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(await version(s.sessionId)).toBe(before + 2);
  });

  it("applies concurrent copies of one actionId once, with identical responses", async () => {
    const s = await openSession("Alex");
    const token = s.guests[0]?.participantToken ?? null;
    const actionId = randomUUID();
    const before = await version(s.sessionId);

    const results = await Promise.all([1, 2, 3, 4].map(() => act(s.sessionId, token, rename("Sam", actionId))));

    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body)).size).toBe(1);
    expect(await version(s.sessionId)).toBe(before + 1);
  });

  it("doesn't record a refused action, so its retry is evaluated afresh", async () => {
    const s = await openSession("Alex");
    const token = s.guests[0]?.participantToken ?? null;
    const actionId = randomUUID();
    await setStatus(s.sessionId, "locked");
    expect((await act(s.sessionId, token, rename("Sam", actionId))).statusCode).toBe(409);

    await setStatus(s.sessionId, "open");
    const retry = await act(s.sessionId, token, rename("Sam", actionId));

    expect(retry.statusCode).toBe(200);
  });

  it("scopes actionIds to the session", async () => {
    const a = await openSession("Alex");
    const b = await openSession("Bo");
    const actionId = randomUUID();
    await act(a.sessionId, a.hostToken, rename("Host A", actionId));

    const res = await act(b.sessionId, b.hostToken, rename("Host B", actionId));

    expect(labels(res.json<ActionResponse>().snapshot)).toEqual(["Host B", "Bo"]);
  });

  it("rejects no token or another session's token as unauthorized", async () => {
    const s = await openSession();
    const other = await openSession();
    expect((await act(s.sessionId, null, rename("Sam"))).statusCode).toBe(401);
    expect((await act(s.sessionId, other.hostToken, rename("Sam"))).statusCode).toBe(401);
  });

  it.each([
    ["no body", undefined],
    ["no actionId", { type: "rename", name: "Sam" }],
    ["a non-uuid actionId", { actionId: "abc", type: "rename", name: "Sam" }],
    ["an unknown type", { actionId: randomUUID(), type: "teleport" }],
  ])("rejects %s with invalid_request", async (_label, payload) => {
    const s = await openSession();
    const res = await act(s.sessionId, s.hostToken, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_request" });
  });
});
