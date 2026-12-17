import { describe, expect, it } from "vitest";
import { checkDraft, confirmBlockers, LIMITS, mergeLines, type Draft, type DraftLine } from "../src/index.js";

const line = (lineTotalCents: number | null, extra: Partial<DraftLine> = {}): DraftLine => ({
  name: "Item",
  quantity: 1,
  lineTotalCents,
  unreadable: false,
  ...extra,
});

const draft = (extra: Partial<Draft> = {}): Draft => ({
  lines: [],
  taxCents: null,
  serviceCents: null,
  printedSubtotalCents: null,
  printedTotalCents: null,
  tip: { mode: "percent", bps: 0 },
  ...extra,
});

describe("checkDraft totals", () => {
  it("sums line totals into the item subtotal and adds tax, service and tip for the grand total", () => {
    const checks = checkDraft(
      draft({
        lines: [line(1250), line(800)],
        taxCents: 180,
        serviceCents: 100,
        tip: { mode: "percent", bps: 2000 },
      }),
    );

    expect(checks.itemSubtotalCents).toBe(2050);
    expect(checks.tipCents).toBe(410); // 20% of the pre-tax item subtotal (D9)
    expect(checks.grandTotalCents).toBe(2050 + 180 + 100 + 410);
  });

  it("counts blank lines, tax and service as zero", () => {
    const checks = checkDraft(draft({ lines: [line(500), line(null)], tip: { mode: "fixed", cents: 100 } }));
    expect(checks.itemSubtotalCents).toBe(500);
    expect(checks.grandTotalCents).toBe(600);
  });
});

describe("checkDraft subtotal check (Σ line totals == printed subtotal)", () => {
  it("passes when the line totals add up to the printed subtotal", () => {
    expect(checkDraft(draft({ lines: [line(1250), line(800)], printedSubtotalCents: 2050 })).subtotalCheck).toBe(
      "pass",
    );
  });

  it("fails when they don't", () => {
    expect(checkDraft(draft({ lines: [line(1250), line(800)], printedSubtotalCents: 2051 })).subtotalCheck).toBe(
      "fail",
    );
  });

  it("is incomplete without a printed subtotal", () => {
    expect(checkDraft(draft({ lines: [line(1250)] })).subtotalCheck).toBe("incomplete");
  });

  it("is incomplete while a line has no total", () => {
    expect(checkDraft(draft({ lines: [line(1250), line(null)], printedSubtotalCents: 1250 })).subtotalCheck).toBe(
      "incomplete",
    );
  });
});

describe("checkDraft total check (printed subtotal + tax + service == printed total)", () => {
  it("passes when the printed amounts reconcile", () => {
    const checks = checkDraft(
      draft({ printedSubtotalCents: 2000, taxCents: 177, serviceCents: 300, printedTotalCents: 2477 }),
    );
    expect(checks.totalCheck).toBe("pass");
  });

  it("treats blank tax and service as zero", () => {
    expect(checkDraft(draft({ printedSubtotalCents: 2000, printedTotalCents: 2000 })).totalCheck).toBe("pass");
  });

  it("fails when they don't", () => {
    expect(
      checkDraft(draft({ printedSubtotalCents: 2000, taxCents: 177, printedTotalCents: 2176 })).totalCheck,
    ).toBe("fail");
  });

  it("ignores the tip, which the host sets and the receipt doesn't print", () => {
    const checks = checkDraft(
      draft({ printedSubtotalCents: 2000, printedTotalCents: 2000, tip: { mode: "fixed", cents: 400 } }),
    );
    expect(checks.totalCheck).toBe("pass");
  });

  it.each([
    ["printed subtotal", { printedTotalCents: 2000 }],
    ["printed total", { printedSubtotalCents: 2000 }],
  ])("is incomplete without a %s", (_label, extra) => {
    expect(checkDraft(draft(extra)).totalCheck).toBe("incomplete");
  });
});

describe("checkDraft unreadable lines", () => {
  it("lists the indexes of lines marked unreadable", () => {
    const checks = checkDraft(
      draft({ lines: [line(100), line(200, { unreadable: true }), line(300), line(400, { unreadable: true })] }),
    );
    expect(checks.unreadableLines).toEqual([1, 3]);
  });
});

