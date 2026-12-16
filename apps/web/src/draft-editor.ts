// The review screen's state (spec §6.3): exactly what the host typed, as text. Parsing to cents
// happens in toDraft, strictly, so an invalid amount is reported and never coerced.
import { formatBps, formatCents, mergeLines, parseCents, parsePercentBps, type Draft, type DraftLine } from "@dibs/split-math";
import type { Receipt } from "./api";

export interface LineText {
  /** Stable React key. A saved line's id, or a client-made one for a new line. */
  key: string;
  name: string;
  quantity: string;
  total: string;
  unreadable: boolean;
}

export type AmountField = "tax" | "service" | "printedSubtotal" | "printedTotal";

export interface EditorState {
  lines: LineText[];
  tax: string;
  service: string;
  printedSubtotal: string;
  printedTotal: string;
  tipMode: "percent" | "fixed";
  /** Both kept, so switching modes back and forth doesn't lose what was typed. */
  tipPercent: string;
  tipFixed: string;
}

/** `"line:<key>:quantity"`, `"line:<key>:total"`, an AmountField, or `"tip"`. */
export type FieldId = string;

export type EditorAction =
  | { type: "addLine" }
  | { type: "editLine"; key: string; field: "name" | "quantity" | "total"; value: string }
  | { type: "toggleUnreadable"; key: string }
  | { type: "deleteLine"; key: string }
  | { type: "moveLine"; key: string; by: -1 | 1 }
  | { type: "mergeWithNext"; key: string }
  | { type: "setAmount"; field: AmountField; value: string }
  | { type: "setTipMode"; mode: "percent" | "fixed" }
  | { type: "setTipPercent"; value: string }
  | { type: "setTipFixed"; value: string };

/** Cents as an input value: `"1234.56"`, without the `$` and grouping that formatCents adds. */
export function centsText(cents: number | null): string {
  return cents === null ? "" : formatCents(cents).slice(1).replaceAll(",", "");
}

export function fromReceipt(receipt: Receipt): EditorState {
  return {
    lines: receipt.lines.map((line) => ({
      key: line.id,
      name: line.name,
      quantity: String(line.quantity),
      total: centsText(line.lineTotalCents),
      unreadable: line.unreadable,
    })),
    tax: centsText(receipt.taxCents),
    service: centsText(receipt.serviceCents),
    printedSubtotal: centsText(receipt.printedSubtotalCents),
    printedTotal: centsText(receipt.printedTotalCents),
    tipMode: receipt.tip.mode,
    tipPercent: receipt.tip.mode === "percent" ? formatBps(receipt.tip.bps) : "",
    tipFixed: receipt.tip.mode === "fixed" ? centsText(receipt.tip.cents) : "",
  };
}

/** Blank is null (not entered yet); anything else must parse exactly, or it's undefined (invalid). */
function parseAmount(text: string): number | null | undefined {
  if (text.trim() === "") return null;
  return parseCents(text) ?? undefined;
}

function parseLine(line: LineText): { line: DraftLine; invalid: FieldId[] } {
  const invalid: FieldId[] = [];
  // Range (1–50) is a limit, reported by checkDraft; here only "is it a whole number".
  const quantity = /^\d{1,9}$/.test(line.quantity.trim()) ? Number(line.quantity.trim()) : undefined;
  if (quantity === undefined) invalid.push(`line:${line.key}:quantity`);
  const total = parseAmount(line.total);
  if (total === undefined) invalid.push(`line:${line.key}:total`);
  return {
    line: { name: line.name.trim(), quantity: quantity ?? 1, lineTotalCents: total ?? null, unreadable: line.unreadable },
    invalid,
  };
}

/**
 * The draft as typed, with each invalid field read as blank, and the invalid fields listed.
 * Drives the live checks, which should keep working while one field is mid-edit.
 */
export function previewDraft(state: EditorState): { draft: Draft; invalid: FieldId[] } {
  const parsedLines = state.lines.map(parseLine);
  const invalid = parsedLines.flatMap((p) => p.invalid);

  const amounts = {} as Record<AmountField, number | null>;
  for (const field of ["tax", "service", "printedSubtotal", "printedTotal"] as const) {
    const value = parseAmount(state[field]);
    if (value === undefined) invalid.push(field);
    amounts[field] = value ?? null;
  }

  let tip: Draft["tip"] | undefined;
  if (state.tipMode === "percent") {
    const bps = state.tipPercent.trim() === "" ? 0 : parsePercentBps(state.tipPercent);
    if (bps !== null) tip = { mode: "percent", bps };
  } else {
    const cents = parseAmount(state.tipFixed);
    if (cents !== undefined) tip = { mode: "fixed", cents: cents ?? 0 };
  }
  if (tip === undefined) invalid.push("tip");

  return {
    draft: {
      lines: parsedLines.map((p) => p.line),
      taxCents: amounts.tax,
      serviceCents: amounts.service,
      printedSubtotalCents: amounts.printedSubtotal,
      printedTotalCents: amounts.printedTotal,
      tip: tip ?? { mode: "percent", bps: 0 },
    },
    invalid,
  };
}

/** The draft to save, or null with the invalid fields listed. */
export function toDraft(state: EditorState): { draft: Draft | null; invalid: FieldId[] } {
  const { draft, invalid } = previewDraft(state);
  return { draft: invalid.length === 0 ? draft : null, invalid };
}

let nextKey = 0;
const newKey = () => `new-${String(++nextKey)}`;

const mapLine = (state: EditorState, key: string, change: (line: LineText) => LineText): EditorState => ({
  ...state,
  lines: state.lines.map((line) => (line.key === key ? change(line) : line)),
});

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "addLine":
      return {
        ...state,
        lines: [...state.lines, { key: newKey(), name: "", quantity: "1", total: "", unreadable: false }],
      };
    case "editLine":
      return mapLine(state, action.key, (line) => ({ ...line, [action.field]: action.value }));
    case "toggleUnreadable":
      return mapLine(state, action.key, (line) => ({ ...line, unreadable: !line.unreadable }));
    case "deleteLine":
      return { ...state, lines: state.lines.filter((line) => line.key !== action.key) };
    case "moveLine": {
      const from = state.lines.findIndex((line) => line.key === action.key);
      const to = from + action.by;
      const moving = state.lines[from];
      if (moving === undefined || to < 0 || to >= state.lines.length) return state;
      const lines = state.lines.filter((_, i) => i !== from);
      lines.splice(to, 0, moving);
      return { ...state, lines };
    }
    case "mergeWithNext": {
      const index = state.lines.findIndex((line) => line.key === action.key);
      const first = state.lines[index];
      const second = state.lines[index + 1];
      if (first === undefined || second === undefined) return state;
      const a = parseLine(first);
      const b = parseLine(second);
      if (a.invalid.length > 0 || b.invalid.length > 0) return state;
      const merged = mergeLines(a.line, b.line);
      const lines = [...state.lines];
      lines.splice(index, 2, {
        key: first.key,
        name: merged.name,
        quantity: String(merged.quantity),
        total: centsText(merged.lineTotalCents),
        unreadable: merged.unreadable,
      });
      return { ...state, lines };
    }
    case "setAmount":
      return { ...state, [action.field]: action.value };
    case "setTipMode":
      return { ...state, tipMode: action.mode };
    case "setTipPercent":
      return { ...state, tipMode: "percent", tipPercent: action.value };
    case "setTipFixed":
      return { ...state, tipMode: "fixed", tipFixed: action.value };
  }
}
