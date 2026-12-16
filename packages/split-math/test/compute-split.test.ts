import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeSplit, expandUnits, type SplitInput, type SplitResult, type Tip } from "../src/index.js";

const RUNS = { numRuns: 2000 };
const noExtras = { taxCents: 0, serviceCents: 0, tip: { mode: "fixed", cents: 0 } } as const;

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${String(i)}`, joinSeq: i }));
const totalsOf = (result: SplitResult) => result.participants.map((p) => p.totalCents);

// ---------- Independent oracle: exact shares straight from the spec's definition ----------

interface Fraction {
  num: bigint;
  den: bigint;
}

const frac = (num: bigint, den: bigint): Fraction => ({ num, den });
const add = (a: Fraction, b: Fraction): Fraction => frac(a.num * b.den + b.num * a.den, a.den * b.den);
const compare = (a: Fraction, b: Fraction) => {
  const l = a.num * b.den;
  const r = b.num * a.den;
  return l < r ? -1 : l > r ? 1 : 0;
};

/** Exact share of `scale` (G/S applied) for `party`; "UNCLAIMED" gets every unclaimed unit. */
function exactShare(input: SplitInput, party: string, scale: Fraction): Fraction {
  const claimersByUnit = new Map<string, Set<string>>();
  for (const c of input.claims) {
    claimersByUnit.set(c.unitId, (claimersByUnit.get(c.unitId) ?? new Set()).add(c.participantId));
  }
  let share = frac(0n, 1n);
  for (const unit of input.units) {
    const claimers = claimersByUnit.get(unit.id) ?? new Set<string>();
    const mine = party === "UNCLAIMED" ? claimers.size === 0 : claimers.has(party);
    if (mine) share = add(share, frac(BigInt(unit.amountCents), BigInt(Math.max(claimers.size, 1))));
  }
  return frac(share.num * scale.num, share.den * scale.den);
}

function withinOneCent(cents: number, exact: Fraction): boolean {
  // cents ∈ {floor(exact), ceil(exact)} ⇔ |cents·den − num| < den
  const diff = BigInt(cents) * exact.den - exact.num;
  return (diff < 0n ? -diff : diff) < exact.den;
}

// ---------- Generators (within spec §4.3 limits) ----------

const tipArb: fc.Arbitrary<Tip> = fc.oneof(
  fc.record({ mode: fc.constant("percent" as const), bps: fc.integer({ min: 0, max: 10000 }) }),
  fc.record({ mode: fc.constant("fixed" as const), cents: fc.integer({ min: 0, max: 1_000_000 }) }),
);

// Prices from 0¢ up, with tiny amounts common so 1¢ splits and ties come up often.
const amountArb = fc.oneof(fc.integer({ min: 0, max: 20_000 }), fc.integer({ min: 0, max: 3 }));

const splitInputArb: fc.Arbitrary<SplitInput> = fc
  .record({
    // Mix small receipts (rounding edge cases) with full-size ones up to the limits. fast-check's
    // default size would otherwise cap arrays at about a dozen items.
    amounts: fc.oneof(
      fc.array(amountArb, { minLength: 1, maxLength: 200 }),
      fc.array(amountArb, { minLength: 1, maxLength: 200, size: "max" }),
    ),
    participantCount: fc.integer({ min: 0, max: 30 }),
    taxCents: fc.integer({ min: 0, max: 1_000_000 }),
    serviceCents: fc.integer({ min: 0, max: 1_000_000 }),
    tip: tipArb,
  })
  .filter(({ amounts }) => amounts.some((a) => a > 0))
  .chain(({ amounts, participantCount, taxCents, serviceCents, tip }) => {
    const units = amounts.map((amountCents, i) => ({ id: `u${String(i)}`, amountCents }));
    const participants = people(participantCount);
    const pairs = units.flatMap((u) => participants.map((p) => ({ unitId: u.id, participantId: p.id })));
    const claims = fc.oneof(
      fc.subarray(pairs), // random pattern
      fc.constant(pairs), // everything shared by everyone
      fc.constant([]), // nothing claimed
    );
    return fc.record({
      units: fc.shuffledSubarray(units, { minLength: units.length }),
      participants: fc.shuffledSubarray(participants, { minLength: participants.length }),
      claims,
      taxCents: fc.constant(taxCents),
      serviceCents: fc.constant(serviceCents),
      tip: fc.constant(tip),
    });
  });

const scaleOf = (result: SplitResult) => frac(BigInt(result.grandTotalCents), BigInt(result.itemSubtotalCents));

// ---------- Tests ----------

describe("computeSplit", () => {
  describe("worked examples", () => {
    it("gives a single claimer the whole item", () => {
      const result = computeSplit({
        ...noExtras,
        units: [{ id: "nachos", amountCents: 1400 }],
        participants: [{ id: "host", joinSeq: 0 }],
        claims: [{ unitId: "nachos", participantId: "host" }],
      });

      expect(result.unclaimedCents).toBe(0);
      expect(result.participants).toEqual([
        { participantId: "host", totalCents: 1400, units: [{ unitId: "nachos", numerator: 1, denominator: 1 }] },
      ]);
    });

    it("splits tax and tip in proportion to items", () => {
      // Subtotal $40.00, tax $4.00, tip 18% of $40.00 = $7.20 → grand total $51.20.
      // A had $10.00 of $40.00 → ¼ × $51.20 = $12.80; B had ¾ → $38.40.
      const result = computeSplit({
        units: [
          { id: "salad", amountCents: 1000 },
          { id: "steak", amountCents: 3000 },
        ],
        participants: people(2),
        claims: [
          { unitId: "salad", participantId: "p0" },
          { unitId: "steak", participantId: "p1" },
        ],
        taxCents: 400,
        serviceCents: 0,
        tip: { mode: "percent", bps: 1800 },
      });

      expect(result.tipCents).toBe(720);
      expect(result.grandTotalCents).toBe(5120);
      expect(totalsOf(result)).toEqual([1280, 3840]);
    });

    it("rounds the grand total once over the whole bill", () => {
      // G = $31.00. Exact: p0 = 1000/3000 × 3100 = 1033.33…, p1 = 2066.66… → 1033 + 2067.
      const result = computeSplit({
        units: [
          { id: "a", amountCents: 1000 },
          { id: "b", amountCents: 2000 },
        ],
        participants: people(2),
        claims: [
          { unitId: "a", participantId: "p0" },
          { unitId: "b", participantId: "p1" },
        ],
        taxCents: 100,
        serviceCents: 0,
        tip: { mode: "fixed", cents: 0 },
      });

      expect(totalsOf(result)).toEqual([1033, 2067]);
    });

    it("breaks a 3-way remainder tie in favour of the earliest joiner", () => {
      const result = computeSplit({
        ...noExtras,
        units: [{ id: "pizza", amountCents: 1000 }],
        participants: people(3),
        claims: people(3).map((p) => ({ unitId: "pizza", participantId: p.id })),
      });

      expect(totalsOf(result)).toEqual([334, 333, 333]);
    });

    it("gives a 1¢ item split 3 ways to the host", () => {
      const result = computeSplit({
        ...noExtras,
        units: [{ id: "mint", amountCents: 1 }],
        participants: people(3),
        claims: people(3).map((p) => ({ unitId: "mint", participantId: p.id })),
      });

      expect(totalsOf(result)).toEqual([1, 0, 0]);
      expect(result.participants[0]?.units).toEqual([{ unitId: "mint", numerator: 1, denominator: 3 }]);
    });

    it("splits a quantity-3 line at $20.00 as 667, 667, 666", () => {
      const units = expandUnits(2000, 3).map((amountCents, i) => ({ id: `beer-${String(i)}`, amountCents }));
      const result = computeSplit({
        ...noExtras,
        units,
        participants: people(3),
        claims: units.map((u, i) => ({ unitId: u.id, participantId: `p${String(i)}` })),
      });

      expect(totalsOf(result)).toEqual([667, 667, 666]);
    });

    it("handles a 100% tip with $0 tax", () => {
      const result = computeSplit({
        units: [
          { id: "a", amountCents: 1500 },
          { id: "b", amountCents: 2500 },
        ],
        participants: people(2),
        claims: [
          { unitId: "a", participantId: "p0" },
          { unitId: "b", participantId: "p1" },
        ],
        taxCents: 0,
        serviceCents: 0,
        tip: { mode: "percent", bps: 10000 },
      });

      expect(result.grandTotalCents).toBe(8000);
      expect(totalsOf(result)).toEqual([3000, 5000]);
    });

    it("assigns unclaimed units to UNCLAIMED, which loses every tie", () => {
      // $10.00 bill: p0 claims nothing, one $5.00 unit is unclaimed, p1 has $5.00.
      // Tax $0.01 → exact shares 500.5 and 500.5; the leftover cent goes to p1, not UNCLAIMED.
      const result = computeSplit({
        units: [
          { id: "a", amountCents: 500 },
          { id: "b", amountCents: 500 },
        ],
        participants: people(2),
        claims: [{ unitId: "a", participantId: "p1" }],
        taxCents: 1,
        serviceCents: 0,
        tip: { mode: "fixed", cents: 0 },
      });

      expect(totalsOf(result)).toEqual([0, 501]);
      expect(result.unclaimedCents).toBe(500);
    });

    it("shares every item among everyone", () => {
      const result = computeSplit({
        units: [
          { id: "a", amountCents: 1000 },
          { id: "b", amountCents: 2000 },
        ],
        participants: people(4),
        claims: ["a", "b"].flatMap((unitId) => people(4).map((p) => ({ unitId, participantId: p.id }))),
        taxCents: 270,
        serviceCents: 0,
        tip: { mode: "fixed", cents: 0 },
      });

      // G = $32.70 split 4 ways = 817.5 each → the two earliest joiners get the extra cents.
      expect(totalsOf(result)).toEqual([818, 818, 817, 817]);
    });

    it("lists each participant's units as fractions, in input unit order", () => {
      const result = computeSplit({
        ...noExtras,
        units: [
          { id: "z-last-id", amountCents: 900 },
          { id: "a-first-id", amountCents: 600 },
        ],
        participants: people(3),
        claims: [
          { unitId: "a-first-id", participantId: "p0" },
          { unitId: "z-last-id", participantId: "p0" },
          { unitId: "z-last-id", participantId: "p1" },
          { unitId: "z-last-id", participantId: "p2" },
        ],
      });

      expect(result.participants[0]?.units).toEqual([
        { unitId: "z-last-id", numerator: 1, denominator: 3 },
        { unitId: "a-first-id", numerator: 1, denominator: 1 },
      ]);
    });

    it("counts a duplicated claim once", () => {
      const claim = { unitId: "a", participantId: "p1" };
      const result = computeSplit({
        ...noExtras,
        units: [{ id: "a", amountCents: 1000 }],
        participants: people(2),
        claims: [claim, claim, { unitId: "a", participantId: "p0" }],
      });

      expect(totalsOf(result)).toEqual([500, 500]);
    });

    it("reconciles a maximum-size receipt", () => {
      // 200 units, 30 participants, every unit shared by everyone, grand total at the $100,000 limit.
      const units = Array.from({ length: 200 }, (_, i) => ({ id: `u${String(i)}`, amountCents: 40_000 + i }));
      const subtotal = units.reduce((sum, u) => sum + u.amountCents, 0);
      const result = computeSplit({
        units,
        participants: people(30),
        claims: units.flatMap((u) => people(30).map((p) => ({ unitId: u.id, participantId: p.id }))),
        taxCents: 10_000_000 - subtotal,
        serviceCents: 0,
        tip: { mode: "fixed", cents: 0 },
      });

      expect(result.grandTotalCents).toBe(10_000_000);
      expect(totalsOf(result).reduce((a, b) => a + b, 0)).toBe(10_000_000);
      expect(Math.max(...totalsOf(result)) - Math.min(...totalsOf(result))).toBeLessThanOrEqual(1);
    });
  });

  describe("invalid input", () => {
    const valid: SplitInput = {
      ...noExtras,
      units: [
        { id: "a", amountCents: 1000 },
        { id: "b", amountCents: 500 },
      ],
      participants: people(2),
      claims: [{ unitId: "a", participantId: "p0" }],
    };

    it("accepts the baseline used below", () => {
      expect(() => computeSplit(valid)).not.toThrow();
    });

    it.each<[string, Partial<SplitInput>]>([
      ["an item subtotal of zero", { units: [{ id: "a", amountCents: 0 }], claims: [] }],
      ["no units", { units: [], claims: [] }],
      ["a claim on an unknown unit", { claims: [{ unitId: "nope", participantId: "p0" }] }],
      ["a claim by an unknown participant", { claims: [{ unitId: "a", participantId: "nobody" }] }],
      [
        "duplicate unit ids",
        {
          units: [
            { id: "a", amountCents: 1000 },
            { id: "a", amountCents: 500 },
          ],
        },
      ],
      [
        "duplicate participant ids",
        {
          participants: [
            { id: "p0", joinSeq: 0 },
            { id: "p0", joinSeq: 1 },
          ],
        },
      ],
      [
        "duplicate joinSeq",
        {
          participants: [
            { id: "p0", joinSeq: 0 },
            { id: "p1", joinSeq: 0 },
          ],
        },
      ],
      ["a negative joinSeq", { participants: [{ id: "p0", joinSeq: -1 }] }],
      ["a negative unit amount", { units: [{ id: "a", amountCents: -100 }], claims: [] }],
      ["a fractional unit amount", { units: [{ id: "a", amountCents: 10.5 }], claims: [] }],
      ["negative tax", { taxCents: -1 }],
      ["fractional service", { serviceCents: 0.5 }],
    ])("rejects %s", (_label, change) => {
      expect(() => computeSplit({ ...valid, ...change })).toThrow(RangeError);
    });
  });

  describe("invariants (spec §5.3)", () => {
    it("reconciles: every total plus UNCLAIMED equals the grand total exactly", () => {
      fc.assert(
        fc.property(splitInputArb, (input) => {
          const result = computeSplit(input);
          const sum = totalsOf(result).reduce((a, b) => a + b, 0) + result.unclaimedCents;
          expect(sum).toBe(result.grandTotalCents);
          expect(result.grandTotalCents).toBe(
            result.itemSubtotalCents + input.taxCents + input.serviceCents + result.tipCents,
          );
        }),
        RUNS,
      );
    });

    it("keeps every party within 1¢ of its exact share", () => {
      fc.assert(
        fc.property(splitInputArb, (input) => {
          const result = computeSplit(input);
          const scale = scaleOf(result);
          for (const p of result.participants) {
            expect(withinOneCent(p.totalCents, exactShare(input, p.participantId, scale))).toBe(true);
          }
          expect(withinOneCent(result.unclaimedCents, exactShare(input, "UNCLAIMED", scale))).toBe(true);
        }),
        RUNS,
      );
    });

    it("is deterministic and ignores the order of units, claims and participants", () => {
      const shuffled = splitInputArb.chain((input) =>
        fc.record({
          input: fc.constant(input),
          reordered: fc.record({
            units: fc.shuffledSubarray([...input.units], { minLength: input.units.length }),
            claims: fc.shuffledSubarray([...input.claims], { minLength: input.claims.length }),
            participants: fc.shuffledSubarray([...input.participants], { minLength: input.participants.length }),
          }),
        }),
      );
      fc.assert(
        fc.property(shuffled, ({ input, reordered }) => {
          const a = computeSplit(input);
          const b = computeSplit({ ...input, ...reordered });
          expect(computeSplit(input)).toEqual(a);
          expect(b.unclaimedCents).toBe(a.unclaimedCents);
          expect(b.participants.map((p) => [p.participantId, p.totalCents])).toEqual(
            a.participants.map((p) => [p.participantId, p.totalCents]),
          );
        }),
        RUNS,
      );
    });

    describe("claiming an additional unit", () => {
      const withExtraClaim = splitInputArb
        .filter((input) => input.participants.length > 0)
        .chain((input) =>
          fc.record({
            input: fc.constant(input),
            participant: fc.constantFrom(...input.participants),
            unit: fc.constantFrom(...input.units),
          }),
        )
        .filter(
          ({ input, participant, unit }) =>
            !input.claims.some((c) => c.unitId === unit.id && c.participantId === participant.id),
        );

      it("never decreases your exact share", () => {
        fc.assert(
          fc.property(withExtraClaim, ({ input, participant, unit }) => {
            const after = { ...input, claims: [...input.claims, { unitId: unit.id, participantId: participant.id }] };
            const scale = scaleOf(computeSplit(input));
            expect(
              compare(exactShare(after, participant.id, scale), exactShare(input, participant.id, scale)),
            ).toBeGreaterThanOrEqual(0);
          }),
          RUNS,
        );
      });

      it("never decreases your rounded total by more than 1¢", () => {
        fc.assert(
          fc.property(withExtraClaim, ({ input, participant, unit }) => {
            const after = { ...input, claims: [...input.claims, { unitId: unit.id, participantId: participant.id }] };
            const totalOf = (r: SplitResult) =>
              r.participants.find((p) => p.participantId === participant.id)?.totalCents ?? Number.NaN;
            expect(totalOf(computeSplit(after))).toBeGreaterThanOrEqual(totalOf(computeSplit(input)) - 1);
          }),
          RUNS,
        );
      });
    });

    it("with no tax, service or tip, gives each person their rounded exact item share", () => {
      fc.assert(
        fc.property(splitInputArb, (raw) => {
          const input = { ...raw, ...noExtras };
          const result = computeSplit(input);
          for (const p of result.participants) {
            expect(withinOneCent(p.totalCents, exactShare(input, p.participantId, frac(1n, 1n)))).toBe(true);
          }
        }),
        RUNS,
      );
    });
  });
});