describe("checkDraft limits (spec §4.3)", () => {
  it("accepts a draft exactly at every limit", () => {
    const lines = Array.from({ length: LIMITS.lines }, (_, i) =>
      line(i < 4 ? LIMITS.lineTotalCents : 0, { quantity: 2, name: "x".repeat(LIMITS.lineNameChars) }),
    );
    // Four $10,000 lines + $60,000 tax = the $100,000 grand-total cap; 100 lines × 2 = 200 units.
    const checks = checkDraft(
      draft({ lines, taxCents: LIMITS.grandTotalCents - 4 * LIMITS.lineTotalCents, tip: { mode: "percent", bps: 0 } }),
    );
    expect(checks.grandTotalCents).toBe(LIMITS.grandTotalCents);
    expect(checks.violations).toEqual([]);
  });

  it("flags more than 100 lines", () => {
    const lines = Array.from({ length: LIMITS.lines + 1 }, () => line(100));
    expect(checkDraft(draft({ lines })).violations).toContainEqual({ limit: "lines" });
  });

  it("flags more than 200 units in total", () => {
    const lines = [line(100, { quantity: 50 }), line(100, { quantity: 50 }), line(100, { quantity: 50 }), line(100, { quantity: 51 })];
    expect(checkDraft(draft({ lines })).violations).toContainEqual({ limit: "units" });
  });

  it.each([0, 51, 1.5])("flags quantity %s on the line it's on", (quantity) => {
    const checks = checkDraft(draft({ lines: [line(100), line(100, { quantity })] }));
    expect(checks.violations).toEqual([{ limit: "quantity", line: 1 }]);
  });

  it("flags a line over $10,000", () => {
    const checks = checkDraft(draft({ lines: [line(LIMITS.lineTotalCents + 1)] }));
    expect(checks.violations).toContainEqual({ limit: "lineTotal", line: 0 });
  });

  it("flags a line name over 100 characters, counting characters rather than UTF-16 units", () => {
    expect(checkDraft(draft({ lines: [line(1, { name: "🍕".repeat(100) })] })).violations).toEqual([]);
    expect(checkDraft(draft({ lines: [line(1, { name: "🍕".repeat(101) })] })).violations).toEqual([
      { limit: "lineName", line: 0 },
    ]);
  });

  it("flags a grand total over $100,000, tip included", () => {
    const lines = Array.from({ length: 10 }, () => line(LIMITS.lineTotalCents));
    expect(checkDraft(draft({ lines })).violations).toEqual([]);
    expect(checkDraft(draft({ lines, tip: { mode: "fixed", cents: 1 } })).violations).toEqual([
      { limit: "grandTotal" },
    ]);
  });

  it("flags a tip over 100%", () => {
    expect(checkDraft(draft({ tip: { mode: "percent", bps: 10000 } })).violations).toEqual([]);
    expect(checkDraft(draft({ tip: { mode: "percent", bps: 10001 } })).violations).toEqual([{ limit: "tipPercent" }]);
  });

  it.each([
    ["printedSubtotal", { printedSubtotalCents: LIMITS.grandTotalCents + 1 }],
    ["printedTotal", { printedTotalCents: LIMITS.grandTotalCents + 1 }],
  ] as const)("flags a %s amount over $100,000", (field, extra) => {
    expect(checkDraft(draft(extra)).violations).toEqual([{ limit: "printedAmount", field }]);
  });

  it("stays exact on absurd amounts beyond the safe-integer range instead of throwing", () => {
    const lines = Array.from({ length: 3 }, () => line(Number.MAX_SAFE_INTEGER));
    const checks = checkDraft(draft({ lines, tip: { mode: "percent", bps: 1800 }, printedSubtotalCents: 0 }));
    expect(checks.violations).toContainEqual({ limit: "grandTotal" });
    expect(checks.subtotalCheck).toBe("fail");
  });
});

