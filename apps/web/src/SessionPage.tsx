import { useEffect, useState } from "react";
import { ApiError, fetchSnapshot, lookupSessionId, type Snapshot } from "./api";
import { DraftReview } from "./DraftReview";
import { ShareSession } from "./ShareSession";
import { adoptHostTokenFromFragment, loadHostCredentials, saveHostCredentials } from "./credentials";

type State =
  | { kind: "loading" }
  | { kind: "no-token" }
  | { kind: "not-found" }
  | { kind: "rejected" }
  | { kind: "error" }
  | { kind: "ready"; snapshot: Snapshot; sessionId: string; hostToken: string; justConfirmed: boolean };

export function SessionPage({ joinToken }: { joinToken: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  // Opening a host link in a tab already on this bill only changes the hash: no reload, so
  // reload ourselves.
  const [hostLinkOpened, setHostLinkOpened] = useState(0);

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash.includes("host=")) setHostLinkOpened((n) => n + 1);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    adoptHostTokenFromFragment(joinToken);
    const credentials = loadHostCredentials(joinToken);
    if (!credentials) {
      setState({ kind: "no-token" });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      let { sessionId } = credentials;
      if (sessionId === undefined) {
        sessionId = await lookupSessionId(joinToken, signal);
        saveHostCredentials(joinToken, { ...credentials, sessionId });
      }
      const snapshot = await fetchSnapshot(sessionId, credentials.hostToken, signal);
      setState({ kind: "ready", snapshot, sessionId, hostToken: credentials.hostToken, justConfirmed: false });
    })().catch((err: unknown) => {
      if (signal.aborted) return;
      if (err instanceof ApiError && err.status === 404) setState({ kind: "not-found" });
      else if (err instanceof ApiError && err.status === 401) setState({ kind: "rejected" });
      else setState({ kind: "error" });
    });
    return () => {
      controller.abort();
    };
  }, [joinToken, hostLinkOpened]);

  return (
    <main className="page">
      <p className="brand small">Dibs</p>
      {state.kind === "loading" && <p>Loading the bill…</p>}
      {state.kind === "no-token" && (
        // Guests joining by link arrives with #7.
        <p>Joining a bill isn't ready yet. Ask the host to add you.</p>
      )}
      {state.kind === "not-found" && <p role="alert">This bill doesn't exist. It may have expired.</p>}
      {state.kind === "rejected" && (
        <p role="alert">This host link isn't valid for this bill. Open the host link you saved.</p>
      )}
      {state.kind === "error" && <p role="alert">Can't reach the server. Check your connection and reload.</p>}
      {state.kind === "ready" && state.snapshot.status === "draft" && (
        <DraftReview
          snapshot={state.snapshot}
          sessionId={state.sessionId}
          hostToken={state.hostToken}
          onConfirmed={(snapshot) => {
            setState({ ...state, snapshot, justConfirmed: true });
          }}
        />
      )}
      {state.kind === "ready" && state.snapshot.status === "open" && (
        // Until the open view (#8) exists, an open bill shows the invite.
        <ShareSession joinToken={joinToken} hostToken={state.hostToken} askToSaveHostLink={state.justConfirmed} />
      )}
      {state.kind === "ready" && state.snapshot.status === "locked" && <p>This bill is locked.</p>}
    </main>
  );
}
