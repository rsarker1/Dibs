import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encode } from "uqr";
import type { Draft } from "@dibs/split-math";
import { App } from "../src/App";
import type { Snapshot } from "../src/api";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const JOIN = "joinTokenAAAAAAAAAAAAA";
const HOST = "hostTokenBBBBBBBBBBBBB";
const JOIN_URL = `${window.location.origin}/s/${JOIN}`;

const valid: Draft = {
  lines: [
    { name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
    { name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: false },
  ],
  taxCents: 302,
  serviceCents: null,
  printedSubtotalCents: 3400,
  printedTotalCents: 3702,
  tip: { mode: "percent", bps: 1800 },
};

const withIds = (draft: Draft) => ({ ...draft, lines: draft.lines.map((l, i) => ({ ...l, id: `line-${String(i)}` })) });

/** A fake API holding one session: saves drafts, and confirms like the real server. */
function fakeServer(start: { status?: Snapshot["status"]; draft?: Draft; confirmError?: object } = {}) {
  const confirms: unknown[] = [];
  let snapshot: Snapshot = {
    sessionId: SESSION_ID,
    status: start.status ?? "draft",
    version: 5,
    participants: [
      { id: "p1", displayName: "Rahul", nameSuffix: null, isHost: true, phoneless: false, joinSeq: 0, paid: false },
    ],
    receipt: withIds(start.draft ?? valid),
    units: [],
    claims: [],
    split: null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      if (new Headers(init.headers).get("authorization") !== `Bearer ${HOST}`) {
        return Promise.resolve(Response.json({ error: "unauthorized" }, { status: 401 }));
      }
      if (url === `/api/sessions/${SESSION_ID}/snapshot`) return Promise.resolve(Response.json(snapshot));
      if (url === `/api/sessions/${SESSION_ID}/draft` && init.method === "PUT") {
        const draft = JSON.parse(init.body as string) as Draft;
        snapshot = { ...snapshot, version: snapshot.version + 1, receipt: withIds(draft) };
        return Promise.resolve(Response.json(snapshot));
      }
      if (url === `/api/sessions/${SESSION_ID}/confirm` && init.method === "POST") {
        const body = JSON.parse(init.body as string) as { version: number };
        confirms.push(body);
        if (start.confirmError) return Promise.resolve(Response.json(start.confirmError, { status: 409 }));
        if (body.version !== snapshot.version) {
          return Promise.resolve(Response.json({ error: "stale_draft", version: snapshot.version }, { status: 409 }));
        }
        snapshot = { ...snapshot, status: "open", version: snapshot.version + 1 };
        return Promise.resolve(Response.json(snapshot));
      }
      return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
    }),
  );
  return { confirms };
}

const confirmButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Confirm and open the bill" });

async function openDraft() {
  render(<App />);
  await screen.findByRole("heading", { name: "Items" });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(`dibs:session:${JOIN}`, JSON.stringify({ hostToken: HOST, sessionId: SESSION_ID }));
  history.replaceState(null, "", `/s/${JOIN}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

function stubClipboard(clipboard: { writeText: () => Promise<void> } | undefined) {
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
}

describe("the Confirm button", () => {
  it("is enabled for a draft that meets every rule", async () => {
    fakeServer();
    await openDraft();
    expect(confirmButton().disabled).toBe(false);
  });

  it("is disabled, saying why, while a rule fails", async () => {
    fakeServer({ draft: { ...valid, lines: [], printedSubtotalCents: null, printedTotalCents: null } });
    await openDraft();

    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByText("Add at least one item.")).toBeTruthy();
    expect(screen.getByText("The items must add up to the printed subtotal.")).toBeTruthy();
    expect(screen.getByText("Subtotal, tax and service must add up to the printed total.")).toBeTruthy();
  });

  it("names a line with no total", async () => {
    fakeServer();
    await openDraft();
    fireEvent.change(screen.getByLabelText("Item 2 total"), { target: { value: "" } });
    expect(screen.getByText("Item 2 needs a total.")).toBeTruthy();
    expect(confirmButton().disabled).toBe(true);
  });

  it("waits for the latest edit to save, then confirms that version", async () => {
    const server = fakeServer();
    await openDraft();

    fireEvent.change(screen.getByLabelText("Item 1 name"), { target: { value: "Loaded nachos" } });
    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByText("Saving your changes…")).toBeTruthy();

    await waitFor(() => {
      expect(confirmButton().disabled).toBe(false);
    });
    fireEvent.click(confirmButton());

    await screen.findByRole("heading", { name: "Save your host link" });
    expect(server.confirms).toEqual([{ version: 6 }]);
  });

  it("shows the server's reason when it refuses", async () => {
    fakeServer({ confirmError: { error: "confirm_blocked", blockers: [{ rule: "totalCheck" }] } });
    await openDraft();

    fireEvent.click(confirmButton());

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Subtotal, tax and service must add up to the printed total.",
    );
    expect(screen.getByRole("heading", { name: "Items" })).toBeTruthy();
  });

  it("asks for a reload when the bill is already open", async () => {
    fakeServer({ confirmError: { error: "wrong_status" } });
    await openDraft();
    fireEvent.click(confirmButton());
    expect((await screen.findByRole("alert")).textContent).toContain("Reload");
  });
});

describe("after confirming", () => {
  async function confirmed() {
    fakeServer();
    await openDraft();
    fireEvent.click(confirmButton());
    await screen.findByRole("heading", { name: "Save your host link" });
  }

  it("shows the host link first, with a copy button (D24)", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard({ writeText });
    await confirmed();

    const hostLink = `${JOIN_URL}#host=${HOST}`;
    expect(screen.getByLabelText<HTMLInputElement>("Host link").value).toBe(hostLink);

    fireEvent.click(screen.getByRole("button", { name: "Copy host link" }));

    expect(writeText).toHaveBeenCalledWith(hostLink);
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("selects the link for copying by hand when the clipboard isn't available", async () => {
    stubClipboard(undefined);
    await confirmed();

    fireEvent.click(screen.getByRole("button", { name: "Copy host link" }));

    const field = screen.getByLabelText<HTMLInputElement>("Host link");
    expect(document.activeElement).toBe(field);
    expect(await screen.findByText("Select the link and copy it")).toBeTruthy();
  });

  it("then shows the join QR code and link, without the host token", async () => {
    await confirmed();
    fireEvent.click(screen.getByRole("button", { name: "I've saved it" }));

    expect(screen.getByRole("heading", { name: "Invite the table" })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Join link").value).toBe(JOIN_URL);
    expect(document.body.innerHTML).not.toContain(HOST);
  });

  it("draws a QR code that encodes the join link", async () => {
    await confirmed();
    fireEvent.click(screen.getByRole("button", { name: "I've saved it" }));

    const qr = screen.getByRole("img", { name: `QR code for ${JOIN_URL}` });
    const expected = encode(JOIN_URL, { ecc: "M" });
    const dark = expected.data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${String(x)} ${String(y)}h1v1h-1z`] : [])));
    expect(qr.querySelector("path")?.getAttribute("d")).toBe(dark.join(""));
  });
});

describe("an open bill, reloaded", () => {
  it("goes straight to the invite: the host link screen is only shown right after confirming", async () => {
    fakeServer({ status: "open" });
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Invite the table" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Save your host link" })).toBeNull();
  });
});
