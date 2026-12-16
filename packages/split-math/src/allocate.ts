import { divMod } from "./divide.js";
import { assertCents, at } from "./validate.js";

/**
 * Largest-remainder allocation. Splits `totalCents` into parts proportional to `weights`
 * that sum exactly to `totalCents`. Leftover cents go to the largest remainders; equal
 * remainders are broken by `tieOrder` ascending (lower value wins).
 */
export function allocate(totalCents: number, weights: bigint[], tieOrder: number[]): number[] {
  assertCents(totalCents, "totalCents");
  if (weights.length === 0) throw new RangeError("weights must not be empty");
  if (tieOrder.length !== weights.length) {
    throw new RangeError("tieOrder must have one entry per weight");
  }
  if (weights.some((w) => w < 0n)) throw new RangeError("weights must be non-negative");

  const total = BigInt(totalCents);
  const weightSum = weights.reduce((sum, w) => sum + w, 0n);
  if (weightSum === 0n) {
    if (total === 0n) return weights.map(() => 0);
    throw new RangeError("weights must not all be zero when totalCents is positive");
  }

  const shares = weights.map((weight, index) => {
    const { quotient, remainder } = divMod(total * weight, weightSum);
    return { index, quotient, remainder, tie: at(tieOrder, index) };
  });

  // Fewer leftover cents than parts: each part gets at most one.
  const allocated = shares.reduce((sum, s) => sum + s.quotient, 0n);
  const leftover = Number(total - allocated);
  const winners = new Set(
    [...shares]
      .sort((a, b) => (a.remainder === b.remainder ? a.tie - b.tie : a.remainder < b.remainder ? 1 : -1))
      .slice(0, leftover)
      .map((s) => s.index),
  );
  return shares.map((s) => Number(s.quotient) + (winners.has(s.index) ? 1 : 0));
}
