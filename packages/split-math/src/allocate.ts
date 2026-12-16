import { divMod } from "./divide.js";
import { assertCents } from "./validate.js";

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
    return { index, quotient, remainder, tie: tieOrder[index] ?? 0 };
  });

  const allocated = shares.reduce((sum, s) => sum + s.quotient, 0n);
  let leftover = Number(total - allocated);

  const byPriority = [...shares].sort((a, b) =>
    a.remainder !== b.remainder ? (b.remainder > a.remainder ? 1 : -1) : a.tie - b.tie || a.index - b.index,
  );
  const parts = shares.map((s) => Number(s.quotient));
  for (const share of byPriority) {
    if (leftover === 0) break;
    parts[share.index] = (parts[share.index] ?? 0) + 1;
    leftover -= 1;
  }
  return parts;
}
