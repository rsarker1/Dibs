import type { ConfirmBlocker, Draft, DraftLine, LimitViolation, Tip } from "@dibs/split-math";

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

export interface Snapshot {
  sessionId: string;
  status: "draft" | "open" | "locked";
  version: number;
  participants: SnapshotParticipant[];
  receipt: Receipt;
  units: SnapshotUnit[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly violations: LimitViolation[] = [],
    readonly blockers: ConfirmBlocker[] = [],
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
    };
    throw new ApiError(res.status, body.error, body.violations, body.blockers);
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

export async function lookupSessionId(joinToken: string, signal?: AbortSignal): Promise<string> {
  const { sessionId } = await request<{ sessionId: string }>(
    `/api/join/${encodeURIComponent(joinToken)}`,
    signal ? { signal } : {},
  );
  return sessionId;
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
