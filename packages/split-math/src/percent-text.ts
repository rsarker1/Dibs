import { divMod } from "./divide.js";
import { assertCents } from "./validate.js";

// Up to 3 whole digits, optional 1–2 decimal places, optional "%". Percent × 100 = basis points,
// so "18.5" is 1850 bps with no arithmetic beyond digit shifting.
const PERCENT_TEXT = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%?$/;

/** Strictly parses a typed tip percentage (`"18"`, `"18.5%"`) to basis points, or null. */
export function parsePercentBps(text: string): number | null {
  const match = PERCENT_TEXT.exec(text.trim());
  if (!match) return null;
  const [, whole = "", fraction = ""] = match;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** `1850` → `"18.5"`: the shortest text that parsePercentBps reads back as the same value. */
export function formatBps(bps: number): string {
  assertCents(bps, "bps");
  const { quotient, remainder } = divMod(BigInt(bps), 100n);
  if (remainder === 0n) return quotient.toString();
  return `${quotient.toString()}.${remainder.toString().padStart(2, "0").replace(/0$/, "")}`;
}
