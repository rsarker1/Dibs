import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import type { ActionResponse } from "../src/actions.js";
import { buildApp } from "../src/app.js";
import type { JoinResponse } from "../src/participants.js";
import type { CreateSessionResponse, SessionStatus, Snapshot } from "../src/sessions.js";
import { testDatabaseUrl } from "./db.js";
import { openSession as openBill, RECEIPT_GRAND_TOTAL } from "./fixtures.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

const GRAND_TOTAL = RECEIPT_GRAND_TOTAL;

/** An open session (units as in fixtures.ts) with the host "Rahul" and `guests` guests. */
async function openSession(guests = 1) {
  const { sessionId, joinToken, hostToken } = await openBill(app);
  const joined: JoinResponse[] = [];
  for (let i = 1; i <= guests; i++) {
    const res = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/participants`,
      payload: { joinToken, displayName: `Guest ${String(i)}` },
    });
    joined.push(res.json<JoinResponse>());
  }
  const snap = await snapshot(sessionId, hostToken);
  const hostId = snap.participants.find((p) => p.isHost)?.id ?? "";
  const [nachos, beer1, beer2, beer3] = snap.units.map((u) => u.id) as [string, string, string, string];
  return { sessionId, hostToken, hostId, guests: joined, units: { nachos, beer1, beer2, beer3 } };
}

async function snapshot(sessionId: string, token: string): Promise<Snapshot> {
  const res = await app.inject({
    method: "GET",
    url: `/api/sessions/${sessionId}/snapshot`,
    headers: { authorization: `Bearer ${token}` },
  });
  return res.json<Snapshot>();
}

function act(sessionId: string, token: string, payload: object) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/actions`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

const claim = (unitId: unknown, extra: object = {}) => ({ actionId: randomUUID(), type: "claim", unitId, ...extra });
const unclaim = (unitId: unknown, extra: object = {}) => ({ actionId: randomUUID(), type: "unclaim", unitId, ...extra });

const guest = (s: Awaited<ReturnType<typeof openSession>>, i = 0) => {
  const g = s.guests[i];
  if (!g) throw new Error(`no guest ${String(i)}`);
  return g;
};

async function setStatus(sessionId: string, status: SessionStatus) {
  await pool.query("UPDATE sessions SET status = $2 WHERE id = $1", [sessionId, status]);
}

async function version(sessionId: string): Promise<number> {
  const { rows } = await pool.query<{ version: string }>("SELECT version FROM sessions WHERE id = $1", [sessionId]);
  return Number(rows[0]?.version);
}

async function claimers(unitId: string): Promise<string[]> {
  const { rows } = await pool.query<{ participant_id: string }>(
    "SELECT participant_id FROM claims WHERE unit_id = $1 ORDER BY participant_id",
    [unitId],
  );
  return rows.map((r) => r.participant_id);
}

const totalOf = (snap: Snapshot, participantId: string) =>
  snap.split?.participants.find((p) => p.participantId === participantId)?.totalCents;

/** Σ every participant's total plus Unclaimed: must be the grand total exactly (§5.3). */
const reconciled = (snap: Snapshot) =>
  (snap.split?.participants.reduce((sum, p) => sum + p.totalCents, 0) ?? NaN) + (snap.split?.unclaimedCents ?? NaN);

describe("the snapshot's claims and split", () => {
  it("has no split while draft, when there are no units yet", async () => {
    const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName: "Rahul" } });
    const { sessionId, hostToken } = created.json<CreateSessionResponse>();
    const snap = await snapshot(sessionId, hostToken);
    expect(snap.claims).toEqual([]);
    expect(snap.split).toBeNull();
  });

  it("puts the whole bill under Unclaimed when the bill opens", async () => {
    const s = await openSession();
    const snap = await snapshot(s.sessionId, s.hostToken);
    expect(snap.split?.grandTotalCents).toBe(GRAND_TOTAL);
    expect(snap.split?.unclaimedCents).toBe(GRAND_TOTAL);
    expect(snap.split?.participants.map((p) => p.totalCents)).toEqual([0, 0]);
  });
});

