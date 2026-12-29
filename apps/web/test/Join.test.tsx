import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { Snapshot, SnapshotParticipant } from "../src/api";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const JOIN = "joinTokenAAAAAAAAAAAAA";
const HOST = "hostTokenBBBBBBBBBBBBB";
const GUEST = "guestTokenCCCCCCCCCCCC";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const person = (id: string, displayName: string, joinSeq: number, nameSuffix: number | null = null) =>
  ({ id, displayName, nameSuffix, isHost: joinSeq === 0, phoneless: false, joinSeq, paid: false }) satisfies SnapshotParticipant;

interface Call {
  url: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

/**
 * A fake API for one session, with the server's join and rename rules where the UI depends on
 * them. `joinError` makes the next join fail with that body.
 */
function fakeServer(start: { status?: Snapshot["status"]; others?: SnapshotParticipant[]; joinError?: object } = {}) {
  const calls: Call[] = [];
  const server = {
    calls,
    status: start.status ?? "open",
    joinError: start.joinError,
    participants: [person("host", "Rahul", 0), ...(start.others ?? [])],
    version: 7,
  };
  const snapshot = (): Snapshot => ({
    sessionId: SESSION_ID,
    status: server.status,
    version: server.version,
    participants: server.participants,
    receipt: {
      lines: [],
      taxCents: null,
      serviceCents: null,
      printedSubtotalCents: null,
      printedTotalCents: null,
      tip: { mode: "percent", bps: 0 },
    },
    units: [],
    claims: [],
    split: null,
  });
  const suffixFor = (name: string, self: string | null) => {
    const same = server.participants.filter((p) => p.id !== self && p.displayName.toLowerCase() === name.toLowerCase());
    return same.length === 0 ? null : Math.max(...same.map((p) => p.nameSuffix ?? 1)) + 1;
  };

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      const authorization = new Headers(init.headers).get("authorization");
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method: init.method ?? "GET", authorization, body });
      const caller = authorization === `Bearer ${HOST}` ? "host" : authorization === `Bearer ${GUEST}` ? "guest" : null;
      const known = caller === "host" || server.participants.some((p) => p.id === caller);

      if (url === `/api/join/${JOIN}`) return Promise.resolve(Response.json({ sessionId: SESSION_ID, status: server.status }));
      if (url === `/api/sessions/${SESSION_ID}/participants` && init.method === "POST") {
        if (server.joinError) return Promise.resolve(Response.json(server.joinError, { status: 409 }));
        const { displayName } = body as { displayName: string };
        const name = displayName.trim();
        server.participants = [...server.participants, person("guest", name, server.participants.length, suffixFor(name, null))];
        server.version++;
        return Promise.resolve(Response.json({ participantId: "guest", participantToken: GUEST }, { status: 201 }));
      }
      if (!known) return Promise.resolve(Response.json({ error: "unauthorized" }, { status: 401 }));
      if (url === `/api/sessions/${SESSION_ID}/snapshot`) return Promise.resolve(Response.json(snapshot()));
      if (url === `/api/sessions/${SESSION_ID}/actions` && init.method === "POST") {
        const { type, name } = body as { type: string; name: string };
        if (type !== "rename") return Promise.resolve(Response.json({ error: "invalid_request" }, { status: 400 }));
        if (server.status !== "open") return Promise.resolve(Response.json({ error: "wrong_status" }, { status: 409 }));
        server.participants = server.participants.map((p) =>
          p.id === caller ? { ...p, displayName: name.trim(), nameSuffix: suffixFor(name.trim(), p.id) } : p,
        );
        server.version++;
        return Promise.resolve(Response.json({ version: server.version, snapshot: snapshot() }));
      }
      return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
    }),
  );
  return server;
}

const stored = () => JSON.parse(localStorage.getItem(`dibs:session:${JOIN}`) ?? "null") as unknown;

const nameField = () => screen.findByRole("textbox", { name: "Your name" });

