import { divMod } from "./divide.js";
import { assertCents } from "./validate.js";

const CENTS_PER_DOLLAR = 100n;

/** `123456` → `"$1,234.56"`. Integer division and modulo only (spec §5.4). */
export function formatCents(cents: number): string {
  assertCents(cents, "cents");
  const { quotient: dollars, remainder } = divMod(BigInt(cents), CENTS_PER_DOLLAR);
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${grouped}.${remainder.toString().padStart(2, "0")}`;
}

// Optional "$", whole dollars either plain or correctly comma-grouped, optional 1–2 decimal places.
const MONEY_TEXT = /^\$?(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/;

/**
 * Strictly parses user-typed money (`"12.5"`, `"$1,234.56"`) to cents.
 * Returns null for anything else: never guesses, never uses parseFloat.
 */
export function parseCents(text: string): number | null {
  const match = MONEY_TEXT.exec(text.trim());
  if (!match) return null;
  const [, whole = "", fraction = ""] = match;
  const cents = BigInt(whole.replaceAll(",", "")) * CENTS_PER_DOLLAR + BigInt(fraction.padEnd(2, "0"));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}
