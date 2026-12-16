// What this browser knows about a session, keyed by its join token (the id in the page URL).

export interface HostCredentials {
  hostToken: string;
  sessionId?: string;
}

const key = (joinToken: string) => `dibs:session:${joinToken}`;

export function loadHostCredentials(joinToken: string): HostCredentials | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(joinToken)) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { hostToken, sessionId } = value as Record<string, unknown>;
    if (typeof hostToken !== "string") return null;
    return typeof sessionId === "string" ? { hostToken, sessionId } : { hostToken };
  } catch {
    return null;
  }
}

export function saveHostCredentials(joinToken: string, credentials: HostCredentials): void {
  localStorage.setItem(key(joinToken), JSON.stringify(credentials));
}

/**
 * A host link is /s/{joinToken}#host={hostToken}. Saves the token for this session, then removes
 * the fragment from the address bar so a host who copies the URL to share it doesn't hand out
 * host rights.
 */
export function adoptHostTokenFromFragment(joinToken: string): void {
  const hostToken = new URLSearchParams(window.location.hash.slice(1)).get("host");
  if (!hostToken) return;

  const existing = loadHostCredentials(joinToken);
  saveHostCredentials(
    joinToken,
    existing?.hostToken === hostToken && existing.sessionId ? existing : { hostToken },
  );
  history.replaceState(history.state, "", window.location.pathname + window.location.search);
}