describe("claim and unclaim", () => {
  it("claims a unit for the calling guest and returns the new version and split", async () => {
    const s = await openSession();
    const g = guest(s);
    const before = await version(s.sessionId);

    const res = await act(s.sessionId, g.participantToken, claim(s.units.nachos));

    expect(res.statusCode).toBe(200);
    const body = res.json<ActionResponse>();
    expect(body.version).toBe(before + 1);
    expect(body.snapshot.claims).toEqual([{ unitId: s.units.nachos, participantId: g.participantId }]);
    // Nachos is 1400 / 3400 of the bill: 4314 × 14/34 = 1776.35… → 1776.
    expect(totalOf(body.snapshot, g.participantId)).toBe(1776);
    expect(body.snapshot.split?.unclaimedCents).toBe(GRAND_TOTAL - 1776);
    expect(body.snapshot.split?.participants.find((p) => p.participantId === g.participantId)?.units).toEqual([
      { unitId: s.units.nachos, numerator: 1, denominator: 1 },
    ]);
  });

  it("claims for the host's own row when called with the host token", async () => {
    const s = await openSession();
    const res = await act(s.sessionId, s.hostToken, claim(s.units.beer1));
    expect(res.json<ActionResponse>().snapshot.claims).toEqual([{ unitId: s.units.beer1, participantId: s.hostId }]);
  });

  it("splits a shared unit evenly, shown as a fraction of its exact price (D25)", async () => {
    const s = await openSession(2);
    await act(s.sessionId, guest(s, 0).participantToken, claim(s.units.nachos));
    await act(s.sessionId, guest(s, 1).participantToken, claim(s.units.nachos));
    const res = await act(s.sessionId, s.hostToken, claim(s.units.nachos));

    const snap = res.json<ActionResponse>().snapshot;
    expect(snap.split?.participants.map((p) => p.units)).toEqual([
      [{ unitId: s.units.nachos, numerator: 1, denominator: 3 }],
      [{ unitId: s.units.nachos, numerator: 1, denominator: 3 }],
      [{ unitId: s.units.nachos, numerator: 1, denominator: 3 }],
    ]);
    // 1776.35… / 3 = 592.11… each; the stray cent goes to Unclaimed (2537.64…), the larger remainder.
    expect(snap.split?.participants.map((p) => p.totalCents)).toEqual([592, 592, 592]);
    expect(reconciled(snap)).toBe(GRAND_TOTAL);
  });

  it("unclaims, and the claimed units' share goes back to Unclaimed", async () => {
    const s = await openSession();
    const g = guest(s);
    await act(s.sessionId, g.participantToken, claim(s.units.nachos));

    const res = await act(s.sessionId, g.participantToken, unclaim(s.units.nachos));

    expect(res.statusCode).toBe(200);
    const snap = res.json<ActionResponse>().snapshot;
    expect(snap.claims).toEqual([]);
    expect(snap.split?.unclaimedCents).toBe(GRAND_TOTAL);
  });

  it("is explicit, never a toggle: claiming twice keeps one claim, unclaiming twice keeps none (D10)", async () => {
    const s = await openSession();
    const g = guest(s);

    expect((await act(s.sessionId, g.participantToken, claim(s.units.beer2))).statusCode).toBe(200);
    expect((await act(s.sessionId, g.participantToken, claim(s.units.beer2))).statusCode).toBe(200);
    expect(await claimers(s.units.beer2)).toEqual([g.participantId]);

    expect((await act(s.sessionId, g.participantToken, unclaim(s.units.beer2))).statusCode).toBe(200);
    expect((await act(s.sessionId, g.participantToken, unclaim(s.units.beer2))).statusCode).toBe(200);
    expect(await claimers(s.units.beer2)).toEqual([]);
  });

  it("keeps every total summing to the grand total, Unclaimed included, through claims and unclaims", async () => {
    const s = await openSession(2);
    const [a, b] = [guest(s, 0).participantToken, guest(s, 1).participantToken];
    const steps = [
      [a, claim(s.units.nachos)],
      [b, claim(s.units.nachos)],
      [s.hostToken, claim(s.units.beer1)],
      [a, claim(s.units.beer1)],
      [b, claim(s.units.beer3)],
      [a, unclaim(s.units.nachos)],
      [s.hostToken, claim(s.units.beer2)],
    ] as const;
    for (const [token, action] of steps) {
      const snap = (await act(s.sessionId, token, action)).json<ActionResponse>().snapshot;
      expect(reconciled(snap)).toBe(GRAND_TOTAL);
    }
  });

  it("lets a guest name themselves as participantId", async () => {
    const s = await openSession();
    const g = guest(s);
    const res = await act(s.sessionId, g.participantToken, claim(s.units.nachos, { participantId: g.participantId }));
    expect(res.statusCode).toBe(200);
  });

  it.each(["claim", "unclaim"] as const)("refuses a guest's %s for someone else with not_host", async (type) => {
    const s = await openSession(2);
    await act(s.sessionId, guest(s, 1).participantToken, claim(s.units.nachos));
    const before = await version(s.sessionId);

    const action = type === "claim" ? claim : unclaim;
    const forOther = await act(
      s.sessionId,
      guest(s, 0).participantToken,
      action(s.units.nachos, { participantId: guest(s, 1).participantId }),
    );
    const forHost = await act(s.sessionId, guest(s, 0).participantToken, action(s.units.nachos, { participantId: s.hostId }));
    // A made-up id is refused the same way, so a guest can't probe which ids exist.
    const forNobody = await act(s.sessionId, guest(s, 0).participantToken, action(s.units.nachos, { participantId: randomUUID() }));

    for (const res of [forOther, forHost, forNobody]) {
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "not_host" });
    }
    expect(await version(s.sessionId)).toBe(before);
    expect(await claimers(s.units.nachos)).toEqual([guest(s, 1).participantId]);
  });

  it("lets the host claim and unclaim for another participant", async () => {
    const s = await openSession();
    const g = guest(s);
    await act(s.sessionId, s.hostToken, claim(s.units.nachos, { participantId: g.participantId }));
    expect(await claimers(s.units.nachos)).toEqual([g.participantId]);
    await act(s.sessionId, s.hostToken, unclaim(s.units.nachos, { participantId: g.participantId }));
    expect(await claimers(s.units.nachos)).toEqual([]);
  });

  it("refuses the host naming a participant of another session with unknown_participant", async () => {
    const s = await openSession();
    const other = await openSession();
    const res = await act(s.sessionId, s.hostToken, claim(s.units.nachos, { participantId: guest(other).participantId }));
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "unknown_participant" });
  });

  it.each([
    ["a unit of another session", "other"],
    ["a unit that doesn't exist", "random"],
  ])("refuses %s with unknown_unit", async (_label, which) => {
    const s = await openSession();
    const other = await openSession();
    const unitId = which === "other" ? other.units.nachos : randomUUID();
    const before = await version(s.sessionId);

    const res = await act(s.sessionId, guest(s).participantToken, claim(unitId));

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "unknown_unit" });
    expect(await version(s.sessionId)).toBe(before);
  });

  it.each([
    ["no unitId", { actionId: randomUUID(), type: "claim" }],
    ["a non-uuid unitId", claim("nachos")],
    ["a numeric unitId", claim(7)],
    ["a non-uuid participantId", { ...claim(randomUUID()), participantId: "me" }],
    ["a null participantId", { ...unclaim(randomUUID()), participantId: null }],
  ])("rejects %s with invalid_request", async (_label, payload) => {
    const s = await openSession();
    const res = await act(s.sessionId, s.hostToken, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_request" });
  });

  it.each([
    ["claim", "draft"],
    ["claim", "locked"],
    ["unclaim", "draft"],
    ["unclaim", "locked"],
  ] as const)("refuses %s outside open: %s is wrong_status", async (type, status) => {
    const s = await openSession();
    const g = guest(s);
    await act(s.sessionId, g.participantToken, claim(s.units.nachos));
    await setStatus(s.sessionId, status);
    const before = await version(s.sessionId);

    const action = type === "claim" ? claim(s.units.beer1) : unclaim(s.units.nachos);
    const res = await act(s.sessionId, g.participantToken, action);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "wrong_status" });
    expect(await version(s.sessionId)).toBe(before);
    expect(await claimers(s.units.nachos)).toEqual([g.participantId]);
    expect(await claimers(s.units.beer1)).toEqual([]);
  });
});

