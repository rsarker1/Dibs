import { describe, expect, it } from "vitest";
import { editorReducer, fromReceipt, toDraft, type EditorState } from "../src/draft-editor";

const empty = fromReceipt({
  lines: [],
  taxCents: null,
  serviceCents: null,
  printedSubtotalCents: null,
  printedTotalCents: null,
  tip: { mode: "percent", bps: 0 },
});

function withLines(...lines: { name: string; quantity?: string; total: string; unreadable?: boolean }[]): EditorState {
  return lines.reduce((state, line) => {
    const added = editorReducer(state, { type: "addLine" });
    const key = added.lines.at(-1)?.key ?? "";
    let next = editorReducer(added, { type: "editLine", key, field: "name", value: line.name });
    next = editorReducer(next, { type: "editLine", key, field: "total", value: line.total });
    if (line.quantity !== undefined) next = editorReducer(next, { type: "editLine", key, field: "quantity", value: line.quantity });
    if (line.unreadable) next = editorReducer(next, { type: "toggleUnreadable", key });
    return next;
  }, empty);
}

const withoutKeys = (state: EditorState) => state.lines.map((line) => ({ ...line, key: undefined }));
const keys = (state: EditorState) => state.lines.map((l) => l.key);
const names = (state: EditorState) => state.lines.map((l) => l.name);

describe("fromReceipt", () => {
  it("shows saved amounts as plain decimals and blanks as empty fields", () => {
    const state = fromReceipt({
      lines: [{ id: "a", name: "Nachos", quantity: 2, lineTotalCents: 123456, unreadable: true }],
      taxCents: 5,
      serviceCents: null,
      printedSubtotalCents: 0,
      printedTotalCents: null,
      tip: { mode: "percent", bps: 1850 },
    });

    expect(state.lines).toEqual([
      { key: "a", name: "Nachos", quantity: "2", total: "1234.56", unreadable: true },
    ]);
    expect(state).toMatchObject({ tax: "0.05", service: "", printedSubtotal: "0.00", printedTotal: "" });
    expect(state).toMatchObject({ tipMode: "percent", tipPercent: "18.5", tipFixed: "" });
  });

  it("restores a fixed tip", () => {
    const state = fromReceipt({ ...emptyReceipt(), tip: { mode: "fixed", cents: 750 } });
    expect(state).toMatchObject({ tipMode: "fixed", tipFixed: "7.50", tipPercent: "" });
  });
});

function emptyReceipt() {
  return {
    lines: [],
    taxCents: null,
    serviceCents: null,
    printedSubtotalCents: null,
    printedTotalCents: null,
    tip: { mode: "percent", bps: 0 } as const,
  };
}

describe("toDraft", () => {
  it("parses every field strictly into cents", () => {
    let state = withLines({ name: " Nachos ", total: "$12.50" }, { name: "Beer", quantity: "3", total: "20" });
    state = editorReducer(state, { type: "setAmount", field: "tax", value: "1.80" });
    state = editorReducer(state, { type: "setAmount", field: "printedSubtotal", value: "32.50" });
    state = editorReducer(state, { type: "setTipPercent", value: "18" });

    expect(toDraft(state)).toEqual({
      invalid: [],
      draft: {
        lines: [
          { name: "Nachos", quantity: 1, lineTotalCents: 1250, unreadable: false },
          { name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: false },
        ],
        taxCents: 180,
        serviceCents: null,
        printedSubtotalCents: 3250,
        printedTotalCents: null,
        tip: { mode: "percent", bps: 1800 },
      },
    });
  });

  it("reports invalid amounts by field instead of coercing them, and gives no draft", () => {
    let state = withLines({ name: "A", total: "12.345" }, { name: "B", total: "abc", quantity: "1.5" });
    state = editorReducer(state, { type: "setAmount", field: "tax", value: "-1" });
    const [a, b] = keys(state);

    expect(toDraft(state)).toEqual({
      draft: null,
      invalid: [`line:${a ?? ""}:total`, `line:${b ?? ""}:quantity`, `line:${b ?? ""}:total`, "tax"],
    });
  });

  it("rejects an invalid tip percentage or fixed amount", () => {
    expect(toDraft(editorReducer(empty, { type: "setTipPercent", value: "18.555" })).invalid).toEqual(["tip"]);
    const fixed = editorReducer(empty, { type: "setTipMode", mode: "fixed" });
    expect(toDraft(editorReducer(fixed, { type: "setTipFixed", value: "5.5.5" })).invalid).toEqual(["tip"]);
  });

  it("treats a blank tip as no tip", () => {
    expect(toDraft(editorReducer(empty, { type: "setTipPercent", value: "" })).draft?.tip).toEqual({
      mode: "percent",
      bps: 0,
    });
    const fixed = editorReducer(empty, { type: "setTipMode", mode: "fixed" });
    expect(toDraft(fixed).draft?.tip).toEqual({ mode: "fixed", cents: 0 });
  });

  it("treats a blank quantity as invalid rather than guessing 1", () => {
    const state = withLines({ name: "A", total: "1", quantity: "" });
    expect(toDraft(state).invalid).toEqual([`line:${keys(state)[0] ?? ""}:quantity`]);
  });
});