async function joinAs(name: string) {
  fireEvent.change(await nameField(), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Join" }));
}

const participantList = async () =>
  within(await screen.findByRole("list", { name: "Who's here" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", `/s/${JOIN}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("joining an open bill", () => {
  it("asks for a name, joins, saves the participant token, and shows who's here", async () => {
    const server = fakeServer({ others: [person("p2", "Sam", 1)] });
    render(<App />);

    await joinAs("  Alex ");

    expect(await participantList()).toEqual(["Rahul Host", "Sam", "Alex (you)"]);
    const join = server.calls.find((c) => c.url.endsWith("/participants"));
    expect(join).toEqual({
      url: `/api/sessions/${SESSION_ID}/participants`,
      method: "POST",
      authorization: null,
      body: { joinToken: JOIN, displayName: "Alex" },
    });
    expect(stored()).toEqual({ participantToken: GUEST, participantId: "guest", sessionId: SESSION_ID });
    for (const call of server.calls) expect(call.url).not.toContain(GUEST);
  });

  it("keeps Join disabled until the name is 1–30 characters", async () => {
    fakeServer();
    render(<App />);
    const join = () => screen.getByRole<HTMLButtonElement>("button", { name: "Join" });

    expect((await nameField(), join()).disabled).toBe(true);
    fireEvent.change(await nameField(), { target: { value: "x".repeat(31) } });
    expect(join().disabled).toBe(true);
    fireEvent.change(await nameField(), { target: { value: "x".repeat(30) } });
    expect(join().disabled).toBe(false);
  });

  it("shows a duplicate name with its suffix (D23)", async () => {
    fakeServer({ others: [person("p2", "Alex", 1)] });
    render(<App />);
    await joinAs("Alex");
    expect(await participantList()).toEqual(["Rahul Host", "Alex", "Alex (2) (you)"]);
  });

  it("skips the name prompt when this browser already joined", async () => {
    const server = fakeServer({ others: [person("guest", "Alex", 1)] });
    localStorage.setItem(
      `dibs:session:${JOIN}`,
      JSON.stringify({ participantToken: GUEST, participantId: "guest", sessionId: SESSION_ID }),
    );
    render(<App />);

    expect(await participantList()).toEqual(["Rahul Host", "Alex (you)"]);
    expect(screen.queryByRole("textbox", { name: "Your name" })).toBeNull();
    expect(server.calls.map((c) => [c.url, c.authorization])).toEqual([
      [`/api/sessions/${SESSION_ID}/snapshot`, `Bearer ${GUEST}`],
    ]);
  });

  it("asks for a name again when the saved participant token is no longer accepted", async () => {
    fakeServer();
    localStorage.setItem(
      `dibs:session:${JOIN}`,
      JSON.stringify({ participantToken: GUEST, participantId: "gone", sessionId: SESSION_ID }),
    );
    render(<App />);

    expect(await nameField()).toBeTruthy();
    expect(stored()).toBeNull();
  });

  it("says the bill is full when the server refuses with limit_exceeded", async () => {
    fakeServer({ joinError: { error: "limit_exceeded" } });
    render(<App />);
    await joinAs("Alex");
    expect((await screen.findByRole("alert")).textContent).toMatch(/This bill is full/);
    expect(stored()).toBeNull();
  });

  it("shows the locked message when the bill locks before the guest taps Join", async () => {
    fakeServer({ joinError: { error: "wrong_status", status: "locked" } });
    render(<App />);
    await joinAs("Alex");
    expect(await screen.findByText(/This bill is locked, so nobody can join/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Your name" })).toBeNull();
  });

  it("says so when the join request fails on the network", async () => {
    fakeServer();
    render(<App />);
    const field = await nameField();
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.change(field, { target: { value: "Alex" } });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't join/);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Join" }).disabled).toBe(false);
  });
});

describe("a bill that isn't open", () => {
  it("tells a guest the host is still setting up, and checks again on request", async () => {
    const server = fakeServer({ status: "draft" });
    render(<App />);

    expect(await screen.findByText(/The host is still setting up/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Your name" })).toBeNull();

    server.status = "open";
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await nameField()).toBeTruthy();
  });

  it("tells a guest a locked bill can't be joined", async () => {
    fakeServer({ status: "locked" });
    render(<App />);
    expect(await screen.findByText(/This bill is locked, so nobody can join/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Your name" })).toBeNull();
  });
});

describe("renaming", () => {
  async function joinedAsAlex(others: SnapshotParticipant[] = []) {
    const server = fakeServer({ others });
    render(<App />);
    await joinAs("Alex");
    await participantList();
    return server;
  }

  function renameTo(name: string) {
    fireEvent.click(screen.getByRole("button", { name: "Change your name" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New name" }), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  }

  it("renames the guest through a rename action with their token", async () => {
    const server = await joinedAsAlex([person("p2", "Sam", 1)]);

    renameTo("sam");

    await waitFor(async () => {
      expect(await participantList()).toEqual(["Rahul Host", "Sam", "sam (2) (you)"]);
    });
    const action = server.calls.find((c) => c.url.endsWith("/actions"));
    expect(action?.authorization).toBe(`Bearer ${GUEST}`);
    expect(action?.body).toEqual({ actionId: expect.stringMatching(UUID) as string, type: "rename", name: "sam" });
  });

  it("cancels without sending anything", async () => {
    const server = await joinedAsAlex();
    fireEvent.click(screen.getByRole("button", { name: "Change your name" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await participantList()).toEqual(["Rahul Host", "Alex (you)"]);
    expect(server.calls.some((c) => c.url.endsWith("/actions"))).toBe(false);
  });

  it("explains a refusal once the bill is locked", async () => {
    const server = await joinedAsAlex();
    server.status = "locked";
    renameTo("Sam");
    expect((await screen.findByRole("alert")).textContent).toMatch(/locked/);
  });

  it("lets the host rename themselves from the invite screen", async () => {
    fakeServer({ others: [person("p2", "Sam", 1)] });
    localStorage.setItem(`dibs:session:${JOIN}`, JSON.stringify({ hostToken: HOST, sessionId: SESSION_ID }));
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Invite the table" })).toBeTruthy();
    expect(await participantList()).toEqual(["Rahul Host (you)", "Sam"]);
    renameTo("Rahul S");
    await waitFor(async () => {
      expect(await participantList()).toEqual(["Rahul S Host (you)", "Sam"]);
    });
  });
});
