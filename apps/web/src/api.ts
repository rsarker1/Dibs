import type { ConfirmBlocker, Draft, DraftLine, LimitViolation, SplitResult, Tip } from "@dibs/split-math";

// Mirrors apps/api/src/sessions.ts. Tokens travel only in the request body or the
// Authorization header, never in a URL (spec §6.1).

export interface CreatedSession {
  sessionId: string;
  joinToken: string;
  hostToken: string;
}

export interface SnapshotParticipant {
  id: string;
  displayName: string;
  nameSuffix: number | null;
  isHost: boolean;
  phoneless: boolean;
  joinSeq: number;
  paid: boolean;
}

export interface Receipt {
  lines: (DraftLine & { id: string })[];
  taxCents: number | null;
  serviceCents: number | null;
  printedSubtotalCents: number | null;
  printedTotalCents: number | null;
  tip: Tip;
}

/** One claimable piece of a line, created on confirm (D4). */
export interface SnapshotUnit {
  id: string;
  lineId: string;
  unitIndex: number;
  amountCents: number;
}

/** "This participant had a share of this unit" (D10). */
export interface SnapshotClaim {
  unitId: string;
  participantId: string;
}

export type SessionStatus = "draft" | "open" | "locked";

export interface Snapshot {
  sessionId: string;
  status: SessionStatus;
  version: number;
  participants: SnapshotParticipant[];
  receipt: Receipt;
  units: SnapshotUnit[];
  claims: SnapshotClaim[];
  /** The server's split; null while draft. */
  split: SplitResult | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly violations: LimitViolation[] = [],
    readonly blockers: ConfirmBlocker[] = [],
    /** With wrong_status from a join: the status that refused it. */
    readonly sessionStatus?: SessionStatus,
  ) {
    super(`HTTP ${String(status)}${code ? ` (${code})` : ""}`);
  }
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      violations?: LimitViolation[];
      blockers?: ConfirmBlocker[];
      status?: SessionStatus;
    };
    throw new ApiError(res.status, body.error, body.violations, body.blockers, body.status);
  }
  return (await res.json()) as T;
}

export function createSession(displayName: string): Promise<CreatedSession> {
  return request("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
}

export interface JoinLookup {
  sessionId: string;
  status: SessionStatus;
}

/** Needs no token: the join token in the page URL is enough to find the bill. */
export function lookupSession(joinToken: string, signal?: AbortSignal): Promise<JoinLookup> {
  return request(`/api/join/${encodeURIComponent(joinToken)}`, signal ? { signal } : {});
}

export interface Joined {
  participantId: string;
  participantToken: string;
}

/** Joins an open bill as a guest (spec §6.4). The join token is the proof of invitation. */
export function joinSession(sessionId: string, joinToken: string, displayName: string): Promise<Joined> {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/participants`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ joinToken, displayName }),
  });
}

export interface ActionResponse {
  version: number;
  snapshot: Snapshot;
}

type Action =
  | { type: "rename"; name: string }
  | { type: "claim" | "unclaim"; unitId: string; participantId?: string };

/** POST /actions (spec §7.2). `actionId` makes a retry of the same action apply once. */
export function sendAction(
  sessionId: string,
  token: string,
  actionId: string,
  action: Action,
): Promise<ActionResponse> {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ actionId, ...action }),
  });
}

/** Renames the caller, host or guest (spec §7.2 `rename`). */
export function renameSelf(sessionId: string, token: string, name: string): Promise<ActionResponse> {
  return sendAction(sessionId, token, crypto.randomUUID(), { type: "rename", name });
}

export function fetchSnapshot(sessionId: string, token: string, signal?: AbortSignal): Promise<Snapshot> {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/snapshot`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal ? { signal } : {}),
  });
}

/** Replaces the host's draft (spec §7.2). Resolves to the new snapshot. */
export function saveDraft(sessionId: string, hostToken: string, draft: Draft): Promise<Snapshot> {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/draft`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${hostToken}` },
    body: JSON.stringify(draft),
  });
}

/**
 * Opens the bill (draft → open). `version` is the saved draft the host is looking at: the server
 * refuses with stale_draft if a later save replaced it.
 */
export function confirmSession(sessionId: string, hostToken: string, version: number): Promise<Snapshot> {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}/confirm`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ version }),
  });
}
