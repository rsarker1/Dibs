import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft } from "@dibs/split-math";
import { App } from "../src/App";
import type { Receipt, Snapshot } from "../src/api";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const JOIN = "joinTokenAAAAAAAAAAAAA";
const HOST = "hostTokenBBBBBBBBBBBBB";

const emptyReceipt: Receipt = {
  lines: [],
  taxCents: null,
  serviceCents: null,
  printedSubtotalCents: null,
  printedTotalCents: null,
  tip: { mode: "percent", bps: 0 },
};

/** A fake API with a real draft store, so a reload shows what was saved. */
function fakeServer(options: { putStatus?: number; putError?: string } = {}) {
  const puts: Draft[] = [];
  let ids = 0;
  let snapshot: Snapshot = {
    sessionId: SESSION_ID,
    status: "draft",
    version: 0,
    participants: [
      { id: "p1", displayName: "Rahul", nameSuffix: null, isHost: true, phoneless: false, joinSeq: 0, paid: false },
    ],
    receipt: emptyReceipt,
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
        puts.push(draft);
        if (options.putStatus) {
          return Promise.resolve(Response.json({ error: options.putError }, { status: options.putStatus }));
        }
        snapshot = {
          ...snapshot,
          version: snapshot.version + 1,
          receipt: { ...draft, lines: draft.lines.map((l) => ({ ...l, id: `line-${String(++ids)}` })) },
        };
        return Promise.resolve(Response.json(snapshot));
      }
      return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
    }),
  );
  return { puts, lastPut: () => puts.at(-1) };
}

async function openDraft() {
  render(<App />);
  await screen.findByRole("heading", { name: "Items" });
}

const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

function check(name: RegExp) {
  return within(screen.getByRole("listitem", { name }));
}