describe("concurrency (§10.3)", () => {
  // 30 is the participant limit, host included.
  it.each([2, 10, 30])("lands %i parallel claims on one unit, with strictly increasing versions", async (n) => {
    const s = await openSession(n - 1);
    const tokens = [s.hostToken, ...s.guests.map((g) => g.participantToken)];
    const before = await version(s.sessionId);

    const results = await Promise.all(tokens.map((token) => act(s.sessionId, token, claim(s.units.nachos))));

    expect(results.map((r) => r.statusCode)).toEqual(tokens.map(() => 200));
    const expected = [s.hostId, ...s.guests.map((g) => g.participantId)].sort();
    expect(await claimers(s.units.nachos)).toEqual(expected);
    // Each claim got its own version: together exactly before+1 … before+n.
    const versions = results.map((r) => r.json<ActionResponse>().version).sort((a, b) => a - b);
    expect(versions).toEqual(Array.from({ length: n }, (_, i) => before + 1 + i));
    expect(await version(s.sessionId)).toBe(before + n);
    // The highest version saw every claim.
    const last = results.map((r) => r.json<ActionResponse>()).find((r) => r.version === before + n);
    expect(last?.snapshot.claims).toHaveLength(n);
    expect(last && reconciled(last.snapshot)).toBe(GRAND_TOTAL);
  });

  it("applies a retried claim once: a later unclaim isn't undone by the retry", async () => {
    const s = await openSession();
    const g = guest(s);
    const first = claim(s.units.nachos);

    const original = await act(s.sessionId, g.participantToken, first);
    await act(s.sessionId, g.participantToken, unclaim(s.units.nachos));
    const before = await version(s.sessionId);
    const retry = await act(s.sessionId, g.participantToken, first);

    expect(retry.statusCode).toBe(200);
    expect(retry.body).toBe(original.body);
    expect(await version(s.sessionId)).toBe(before);
    expect(await claimers(s.units.nachos)).toEqual([]);
  });

  it("applies concurrent copies of one claim once, with identical responses", async () => {
    const s = await openSession();
    const g = guest(s);
    const action = claim(s.units.nachos);
    const before = await version(s.sessionId);

    const results = await Promise.all([1, 2, 3, 4, 5].map(() => act(s.sessionId, g.participantToken, action)));

    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body)).size).toBe(1);
    expect(await version(s.sessionId)).toBe(before + 1);
  });
});
