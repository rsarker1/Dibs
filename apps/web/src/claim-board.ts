import { computeSplit, type SplitResult } from "@dibs/split-math";
import type { Snapshot, SnapshotClaim, SnapshotParticipant } from "./api";

// The open bill as the viewer sees it: the last server snapshot plus their own taps still on the
// way (spec §7.5). Replayed through split-math, so totals move the moment you tap (D12).

export interface ClaimAction {
  actionId: string;
  type: "claim" | "unclaim";
  unitId: string;
  participantId: string;
}

/** The snapshot's claims with pending actions applied in order. */
export function applyPending(claims: readonly SnapshotClaim[], pending: readonly ClaimAction[]): SnapshotClaim[] {
  let result = [...claims];
  for (const action of pending) {
    result = result.filter((c) => !(c.unitId === action.unitId && c.participantId === action.participantId));
    if (action.type === "claim") result.push({ unitId: action.unitId, participantId: action.participantId });
  }
  return result;
}

/** The server's split when nothing is pending, otherwise the same math run locally. */
export function currentSplit(snapshot: Snapshot, pending: readonly ClaimAction[]): SplitResult | null {
  if (pending.length === 0 || snapshot.split === null) return snapshot.split;
  const { receipt } = snapshot;
  return computeSplit({
    units: snapshot.units,
    claims: applyPending(snapshot.claims, pending),
    participants: snapshot.participants,
    taxCents: receipt.taxCents ?? 0,
    serviceCents: receipt.serviceCents ?? 0,
    tip: receipt.tip,
  });
}

export interface UnitRow {
  unitId: string;
  /** "Nachos", or "Beer 1 of 3" for a line with several units. */
  label: string;
  amountCents: number;
  /** In join order. */
  claimers: SnapshotParticipant[];
  mine: boolean;
}

/** One row per unit, in receipt order (spec §6.5). */
export function unitRows(snapshot: Snapshot, claims: readonly SnapshotClaim[], selfId: string): UnitRow[] {
  const lines = new Map(snapshot.receipt.lines.map((line) => [line.id, line]));
  const unitsPerLine = Map.groupBy(snapshot.units, (unit) => unit.lineId);
  return snapshot.units.map((unit) => {
    const line = lines.get(unit.lineId);
    const name = line?.name ?? "";
    const count = unitsPerLine.get(unit.lineId)?.length ?? 1;
    const claimerIds = new Set(claims.filter((c) => c.unitId === unit.id).map((c) => c.participantId));
    return {
      unitId: unit.id,
      label: count > 1 ? `${name} ${String(unit.unitIndex + 1)} of ${String(count)}` : name,
      amountCents: unit.amountCents,
      claimers: snapshot.participants.filter((p) => claimerIds.has(p.id)),
      mine: claimerIds.has(selfId),
    };
  });
}

/** "A" for Alex, "A2" for Alex (2). */
export function initials(p: Pick<SnapshotParticipant, "displayName" | "nameSuffix">): string {
  const first = (Array.from(p.displayName)[0] ?? "?").toUpperCase();
  return p.nameSuffix === null ? first : `${first}${String(p.nameSuffix)}`;
}
