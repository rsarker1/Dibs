import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { allocate } from "../src/index.js";

// Grand total limit from the spec (§4.3): $100,000.00.
const MAX_TOTAL_CENTS = 10_000_000;

const allocation = fc
  .array(fc.bigInt({ min: 0n, max: 10n ** 12n }), { minLength: 1, maxLength: 31 })
  .filter((weights) => weights.some((w) => w > 0n))
  .chain((weights) =>
    fc.record({
      total: fc.integer({ min: 0, max: MAX_TOTAL_CENTS }),
      weights: fc.constant(weights),
      tieOrder: fc.shuffledSubarray(
        weights.map((_, i) => i),
        { minLength: weights.length, maxLength: weights.length },
      ),
    }),
  );

describe("allocate", () => {
  it("splits $10.00 three equal ways with the extra cent to the first in tie order", () => {
    expect(allocate(1000, [1n, 1n, 1n], [0, 1, 2])).toEqual([334, 333, 333]);
  });

  it("gives tied extra cents to the lowest tie order, not the lowest index", () => {
    expect(allocate(1000, [1n, 1n, 1n], [2, 0, 1])).toEqual([333, 334, 333]);
    expect(allocate(200, [1n, 1n, 1n], [2, 1, 0])).toEqual([66, 67, 67]);
  });

  it("gives extra cents to the largest remainders before tie order", () => {
    // Exact shares of 100 by 1:2:3 are 16.67, 33.33, 50.00 → the first has the largest remainder.
    expect(allocate(100, [1n, 2n, 3n], [2, 1, 0])).toEqual([17, 33, 50]);
  });

  it("returns all zeros for a zero total, even when every weight is zero", () => {
    expect(allocate(0, [0n, 0n, 0n], [0, 1, 2])).toEqual([0, 0, 0]);
  });

  it("gives zero-weight parts nothing", () => {
    expect(allocate(999, [0n, 5n, 0n], [0, 1, 2])).toEqual([0, 999, 0]);
  });

  it("always sums exactly to the total", () => {
    fc.assert(
      fc.property(allocation, ({ total, weights, tieOrder }) => {
        const parts = allocate(total, weights, tieOrder);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      }),
    );
  });

  it("gives every part the floor or ceiling of its exact share", () => {
    fc.assert(
      fc.property(allocation, ({ total, weights, tieOrder }) => {
        const parts = allocate(total, weights, tieOrder);
        const weightSum = weights.reduce((a, b) => a + b, 0n);
        parts.forEach((part, i) => {
          const exactTimesSum = BigInt(total) * (weights[i] ?? 0n);
          const scaled = BigInt(part) * weightSum;
          // part ∈ {floor, ceil} of exact ⇔ |part·W − total·w| < W
          const diff = scaled > exactTimesSum ? scaled - exactTimesSum : exactTimesSum - scaled;
          expect(diff < weightSum).toBe(true);
        });
      }),
    );
  });

  it.each([
    ["all weights zero with a positive total", 100, [0n, 0n], [0, 1]],
    ["a negative weight", 100, [1n, -1n], [0, 1]],
    ["a negative total", -1, [1n], [0]],
    ["a fractional total", 1.5, [1n], [0]],
    ["an unsafe-integer total", Number.MAX_SAFE_INTEGER + 1, [1n], [0]],
    ["tie order of a different length", 100, [1n, 1n], [0]],
    ["no weights", 0, [], []],
  ] as const)("rejects %s", (_label, total, weights, tieOrder) => {
    expect(() => allocate(total, [...weights], [...tieOrder])).toThrow(RangeError);
  });
});
