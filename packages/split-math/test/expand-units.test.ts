import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { expandUnits } from "../src/index.js";

// Spec limits (§4.3): each line ≤ $10,000.00; quantity 1–50.
const line = fc.record({
  lineTotal: fc.integer({ min: 0, max: 1_000_000 }),
  quantity: fc.integer({ min: 1, max: 50 }),
});

describe("expandUnits", () => {
  it("splits $20.00 into 3 units with the extra cent on the first unit", () => {
    expect(expandUnits(2000, 3)).toEqual([667, 667, 666]);
  });

  it("puts extra cents on the earliest units", () => {
    expect(expandUnits(1001, 4)).toEqual([251, 250, 250, 250]);
    expect(expandUnits(1003, 4)).toEqual([251, 251, 251, 250]);
  });

  it("returns the whole line for quantity 1", () => {
    expect(expandUnits(1250, 1)).toEqual([1250]);
  });

  it("gives some units 0¢ when the line has fewer cents than units", () => {
    expect(expandUnits(2, 3)).toEqual([1, 1, 0]);
  });

  it("produces parts that sum to the line total and differ by at most 1¢", () => {
    fc.assert(
      fc.property(line, ({ lineTotal, quantity }) => {
        const units = expandUnits(lineTotal, quantity);
        expect(units).toHaveLength(quantity);
        expect(units.reduce((a, b) => a + b, 0)).toBe(lineTotal);
        expect(Math.max(...units) - Math.min(...units)).toBeLessThanOrEqual(1);
      }),
    );
  });

  it.each([0, -1, 1.5])("rejects quantity %s", (quantity) => {
    expect(() => expandUnits(100, quantity)).toThrow(RangeError);
  });
});
