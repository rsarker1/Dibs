import { describe, expect, it } from "vitest";
import { tipCents } from "../src/index.js";

const percent = (bps: number) => ({ mode: "percent", bps }) as const;

describe("tipCents", () => {
  it.each([
    // [subtotal, bps, expected, worked value]
    [10000, 1800, 1800, "18% of $100.00 = $18.00"],
    [1033, 1500, 155, "15% of $10.33 = 154.95¢ → 155"],
    [1030, 1500, 155, "15% of $10.30 = 154.5¢, half rounds up → 155"],
    [1029, 1500, 154, "15% of $10.29 = 154.35¢ → 154"],
    [25, 1800, 5, "18% of 25¢ = 4.5¢, half rounds up → 5"],
    [9999, 1234, 1234, "12.34% of $99.99 = 1233.88¢ → 1234"],
    [4567, 10000, 4567, "100% → the whole subtotal"],
    [4567, 0, 0, "0% → nothing"],
    [0, 2000, 0, "any percent of $0 → nothing"],
  ])("percent: subtotal %i at %i bps → %i (%s)", (subtotal, bps, expected) => {
    expect(tipCents(subtotal, percent(bps))).toBe(expected);
  });

  it("returns a fixed tip as-is, whatever the subtotal", () => {
    expect(tipCents(12345, { mode: "fixed", cents: 500 })).toBe(500);
    expect(tipCents(0, { mode: "fixed", cents: 0 })).toBe(0);
  });

  it.each([
    ["a negative subtotal", () => tipCents(-1, percent(1800))],
    ["negative bps", () => tipCents(1000, percent(-1))],
    ["fractional bps", () => tipCents(1000, percent(18.5))],
    ["a negative fixed tip", () => tipCents(1000, { mode: "fixed", cents: -5 })],
    ["a fractional fixed tip", () => tipCents(1000, { mode: "fixed", cents: 1.5 })],
  ])("rejects %s", (_label, call) => {
    expect(call).toThrow(RangeError);
  });
});
