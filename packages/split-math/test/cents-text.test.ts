import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatCents, parseCents } from "../src/index.js";

describe("formatCents", () => {
  it.each([
    [0, "$0.00"],
    [5, "$0.05"],
    [99, "$0.99"],
    [1250, "$12.50"],
    [100000, "$1,000.00"],
    [123456, "$1,234.56"],
    [10000000, "$100,000.00"],
    [100000000, "$1,000,000.00"],
  ])("formats %i as %s", (cents, text) => {
    expect(formatCents(cents)).toBe(text);
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects %s", (cents) => {
    expect(() => formatCents(cents)).toThrow(RangeError);
  });
});

describe("parseCents", () => {
  it.each([
    ["12.5", 1250],
    ["12.50", 1250],
    ["$12", 1200],
    ["12", 1200],
    ["0.05", 5],
    ["0", 0],
    ["1234.56", 123456],
    ["1,234.56", 123456],
    ["$1,234.56", 123456],
    ["1,000,000", 100000000],
    ["  $7.25 ", 725],
  ])("parses %j as %i", (text, cents) => {
    expect(parseCents(text)).toBe(cents);
  });

  it.each([
    "",
    "   ",
    "$",
    "abc",
    "-1",
    "$-1",
    "1.234",
    "1.",
    ".5",
    "1,23",
    "12,34.56",
    "1,2345",
    ",123",
    "1e3",
    "0x10",
    "Infinity",
    "NaN",
    "12 .50",
    "$ 12",
    "12$",
    "1.5.0",
    "99999999999999999",
  ])("rejects %j", (text) => {
    expect(parseCents(text)).toBeNull();
  });

  it("round-trips anything formatCents produces", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }), (cents) => {
        expect(parseCents(formatCents(cents))).toBe(cents);
      }),
    );
  });
});
