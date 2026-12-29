// The host's draft receipt (spec §6.3): its live checks and limits. Shared so the review screen
// and the API apply the same rules, and confirm (#6) can reuse them.
import { tipCents, type Tip } from "./tip-cents.js";

/** Spec §4.3, plus two bounds the spec leaves open: line-name length and a 100% tip cap. */
export const LIMITS = {
  lines: 100,
  units: 200,
  participants: 30, // host and phone-less people included
  quantityMin: 1,
  quantityMax: 50,
  lineTotalCents: 1_000_000, // $10,000.00
  grandTotalCents: 10_000_000, // $100,000.00
  lineNameChars: 100,
  tipBps: 10_000, // 100%, the range split-math's property tests cover (§10.1)
} as const;

export interface DraftLine {
  name: string;
  quantity: number;
  /** null: not entered yet. */
  lineTotalCents: number | null;
  /** The receipt reader couldn't read this line (D20). */
  unreadable: boolean;
}

/** Amounts are null until entered. Blank tax and service count as zero. */
export interface Draft {
  lines: DraftLine[];
  taxCents: number | null;
  serviceCents: number | null;
  printedSubtotalCents: number | null;
  printedTotalCents: number | null;
  tip: Tip;
}

/** incomplete: a value the check needs hasn't been entered. */
export type CheckStatus = "pass" | "fail" | "incomplete";

export type LimitViolation =
  | { limit: "lines" }
  | { limit: "units" }
  | { limit: "grandTotal" }
  | { limit: "tipPercent" }
  | { limit: "quantity"; line: number }
  | { limit: "lineTotal"; line: number }
  | { limit: "lineName"; line: number }
  | { limit: "printedAmount"; field: "printedSubtotal" | "printedTotal" };

export interface DraftChecks {
  itemSubtotalCents: number;
  tipCents: number;
  grandTotalCents: number;
  /** Σ line totals == printed subtotal. */
  subtotalCheck: CheckStatus;
  /** printed subtotal + tax + service == printed total. */
  totalCheck: CheckStatus;
  /** Indexes of lines marked unreadable. */
  unreadableLines: number[];
  violations: LimitViolation[];
}

const big = (cents: number | null) => BigInt(cents ?? 0);

function compare(actual: bigint, printed: number | null): CheckStatus {
  if (printed === null) return "incomplete";
  return actual === BigInt(printed) ? "pass" : "fail";
}

/**
 * The live checks for a draft. Amounts are expected to be non-negative integers; sums run in
 * BigInt so out-of-limit values are reported as violations rather than losing precision.
 * The returned totals are exact whenever there is no violation.
 */
export function checkDraft(draft: Draft): DraftChecks {
  const { lines } = draft;
  const violations: LimitViolation[] = [];

  if (lines.length > LIMITS.lines) violations.push({ limit: "lines" });
  if (lines.reduce((units, l) => units + l.quantity, 0) > LIMITS.units) violations.push({ limit: "units" });

  lines.forEach((l, index) => {
    if (!Number.isInteger(l.quantity) || l.quantity < LIMITS.quantityMin || l.quantity > LIMITS.quantityMax) {
      violations.push({ limit: "quantity", line: index });
    }
    if (big(l.lineTotalCents) > BigInt(LIMITS.lineTotalCents)) violations.push({ limit: "lineTotal", line: index });
    if (Array.from(l.name).length > LIMITS.lineNameChars) violations.push({ limit: "lineName", line: index });
  });

  if (draft.tip.mode === "percent" && draft.tip.bps > LIMITS.tipBps) violations.push({ limit: "tipPercent" });

  const subtotal = lines.reduce((sum, l) => sum + big(l.lineTotalCents), 0n);
  const tip =
    subtotal <= BigInt(LIMITS.grandTotalCents)
      ? BigInt(tipCents(Number(subtotal), draft.tip))
      : 0n; // The subtotal alone breaks the grand-total limit; the tip can't make that better.
  const grandTotal = subtotal + big(draft.taxCents) + big(draft.serviceCents) + tip;
  if (grandTotal > BigInt(LIMITS.grandTotalCents)) violations.push({ limit: "grandTotal" });

  for (const field of ["printedSubtotal", "printedTotal"] as const) {
    if (big(draft[`${field}Cents`]) > BigInt(LIMITS.grandTotalCents)) violations.push({ limit: "printedAmount", field });
  }

  const allLinesEntered = lines.every((l) => l.lineTotalCents !== null);
  const printedSum =
    draft.printedSubtotalCents === null
      ? null
      : big(draft.printedSubtotalCents) + big(draft.taxCents) + big(draft.serviceCents);

  return {
    itemSubtotalCents: Number(subtotal),
    tipCents: Number(tip),
    grandTotalCents: Number(grandTotal),
    subtotalCheck: allLinesEntered ? compare(subtotal, draft.printedSubtotalCents) : "incomplete",
    totalCheck: printedSum === null ? "incomplete" : compare(printedSum, draft.printedTotalCents),
    unreadableLines: lines.flatMap((l, index) => (l.unreadable ? [index] : [])),
    violations,
  };
}

const sameItem = (a: string, b: string) =>
  a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Merges `second` into `first`. The same item twice ("Beer" + "Beer") adds the quantities.
 * Different names are a modifier the receipt printed on its own line ("Burger" + "+ Bacon"), so
 * the names are joined and the first line's quantity is kept. The host can edit either after.
 */
export function mergeLines(first: DraftLine, second: DraftLine): DraftLine {
  const a = first.name.trim();
  const b = second.name.trim();
  const same = sameItem(a, b);
  return {
    // A modifier line often already starts with "+"; don't double it.
    name: same ? a : [a, b].filter((n) => n !== "").join(b.startsWith("+") ? " " : " + "),
    quantity: same ? first.quantity + second.quantity : first.quantity,
    lineTotalCents:
      first.lineTotalCents === null || second.lineTotalCents === null
        ? null
        : first.lineTotalCents + second.lineTotalCents,
    unreadable: first.unreadable || second.unreadable,
  };
}

/** One reason the host can't confirm yet (spec §6.3). `line` is an index into `draft.lines`. */
export type ConfirmBlocker =
  | { rule: "noLines" }
  | { rule: "missingAmount"; line: number }
  | { rule: "zeroSubtotal" }
  | { rule: "subtotalCheck" }
  | { rule: "totalCheck" }
  | { rule: "limit"; violation: LimitViolation };

/**
 * Every rule the draft breaks; empty when it can be confirmed. Shared so the Confirm button and
 * the server's re-validation can't disagree. Unreadable lines don't block: they're a prompt to
 * check, and the host may have checked.
 */
export function confirmBlockers(draft: Draft): ConfirmBlocker[] {
  const checks = checkDraft(draft);
  const blockers: ConfirmBlocker[] = [];
  if (draft.lines.length === 0) blockers.push({ rule: "noLines" });
  draft.lines.forEach((l, line) => {
    if (l.lineTotalCents === null) blockers.push({ rule: "missingAmount", line });
  });
  if (checks.itemSubtotalCents === 0) blockers.push({ rule: "zeroSubtotal" });
  if (checks.subtotalCheck !== "pass") blockers.push({ rule: "subtotalCheck" });
  if (checks.totalCheck !== "pass") blockers.push({ rule: "totalCheck" });
  for (const violation of checks.violations) blockers.push({ rule: "limit", violation });
  return blockers;
}
