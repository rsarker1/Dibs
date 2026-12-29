import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeSplit } from "@dibs/split-math";
import { App } from "../src/App";
import type { Snapshot, SnapshotClaim, SnapshotParticipant } from "../src/api";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const JOIN = "joinTokenAAAAAAAAAAAAA";
const HOST = "hostTokenBBBBBBBBBBBBB";
const GUEST = "guestTokenCCCCCCCCCCCC";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const person = (id: string, displayName: string, joinSeq: number) =>
  ({ id, displayName, nameSuffix: null, isHost: joinSeq === 0, phoneless: false, joinSeq, paid: false }) satisfies SnapshotParticipant;

// Nachos 1400, Beer 667 / 667 / 666; tax 302, tip 18% (612): grand total $43.14.
const receipt: Snapshot["receipt"] = {
  lines: [
    { id: "nachos", name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
    { id: "beer", name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: false },
  ],
  taxCents: 302,
  serviceCents: null,
  printedSubtotalCents: 3400,
  printedTotalCents: 3702,
  tip: { mode: "percent", bps: 1800 },
};
const units: Snapshot["units"] = [
  { id: "u-nachos", lineId: "nachos", unitIndex: 0, amountCents: 1400 },
  { id: "u-beer-1", lineId: "beer", unitIndex: 0, amountCents: 667 },
  { id: "u-beer-2", lineId: "beer", unitIndex: 1, amountCents: 667 },
  { id: "u-beer-3", lineId: "beer", unitIndex: 2, amountCents: 666 },
];

interface Deferred {
  release: () => void;
}

/**
 * A fake API for one open session with the server's claim rules, totals from the real
 * computeSplit. With `hold`, each action is applied at once but its answer waits until the test
 * releases it.
 */
function fakeServer(start: { claims?: SnapshotClaim[]; status?: Snapshot["status"]; hold?: boolean } = {}) {
  const server = {
    status: start.status ?? "open",
    version: 5,
    participants: [person("host", "Rahul", 0), person("guest", "Alex", 1), person("sam", "Sam", 2)],
    claims: start.claims ?? [],
    actions: [] as Record<string, unknown>[],
    held: [] as Deferred[],
  };
  const snapshot = (): Snapshot => ({
    sessionId: SESSION_ID,
    status: server.status,
    version: server.version,
    participants: server.participants,
    receipt,
    units,
    claims: server.claims,
    split: computeSplit({ units, claims: server.claims, participants: server.participants, taxCents: 302, serviceCents: 0, tip: receipt.tip }),
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const authorization = new Headers(init.headers).get("authorization");
      const caller = authorization === `Bearer ${HOST}` ? "host" : authorization === `Bearer ${GUEST}` ? "guest" : null;
      if (url === `/api/join/${JOIN}`) return Response.json({ sessionId: SESSION_ID, status: server.status });
      if (caller === null) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (url === `/api/sessions/${SESSION_ID}/snapshot`) return Response.json(snapshot());
      if (url === `/api/sessions/${SESSION_ID}/actions` && init.method === "POST") {
        const body = JSON.parse(init.body as string) as { type: string; unitId: string; participantId?: string };
        server.actions.push(body);
        if (server.status !== "open") return Response.json({ error: "wrong_status" }, { status: 409 });
        const participantId = body.participantId ?? caller;
        server.claims = server.claims.filter((c) => !(c.unitId === body.unitId && c.participantId === participantId));
        if (body.type === "claim") server.claims = [...server.claims, { unitId: body.unitId, participantId }];
        server.version++;
        const answer = { version: server.version, snapshot: snapshot() };
        if (start.hold) await new Promise<void>((release) => server.held.push({ release }));
        return Response.json(answer);
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    }),
  );
  return server;
}

function signInAs(role: "host" | "guest") {
  localStorage.setItem(
    `dibs:session:${JOIN}`,
    JSON.stringify(
      role === "host"
        ? { hostToken: HOST, sessionId: SESSION_ID }
        : { participantToken: GUEST, participantId: "guest", sessionId: SESSION_ID },
    ),
  );
}

const itemList = async () => within(await screen.findByRole("list", { name: "Tap what you had" }));
const unit = async (name: RegExp) => (await itemList()).getByRole("button", { name });
const pressed = (button: HTMLElement) => button.getAttribute("aria-pressed");
const yourTotal = () => screen.getByTestId("your-total").textContent;
const unclaimed = () => screen.getByTestId("unclaimed").textContent;

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", `/s/${JOIN}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("claiming on an open bill", () => {
  it("shows one row per unit, grouped by line, with the whole bill unclaimed", async () => {
    fakeServer();
    signInAs("guest");
    render(<App />);

    const rows = (await itemList()).getAllByRole("button");
    expect(rows.map((r) => r.querySelector(".unit-name")?.textContent)).toEqual([
      "Nachos",
      "Beer 1 of 3",
      "Beer 2 of 3",
      "Beer 3 of 3",
    ]);
    expect(rows.map((r) => r.querySelector(".unit-price")?.textContent)).toEqual(["$14.00", "$6.67", "$6.67", "$6.66"]);
    expect(rows.map(pressed)).toEqual(["false", "false", "false", "false"]);
    expect(yourTotal()).toBe("$0.00");
    expect(unclaimed()).toBe("$43.14");
  });

  it("claims a tapped unit for yourself and shows the server's totals", async () => {
    const server = fakeServer();
    signInAs("guest");
    render(<App />);

    fireEvent.click(await unit(/^Nachos/));

    await waitFor(() => {
      expect(yourTotal()).toBe("$17.76");
    });
    expect(unclaimed()).toBe("$25.38");
    expect(pressed(await unit(/^Nachos/))).toBe("true");
    expect(server.actions).toEqual([{ actionId: expect.stringMatching(UUID) as string, type: "claim", unitId: "u-nachos" }]);
  });

  it("unclaims a unit you've claimed: explicit actions, not a toggle", async () => {
    const server = fakeServer({ claims: [{ unitId: "u-beer-2", participantId: "guest" }] });
    signInAs("guest");
    render(<App />);
    expect(pressed(await unit(/^Beer 2 of 3/))).toBe("true");

    fireEvent.click(await unit(/^Beer 2 of 3/));

    await waitFor(() => {
      expect(yourTotal()).toBe("$0.00");
    });
    expect(server.actions.map((a) => a.type)).toEqual(["unclaim"]);
    expect(pressed(await unit(/^Beer 2 of 3/))).toBe("false");
  });

  it("shows the tap at once, before the server answers", async () => {
    const server = fakeServer({ hold: true });
    signInAs("guest");
    render(<App />);

    fireEvent.click(await unit(/^Nachos/));

    expect(pressed(await unit(/^Nachos/))).toBe("true");
    expect(yourTotal()).toBe("$17.76");
    await waitFor(() => {
      expect(server.held).toHaveLength(1);
    });
    server.held[0]?.release();
    await waitFor(() => {
      expect(screen.getByRole("list", { name: "Tap what you had" }).querySelector("[aria-pressed=true]")).toBeTruthy();
    });
    expect(yourTotal()).toBe("$17.76");
  });

  it("keeps the newest snapshot when answers to two taps arrive out of order", async () => {
    const server = fakeServer({ hold: true });
    signInAs("guest");
    render(<App />);

    fireEvent.click(await unit(/^Nachos/));
    fireEvent.click(await unit(/^Beer 1 of 3/));
    await waitFor(() => {
      expect(server.held).toHaveLength(2);
    });
    // Version 6 has only Nachos; version 7 has both. Version 7's answer arrives first.
    const [first, second] = server.held;
    second?.release();
    await waitFor(() => {
      expect(yourTotal()).toBe("$26.23");
    });
    first?.release();
    // Let the stale answer land, then check it changed nothing.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(yourTotal()).toBe("$26.23");
    expect(pressed(await unit(/^Nachos/))).toBe("true");
    expect(pressed(await unit(/^Beer 1 of 3/))).toBe("true");
  });

  it("shows who else claimed a unit by initials, and that it's split between them", async () => {
    fakeServer({
      claims: [
        { unitId: "u-nachos", participantId: "sam" },
        { unitId: "u-nachos", participantId: "host" },
      ],
    });
    signInAs("guest");
    render(<App />);

    const nachos = await unit(/^Nachos/);
    expect([...nachos.querySelectorAll(".avatar")].map((a) => a.textContent)).toEqual(["R", "S"]);
    expect(within(nachos).getByText("Claimed by Rahul, Sam")).toBeTruthy();
    expect(within(nachos).getByText("Split 2 ways")).toBeTruthy();
    expect(pressed(nachos)).toBe("false");
  });

  it("puts the tap back and says why when the bill was locked meanwhile", async () => {
    const server = fakeServer();
    signInAs("guest");
    render(<App />);
    await itemList();
    server.status = "locked";

    fireEvent.click(await unit(/^Nachos/));

    expect((await screen.findByRole("alert")).textContent).toBe("The bill is locked now, so claims can't change.");
    expect(pressed(await unit(/^Nachos/))).toBe("false");
    expect(yourTotal()).toBe("$0.00");
  });

  it("lets the host claim for their own row, below the invite", async () => {
    const server = fakeServer();
    signInAs("host");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Invite the table" })).toBeTruthy();

    fireEvent.click(await unit(/^Beer 3 of 3/));

    await waitFor(() => {
      expect(server.claims).toEqual([{ unitId: "u-beer-3", participantId: "host" }]);
    });
    expect(server.actions[0]).not.toHaveProperty("participantId");
    await waitFor(() => {
      expect(pressed(screen.getByRole("button", { name: /^Beer 3 of 3/ }))).toBe("true");
    });
  });
});
