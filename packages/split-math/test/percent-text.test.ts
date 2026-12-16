import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatBps, parsePercentBps } from "../src/index.js";

describe("parsePercentBps", () => {
  it.each([
    ["18", 1800],
    ["18%", 1800],
    [" 18 % ", 1800],
    ["18.5", 1850],
    ["12.34", 1234],
    ["0", 0],
    ["0.01", 1],
    ["100", 10000],
    ["250", 25000],
  ])("parses %j as %i bps", (text, bps) => {
    expect(parsePercentBps(text)).toBe(bps);
  });

  it.each(["", "%", "18.", ".5", "18.555", "-5", "1e2", "18,5", "1000", "abc", "18%%", "Infinity"])(
    "rejects %j",
    (text) => {
      expect(parsePercentBps(text)).toBeNull();
    },
  );
});

describe("formatBps", () => {
  it.each([
    [1800, "18"],
    [1850, "18.5"],
    [1234, "12.34"],
    [1, "0.01"],
    [0, "0"],
  ])("formats %i bps as %j", (bps, text) => {
    expect(formatBps(bps)).toBe(text);
  });

  it("round-trips through parsePercentBps", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99999 }), (bps) => {
        expect(parsePercentBps(formatBps(bps))).toBe(bps);
      }),
    );
  });

  it.each([-1, 1.5])("rejects %s", (bps) => {
    expect(() => formatBps(bps)).toThrow(RangeError);
  });
});
