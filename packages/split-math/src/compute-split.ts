import { allocate } from "./allocate.js";
import { divMod } from "./divide.js";
import { tipCents, type Tip } from "./tip-cents.js";
import { assertCents, at } from "./validate.js";

export interface SplitInput {
  units: readonly { id: string; amountCents: number }[];
  claims: readonly { unitId: string; participantId: string }[];
  participants: readonly { id: string; joinSeq: number }[];
  taxCents: number;
  serviceCents: number;
  tip: Tip;
}

/** One claimed unit, as the fraction of its exact price this participant pays (D25). */
export interface ClaimedUnit {
  unitId: string;
  numerator: 1;
  denominator: number;
}

export interface ParticipantSplit {
  participantId: string;
  totalCents: number;
  units: ClaimedUnit[];
}

export interface SplitResult {
  itemSubtotalCents: number;
  tipCents: number;
  grandTotalCents: number;
  /** In joinSeq order (host first). */
  participants: ParticipantSplit[];
  /** Share of the grand total for units nobody has claimed yet. Must be 0 to lock (D8). */
  unclaimedCents: number;
}

/**
 * Splits the bill (spec §5.2). Each party's exact share of the grand total is kept as an
 * integer numerator over a common denominator, and the grand total is rounded once (D22).
 */
export function computeSplit(input: SplitInput): SplitResult {
  validate(input);
  const participants = [...input.participants].sort((a, b) => a.joinSeq - b.joinSeq);

  // Each unit with its set of claimers. A duplicated claim counts once (claims are idempotent, D10).
  const claimsByUnit = Map.groupBy(input.claims, (claim) => claim.unitId);
  const units = input.units.map((unit) => ({
    id: unit.id,
    amountCents: unit.amountCents,
    claimers: new Set((claimsByUnit.get(unit.id) ?? []).map((claim) => claim.participantId)),
  }));

  const itemSubtotal = units.reduce((sum, u) => sum + u.amountCents, 0);
  const tip = tipCents(itemSubtotal, input.tip);
  const grandTotal = itemSubtotal + input.taxCents + input.serviceCents + tip;

  // Exact shares as integer numerators over a common denominator: the lcm of claimer counts.
  const denominator = units.reduce((d, u) => (u.claimers.size > 0 ? lcm(d, BigInt(u.claimers.size)) : d), 1n);
  const scaled = units.map((u) => {
    const numerator = BigInt(u.amountCents) * denominator;
    const perClaimer = u.claimers.size > 0 ? divMod(numerator, BigInt(u.claimers.size)).quotient : 0n;
    return { ...u, numerator, perClaimer };
  });
  const participantNumerators = participants.map((p) =>
    scaled.reduce((sum, u) => (u.claimers.has(p.id) ? sum + u.perClaimer : sum), 0n),
  );
  // Unclaimed units belong to the UNCLAIMED pseudo-participant (§5.2 step 2).
  const unclaimedNumerator = scaled.reduce((sum, u) => (u.claimers.size === 0 ? sum + u.numerator : sum), 0n);

  // UNCLAIMED is ordered after every real participant, so it never wins a tie.
  const weights = [...participantNumerators, unclaimedNumerator];
  const totals = allocate(
    grandTotal,
    weights,
    weights.map((_, rank) => rank),
  );

  return {
    itemSubtotalCents: itemSubtotal,
    tipCents: tip,
    grandTotalCents: grandTotal,
    participants: participants.map((p, rank) => ({
      participantId: p.id,
      totalCents: at(totals, rank),
      units: units
        .filter((u) => u.claimers.has(p.id))
        .map((u) => ({ unitId: u.id, numerator: 1 as const, denominator: u.claimers.size })),
    })),
    unclaimedCents: at(totals, participants.length),
  };
}

/**
 * Upstream validation (confirm, the actions endpoint) should make all of these impossible,
 * so a failure here means a bug: throw rather than guess.
 */
function validate(input: SplitInput): void {
  assertCents(input.taxCents, "taxCents");
  assertCents(input.serviceCents, "serviceCents");

  const unitIds = new Set<string>();
  let itemSubtotal = 0;
  for (const unit of input.units) {
    assertCents(unit.amountCents, `amountCents of unit ${unit.id}`);
    if (unitIds.has(unit.id)) throw new RangeError(`duplicate unit id ${unit.id}`);
    unitIds.add(unit.id);
    itemSubtotal += unit.amountCents;
  }
  if (itemSubtotal <= 0) throw new RangeError("item subtotal must be positive");

  const participantIds = new Set<string>();
  const joinSeqs = new Set<number>();
  for (const p of input.participants) {
    assertCents(p.joinSeq, `joinSeq of participant ${p.id}`);
    if (participantIds.has(p.id)) throw new RangeError(`duplicate participant id ${p.id}`);
    if (joinSeqs.has(p.joinSeq)) throw new RangeError(`duplicate joinSeq ${String(p.joinSeq)}`);
    participantIds.add(p.id);
    joinSeqs.add(p.joinSeq);
  }

  for (const claim of input.claims) {
    if (!unitIds.has(claim.unitId)) throw new RangeError(`claim on unknown unit ${claim.unitId}`);
    if (!participantIds.has(claim.participantId)) {
      throw new RangeError(`claim by unknown participant ${claim.participantId}`);
    }
  }
}

function lcm(a: bigint, b: bigint): bigint {
  const { quotient } = divMod(a * b, gcd(a, b));
  return quotient;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}