describe("line operations", () => {
  it("adds a blank line with quantity 1", () => {
    const state = editorReducer(empty, { type: "addLine" });
    expect(state.lines).toEqual([{ key: expect.any(String) as string, name: "", quantity: "1", total: "", unreadable: false }]);
  });

  it("deletes a line", () => {
    const state = withLines({ name: "A", total: "1" }, { name: "B", total: "2" });
    expect(names(editorReducer(state, { type: "deleteLine", key: keys(state)[0] ?? "" }))).toEqual(["B"]);
  });

  it("moves a line up and down, and ignores moves past either end", () => {
    const state = withLines({ name: "A", total: "1" }, { name: "B", total: "2" }, { name: "C", total: "3" });
    const [a, , c] = keys(state);
    expect(names(editorReducer(state, { type: "moveLine", key: c ?? "", by: -1 }))).toEqual(["A", "C", "B"]);
    expect(names(editorReducer(state, { type: "moveLine", key: a ?? "", by: 1 }))).toEqual(["B", "A", "C"]);
    expect(editorReducer(state, { type: "moveLine", key: a ?? "", by: -1 })).toBe(state);
    expect(editorReducer(state, { type: "moveLine", key: c ?? "", by: 1 })).toBe(state);
  });

  it("merges a line with the one below it using split-math's rule", () => {
    const state = withLines(
      { name: "Burger", total: "15" },
      { name: "+ Bacon", total: "2", unreadable: true },
      { name: "Beer", total: "6" },
    );
    const merged = editorReducer(state, { type: "mergeWithNext", key: keys(state)[0] ?? "" });

    expect(withoutKeys(merged)).toEqual([
      { key: undefined, name: "Burger + Bacon", quantity: "1", total: "17.00", unreadable: true },
      { key: undefined, name: "Beer", quantity: "1", total: "6", unreadable: false },
    ]);
    expect(merged.lines[0]?.key).toBe(keys(state)[0]);
  });

  it("adds quantities when merging the same item", () => {
    const state = withLines({ name: "Beer", total: "6" }, { name: "beer", total: "6" });
    const merged = editorReducer(state, { type: "mergeWithNext", key: keys(state)[0] ?? "" });
    expect(withoutKeys(merged)).toEqual([{ key: undefined, name: "Beer", quantity: "2", total: "12.00", unreadable: false }]);
  });

  it("refuses to merge when either line has an invalid amount, or there's no line below", () => {
    const state = withLines({ name: "A", total: "1" }, { name: "B", total: "x" });
    const [a, b] = keys(state);
    expect(editorReducer(state, { type: "mergeWithNext", key: a ?? "" })).toBe(state);
    expect(editorReducer(state, { type: "mergeWithNext", key: b ?? "" })).toBe(state);
  });
});