describe("mergeLines", () => {
  it("adds quantities and keeps one name when both lines are the same item", () => {
    expect(mergeLines(line(600, { name: "Beer" }), line(600, { name: " beer " }))).toEqual(
      line(1200, { name: "Beer", quantity: 2 }),
    );
  });

  it("joins different names and keeps the first line's quantity (a modifier belongs to its item)", () => {
    expect(mergeLines(line(1500, { name: "Burger", quantity: 2 }), line(200, { name: "+ Bacon" }))).toEqual(
      line(1700, { name: "Burger + Bacon", quantity: 2 }),
    );
  });

  it("joins with ' + ' when the second name doesn't already start with one", () => {
    expect(mergeLines(line(1500, { name: "Burger" }), line(200, { name: "Bacon" })).name).toBe("Burger + Bacon");
  });

  it("drops a blank name instead of joining it", () => {
    expect(mergeLines(line(100, { name: "Fries" }), line(50, { name: "  " })).name).toBe("Fries");
    expect(mergeLines(line(100, { name: "" }), line(50, { name: "Dip" })).name).toBe("Dip");
  });

  it("keeps the merged line unreadable if either was", () => {
    expect(mergeLines(line(100), line(50, { unreadable: true })).unreadable).toBe(true);
    expect(mergeLines(line(100), line(50)).unreadable).toBe(false);
  });

  it("leaves the total blank if either total is blank, rather than guessing", () => {
    expect(mergeLines(line(100), line(null)).lineTotalCents).toBeNull();
    expect(mergeLines(line(null), line(100)).lineTotalCents).toBeNull();
  });
});

describe("confirmBlockers (spec §6.3: when confirm is allowed)", () => {
  const ready = () =>
    draft({
      lines: [line(1400), line(2000, { quantity: 3 })],
      taxCents: 300,
      printedSubtotalCents: 3400,
      printedTotalCents: 3700,
    });

  it("is empty for a draft that meets every rule", () => {
    expect(confirmBlockers(ready())).toEqual([]);
  });

  it("allows lines marked unreadable: they are flagged for checking, not a rule", () => {
    const d = ready();
    expect(confirmBlockers({ ...d, lines: d.lines.map((l) => ({ ...l, unreadable: true })) })).toEqual([]);
  });

  it("allows blank tax and service, which count as zero", () => {
    expect(confirmBlockers({ ...ready(), taxCents: null, printedTotalCents: 3400 })).toEqual([]);
  });

  it("needs at least one line", () => {
    expect(confirmBlockers(draft({ printedSubtotalCents: 0, printedTotalCents: 0 }))).toEqual([
      { rule: "noLines" },
      { rule: "zeroSubtotal" },
    ]);
  });

  it("needs every line total entered, naming each blank line", () => {
    const d = ready();
    expect(confirmBlockers({ ...d, lines: [line(null), ...d.lines, line(null)] })).toEqual([
      { rule: "missingAmount", line: 0 },
      { rule: "missingAmount", line: 3 },
      { rule: "subtotalCheck" },
    ]);
  });

  it("needs a positive item subtotal, even when the checks pass", () => {
    expect(
      confirmBlockers(draft({ lines: [line(0)], printedSubtotalCents: 0, printedTotalCents: 0 })),
    ).toEqual([{ rule: "zeroSubtotal" }]);
  });

  it("needs the subtotal check to pass", () => {
    expect(confirmBlockers({ ...ready(), printedSubtotalCents: 3401, printedTotalCents: 3701 })).toEqual([
      { rule: "subtotalCheck" },
    ]);
  });

  it("needs the total check to pass", () => {
    expect(confirmBlockers({ ...ready(), printedTotalCents: 3701 })).toEqual([{ rule: "totalCheck" }]);
  });

  it("treats a check that can't run yet as blocking", () => {
    expect(confirmBlockers({ ...ready(), printedSubtotalCents: null, printedTotalCents: null })).toEqual([
      { rule: "subtotalCheck" },
      { rule: "totalCheck" },
    ]);
  });

  it("needs every limit respected", () => {
    const d = ready();
    const lines = [...d.lines, line(0, { quantity: LIMITS.units })];
    expect(confirmBlockers({ ...d, lines })).toEqual([
      { rule: "limit", violation: { limit: "units" } },
      { rule: "limit", violation: { limit: "quantity", line: 2 } },
    ]);
  });
});
