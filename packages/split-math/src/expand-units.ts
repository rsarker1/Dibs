import { allocate } from "./allocate.js";
import { assertCents } from "./validate.js";

/** Splits a line's total across `quantity` units; earlier units get the extra cents (D4). */
export function expandUnits(lineTotalCents: number, quantity: number): number[] {
  assertCents(quantity, "quantity");
  if (quantity === 0) throw new RangeError("quantity must be at least 1");
  const indexes = Array.from({ length: quantity }, (_, i) => i);
  return allocate(
    lineTotalCents,
    indexes.map(() => 1n),
    indexes,
  );
}