async function addItem(n: number, name: string, total: string, quantity?: string) {
  fireEvent.click(screen.getByRole("button", { name: "Add item" }));
  await screen.findByLabelText(`Item ${String(n)} name`);
  type(`Item ${String(n)} name`, name);
  type(`Item ${String(n)} total`, total);
  if (quantity !== undefined) type(`Item ${String(n)} quantity`, quantity);
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(`dibs:session:${JOIN}`, JSON.stringify({ hostToken: HOST, sessionId: SESSION_ID }));
  history.replaceState(null, "", `/s/${JOIN}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("entering a receipt by hand", () => {
  it("saves a whole receipt, and a reload shows it again", async () => {
    const server = fakeServer();
    await openDraft();

    await addItem(1, "Nachos", "14");
    await addItem(2, "Beer", "20.00", "3");
    type("Printed subtotal", "34.00");
    type("Tax", "3.02");
    type("Service charge", "");
    type("Printed total", "37.02");
    fireEvent.click(screen.getByRole("button", { name: "18%" }));

    await waitFor(() => {
      expect(server.lastPut()).toEqual({
        lines: [
          { name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
          { name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: false },
        ],
        taxCents: 302,
        serviceCents: null,
        printedSubtotalCents: 3400,
        printedTotalCents: 3702,
        tip: { mode: "percent", bps: 1800 },
      });
    });
    expect(await screen.findByText("Saved")).toBeTruthy();

    cleanup();
    await openDraft();

    expect(input("Item 1 name").value).toBe("Nachos");
    expect(input("Item 1 total").value).toBe("14.00");
    expect(input("Item 2 quantity").value).toBe("3");
    expect(input("Printed total").value).toBe("37.02");
    expect(screen.getByRole("button", { name: "18%" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("stops saying Saved as soon as there's a newer edit", async () => {
    fakeServer();
    await openDraft();
    await addItem(1, "Nachos", "14");
    await screen.findByText("Saved");

    type("Item 1 total", "15");

    expect(screen.queryByText("Saved")).toBeNull();
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("doesn't save on load, only after a change", async () => {
    const server = fakeServer();
    await openDraft();
    await new Promise((r) => setTimeout(r, 700));
    expect(server.puts).toEqual([]);
  });

  it("shows the totals with formatCents", async () => {
    fakeServer();
    await openDraft();
    await addItem(1, "Steak", "1234.5");
    fireEvent.click(screen.getByRole("button", { name: "20%" }));
    type("Tax", "100");

    expect(screen.getByText("$1,234.50")).toBeTruthy(); // items
    expect(screen.getByText("$246.90")).toBeTruthy(); // 20% tip on the item subtotal
    expect(screen.getByText("$1,581.40")).toBeTruthy(); // grand total
  });

  it("takes a custom tip percentage or a fixed amount", async () => {
    const server = fakeServer();
    await openDraft();
    await addItem(1, "Pasta", "20");

    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    type("Tip percent", "17.5");
    await waitFor(() => {
      expect(server.lastPut()?.tip).toEqual({ mode: "percent", bps: 1750 });
    });

    fireEvent.click(screen.getByRole("button", { name: "Fixed amount" }));
    type("Tip amount", "5");
    await waitFor(() => {
      expect(server.lastPut()?.tip).toEqual({ mode: "fixed", cents: 500 });
    });
  });
});

describe("live checks", () => {
  it("shows the subtotal check flip as values change", async () => {
    fakeServer();
    await openDraft();
    await addItem(1, "Nachos", "14");
    expect(check(/Items add up to the printed subtotal/).getByText(/Enter the printed subtotal/)).toBeTruthy();

    type("Printed subtotal", "14.01");
    expect(check(/Items add up to the printed subtotal/).getByText("Fail")).toBeTruthy();
    expect(check(/Items add up to the printed subtotal/).getByText(/off by \$0\.01/)).toBeTruthy();

    type("Item 1 total", "14.01");
    expect(check(/Items add up to the printed subtotal/).getByText("Pass")).toBeTruthy();
  });

  it("shows the total check flip as values change", async () => {
    fakeServer();
    await openDraft();
    type("Printed subtotal", "20");
    type("Printed total", "21.80");
    expect(check(/Subtotal, tax and service add up to the printed total/).getByText("Fail")).toBeTruthy();

    type("Tax", "1.80");
    expect(check(/Subtotal, tax and service add up to the printed total/).getByText("Pass")).toBeTruthy();
  });

  it("highlights lines marked unclear and counts them", async () => {
    fakeServer();
    await openDraft();
    await addItem(1, "Nachos", "14");
    expect(check(/Unclear lines/).getByText("Pass")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Item 1 unclear" }));

    expect(check(/Unclear lines/).getByText(/1 line to check/)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Item 1" }).className).toContain("unclear");
  });
});

describe("invalid amounts", () => {
  it("are flagged inline and never saved or coerced", async () => {
    const server = fakeServer();
    await openDraft();
    await addItem(1, "Nachos", "14");
    await waitFor(() => {
      expect(server.puts).toHaveLength(1);
    });

    type("Item 1 total", "14.999");

    expect(input("Item 1 total").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Not a valid amount")).toBeTruthy();
    expect(screen.getByText(/Fix the highlighted fields to save/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 700));
    expect(server.puts).toHaveLength(1);
    expect(input("Item 1 total").value).toBe("14.999"); // left as typed
  });

  it("flags a quantity outside 1–50 and doesn't save it", async () => {
    const server = fakeServer();
    await openDraft();
    await addItem(1, "Beer", "6", "51");

    expect(input("Item 1 quantity").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("1–50")).toBeTruthy();
    expect(screen.getByText(/Over a limit/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 700));
    expect(server.puts).toEqual([]);
  });

  it("flags a line over $10,000", async () => {
    fakeServer();
    await openDraft();
    await addItem(1, "Wine", "10000.01");
    expect(screen.getByText("Max $10,000.00")).toBeTruthy();
  });
});

describe("arranging lines", () => {
  async function threeLines() {
    await addItem(1, "Burger", "15");
    await addItem(2, "+ Bacon", "2");
    await addItem(3, "Beer", "6");
  }
  const names = () => screen.getAllByLabelText(/^Item \d+ name$/).map((el) => (el as HTMLInputElement).value);

  it("moves, merges and deletes lines", async () => {
    const server = fakeServer();
    await openDraft();
    await threeLines();

    fireEvent.click(screen.getByRole("button", { name: "Move item 3 up" }));
    expect(names()).toEqual(["Burger", "Beer", "+ Bacon"]);
    fireEvent.click(screen.getByRole("button", { name: "Move item 2 down" }));
    expect(names()).toEqual(["Burger", "+ Bacon", "Beer"]);

    fireEvent.click(screen.getByRole("button", { name: "Merge item 1 with item 2" }));
    expect(names()).toEqual(["Burger + Bacon", "Beer"]);
    expect(input("Item 1 total").value).toBe("17.00");
    expect(input("Item 1 quantity").value).toBe("1");

    fireEvent.click(screen.getByRole("button", { name: "Delete item 2" }));
    expect(names()).toEqual(["Burger + Bacon"]);

    await waitFor(() => {
      expect(server.lastPut()?.lines).toEqual([
        { name: "Burger + Bacon", quantity: 1, lineTotalCents: 1700, unreadable: false },
      ]);
    });
  });

  it("offers no merge for the last line", async () => {
    fakeServer();
    await openDraft();
    await threeLines();
    expect(screen.queryByRole("button", { name: /Merge item 3/ })).toBeNull();
  });
});

describe("save failures", () => {
  it("says so when the bill is no longer a draft", async () => {
    fakeServer({ putStatus: 409, putError: "wrong_status" });
    await openDraft();
    await addItem(1, "Nachos", "14");
    expect((await screen.findByRole("alert")).textContent).toMatch(/no longer a draft/);
  });
});
