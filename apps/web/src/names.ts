import type { SnapshotParticipant } from "./api";

/** Spec §4.3: 1–30 characters after trimming, counted as the server counts them. */
export function isValidName(name: string): boolean {
  const length = Array.from(name.trim()).length;
  return length >= 1 && length <= 30;
}

/** "Alex", or "Alex (2)" for the second Alex to join (D23). */
export function participantLabel(p: Pick<SnapshotParticipant, "displayName" | "nameSuffix">): string {
  return p.nameSuffix === null ? p.displayName : `${p.displayName} (${String(p.nameSuffix)})`;
}
