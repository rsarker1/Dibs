/** Throws unless `value` is a non-negative safe integer (a valid cents amount or count). */
export function assertCents(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${String(value)}`);
  }
}

/**
 * Reads `items[index]` where the caller has already guaranteed the index is in range.
 * Exists because `noUncheckedIndexedAccess` types every array read as possibly undefined.
 */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  /* v8 ignore next -- unreachable: callers only pass indexes they have bounds-checked */
  if (item === undefined) throw new RangeError(`index ${String(index)} is out of range`);
  return item;
}
