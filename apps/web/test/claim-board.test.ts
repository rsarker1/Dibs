import { describe, expect, it } from "vitest";
import type { Snapshot } from "../src/api";
import { applyPending, currentSplit, initials, unitRows, type ClaimAction } from "../src/claim-board";

const person = (id: string, displayName: string, joinSeq: number, nameSuffix: number | null = null) => ({
  id,
  displayName,
  nameSuffix,
  isHost: joinSeq === 0,
  phoneless: false,
  joinSeq,
  paid: false,
});

const snapshot: Snapshot = {
  sessionId: "s",
  status: "open",
  version: 3,
  participants: [person("host", "Rahul", 0), person("alex", "Alex", 1)],
  receipt: {
    lines: [
      { id: "l1", name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
      { id: "l2", name: "Beer", quantity: 2, lineTotalCents: 1000, unreadable: false },
    ],
    taxCents: null,
    serviceCents: null,
    printedSubtotalCents: 2400,
    printedTotalCents: 2400,
    tip: { mode: "percent", bps: 0 },
  },
  units: [
    { id: "u1", lineId: "l1", unitIndex: 0, amountCents: 1400 },
    { id: "u2", lineId: "l2", unitIndex: 0, amountCents: 500 },
    { id: "u3", lineId: "l2", unitIndex: 1, amountCents: 500 },
  ],
  claims: [{ unitId: "u1", participantId: "alex" }],
  // Deliberately not what computeSplit gives, to tell the server's split from a local one.
  split: {
    itemSubtotalCents: 2400,
    tipCents: 0,
    grandTotalCents: 2400,
    participants: [
      { participantId: "host", totalCents: 0, units: [] },
      { participantId: "alex", totalCents: 1, units: [] },
    ],
    unclaimedCents: 2399,
  },
};

const action = (type: ClaimAction["type"], unitId: string, participantId: string): ClaimAction => ({
  actionId: `${type}-${unitId}-${participantId}`,
  type,
  unitId,
  participantId,
});

describe("applyPending", () => {
  it("applies claims and unclaims in order, never duplicating a claim", () => {
    const claims = applyPending(snapshot.claims, [
      action("claim", "u2", "host"),
      action("claim", "u1", "alex"),
      action("unclaim", "u1", "alex"),
      action("claim", "u1", "host"),
    ]);
    expect(claims).toEqual([
      { unitId: "u2", participantId: "host" },
      { unitId: "u1", participantId: "host" },
    ]);
  });
});

describe("currentSplit", () => {
  it("is the server's split when nothing is pending", () => {
    expect(currentSplit(snapshot, [])).toBe(snapshot.split);
  });

  it("recomputes locally with pending actions applied", () => {
    const split = currentSplit(snapshot, [action("claim", "u2", "host")]);
    expect(split?.participants.map((p) => p.totalCents)).toEqual([500, 1400]);
    expect(split?.unclaimedCents).toBe(500);
  });

  it("stays null while draft", () => {
    expect(currentSplit({ ...snapshot, split: null }, [action("claim", "u2", "host")])).toBeNull();
  });
});

describe("unitRows", () => {
  it("gives one row per unit, numbering units of the same line, with claimers in join order", () => {
    const rows = unitRows(snapshot, [...snapshot.claims, { unitId: "u1", participantId: "host" }], "host");
    expect(rows.map((r) => [r.label, r.amountCents, r.claimers.map((p) => p.id), r.mine])).toEqual([
      ["Nachos", 1400, ["host", "alex"], true],
      ["Beer 1 of 2", 500, [], false],
      ["Beer 2 of 2", 500, [], false],
    ]);
  });
});

describe("initials", () => {
  it("is the first letter, uppercased, with the duplicate-name suffix", () => {
    expect(initials({ displayName: "alex", nameSuffix: null })).toBe("A");
    expect(initials({ displayName: "Alex", nameSuffix: 2 })).toBe("A2");
    expect(initials({ displayName: "Émile", nameSuffix: null })).toBe("É");
  });
});
