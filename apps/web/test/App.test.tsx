import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const JOIN = "joinTokenAAAAAAAAAAAAA";
const HOST = "hostTokenBBBBBBBBBBBBB";

const snapshot = {
  sessionId: SESSION_ID,
  status: "draft",
  version: 0,
  participants: [
    { id: "p1", displayName: "Rahul", nameSuffix: null, isHost: true, phoneless: false, joinSeq: 0, paid: false },
  ],
  receipt: {
    lines: [],
    taxCents: null,
    serviceCents: null,
    printedSubtotalCents: null,
    printedTotalCents: null,
    tip: { mode: "percent", bps: 0 },
  },
};

interface Call {
  url: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

/** A fake API. Records every request so tests can check where tokens travel. */
function fakeApi() {
  const calls: Call[] = [];
  const fetchMock = vi.fn((input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    calls.push({
      url: input,
      method: init.method ?? "GET",
      authorization: headers.get("authorization"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (input === "/api/sessions" && init.method === "POST") {
      return Promise.resolve(Response.json({ sessionId: SESSION_ID, joinToken: JOIN, hostToken: HOST }, { status: 201 }));
    }
    if (input === `/api/join/${JOIN}`) return Promise.resolve(Response.json({ sessionId: SESSION_ID, status: "draft" }));
    if (input === `/api/sessions/${SESSION_ID}/snapshot`) {
      return Promise.resolve(
        headers.get("authorization") === `Bearer ${HOST}`
          ? Response.json(snapshot)
          : Response.json({ error: "unauthorized" }, { status: 401 }),
      );
    }
    return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

function visit(url: string) {
  history.replaceState(null, "", url);
}

beforeEach(() => {
  localStorage.clear();
  visit("/");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("creating a bill", () => {
  it("creates the session, lands on the draft, and sends the host token only as a header", async () => {
    const calls = fakeApi();
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "New bill" }));
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "  Rahul " } });
    fireEvent.click(screen.getByRole("button", { name: "Start bill" }));

    expect(await screen.findByText(/Hosted by Rahul/)).toBeTruthy();
    expect(window.location.pathname).toBe(`/s/${JOIN}`);
    expect(calls[0]).toMatchObject({ url: "/api/sessions", method: "POST", body: { displayName: "Rahul" } });
    expect(calls.at(-1)).toMatchObject({
      url: `/api/sessions/${SESSION_ID}/snapshot`,
      authorization: `Bearer ${HOST}`,
    });
    for (const call of calls) expect(call.url).not.toContain(HOST);
  });

  it("keeps Start disabled until the name is 1–30 characters", () => {
    fakeApi();
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New bill" }));
    const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start bill" });
    const input = screen.getByLabelText("Your name");

    fireEvent.change(input, { target: { value: "   " } });
    expect(start.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "x".repeat(31) } });
    expect(start.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "🍕".repeat(30) } });
    expect(start.disabled).toBe(false);
  });

  it("shows an error if the server can't create the bill", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 502 })));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New bill" }));
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Rahul" } });
    fireEvent.click(screen.getByRole("button", { name: "Start bill" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't start the bill/);
    expect(window.location.pathname).toBe("/");
  });
});

describe("returning to a bill", () => {
  it("restores host mode on reload from localStorage", async () => {
    const calls = fakeApi();
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New bill" }));
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Rahul" } });
    fireEvent.click(screen.getByRole("button", { name: "Start bill" }));
    await screen.findByText(/Hosted by Rahul/);

    // Reload: a fresh render of the same URL, with only localStorage surviving.
    cleanup();
    calls.length = 0;
    render(<App />);

    expect(await screen.findByText(/Hosted by Rahul/)).toBeTruthy();
    expect(calls.map((c) => c.url)).toEqual([`/api/sessions/${SESSION_ID}/snapshot`]);
  });

  it("adopts a host link on a new browser, then strips the token from the address bar", async () => {
    const calls = fakeApi();
    visit(`/s/${JOIN}#host=${HOST}`);

    render(<App />);

    expect(await screen.findByText(/Hosted by Rahul/)).toBeTruthy();
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain(HOST);
    expect(calls.map((c) => c.url)).toEqual([`/api/join/${JOIN}`, `/api/sessions/${SESSION_ID}/snapshot`]);
    for (const call of calls) expect(call.url).not.toContain(HOST);

    // And a later reload works from storage alone.
    cleanup();
    render(<App />);
    expect(await screen.findByText(/Hosted by Rahul/)).toBeTruthy();
  });

  it("adopts a host link opened in a tab already showing that bill (hash-only navigation)", async () => {
    fakeApi();
    visit(`/s/${JOIN}`);
    render(<App />);
    await screen.findByText(/The host is still setting up/);

    window.location.hash = `host=${HOST}`;
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(await screen.findByText(/Hosted by Rahul/)).toBeTruthy();
    expect(window.location.hash).toBe("");
  });

  it("says so when the host token is rejected", async () => {
    fakeApi();
    visit(`/s/${JOIN}#host=${"x".repeat(22)}`);
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/host link isn't valid/);
  });

  it("says so when the bill doesn't exist", async () => {
    fakeApi();
    visit(`/s/unknownJoinToken#host=${HOST}`);
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/doesn't exist/);
  });

  it("does not show host mode without a host token", async () => {
    const calls = fakeApi();
    visit(`/s/${JOIN}`);
    render(<App />);
    expect(await screen.findByText(/The host is still setting up/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Items" })).toBeNull();
    expect(calls).toEqual([{ url: `/api/join/${JOIN}`, method: "GET", authorization: null, body: undefined }]);
  });
});
