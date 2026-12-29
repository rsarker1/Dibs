// What this browser knows about a session, keyed by its join token (the id in the page URL).
// A browser is the host or one guest of a session, never both: a host link replaces a guest's
// saved token.

export interface HostCredentials {
  hostToken: string;
  sessionId?: string;
}

export interface GuestCredentials {
  participantToken: string;
  participantId: string;
  sessionId: string;
}

export type Credentials = HostCredentials | GuestCredentials;

export const isHost = (credentials: Credentials): credentials is HostCredentials => "hostToken" in credentials;

const key = (joinToken: string) => `dibs:session:${joinToken}`;

export function loadCredentials(joinToken: string): Credentials | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(joinToken)) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { hostToken, sessionId, participantToken, participantId } = value as Record<string, unknown>;
    if (typeof hostToken === "string") {
      return typeof sessionId === "string" ? { hostToken, sessionId } : { hostToken };
    }
    if (typeof participantToken === "string" && typeof participantId === "string" && typeof sessionId === "string") {
      return { participantToken, participantId, sessionId };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCredentials(joinToken: string, credentials: Credentials): void {
  localStorage.setItem(key(joinToken), JSON.stringify(credentials));
}

export function forgetCredentials(joinToken: string): void {
  localStorage.removeItem(key(joinToken));
}

/**
 * A host link is /s/{joinToken}#host={hostToken}. Saves the token for this session, then removes
 * the fragment from the address bar so a host who copies the URL to share it doesn't hand out
 * host rights.
 */
export function adoptHostTokenFromFragment(joinToken: string): void {
  const hostToken = new URLSearchParams(window.location.hash.slice(1)).get("host");
  if (!hostToken) return;

  const existing = loadCredentials(joinToken);
  saveCredentials(
    joinToken,
    existing && isHost(existing) && existing.hostToken === hostToken && existing.sessionId ? existing : { hostToken },
  );
  history.replaceState(history.state, "", window.location.pathname + window.location.search);
}
