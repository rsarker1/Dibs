import { divMod } from "./divide.js";
import { assertCents } from "./validate.js";

export type Tip = { mode: "percent"; bps: number } | { mode: "fixed"; cents: number };

const BPS_PER_WHOLE = 10_000n;

/** The tip in cents. Percent tips are on the pre-tax item subtotal (D9), rounded half up. */
export function tipCents(itemSubtotalCents: number, tip: Tip): number {
  assertCents(itemSubtotalCents, "itemSubtotalCents");
  if (tip.mode === "fixed") {
    assertCents(tip.cents, "tip.cents");
    return tip.cents;
  }
  assertCents(tip.bps, "tip.bps");
  const { quotient, remainder } = divMod(BigInt(itemSubtotalCents) * BigInt(tip.bps), BPS_PER_WHOLE);
  return Number(remainder * 2n >= BPS_PER_WHOLE ? quotient + 1n : quotient);
}
