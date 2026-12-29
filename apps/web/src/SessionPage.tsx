import { useEffect, useState, type Dispatch, type SetStateAction, type SyntheticEvent } from "react";
import { ApiError, fetchSnapshot, joinSession, lookupSession, type Snapshot } from "./api";
import { ClaimBoard } from "./ClaimBoard";
import { DraftReview } from "./DraftReview";
import { Participants } from "./Participants";
import { ShareSession } from "./ShareSession";
import {
  adoptHostTokenFromFragment,
  forgetCredentials,
  isHost,
  loadCredentials,
  saveCredentials,
} from "./credentials";
import { isValidName } from "./names";

type Viewer = { role: "host"; token: string } | { role: "guest"; token: string; participantId: string };

type State =
  | { kind: "loading" }
  // No credentials in this browser: what a guest sees, by the bill's status.
  | { kind: "join"; sessionId: string }
  | { kind: "waiting" }
  | { kind: "closed" }
  | { kind: "not-found" }
  | { kind: "rejected" }
  | { kind: "error" }
  | { kind: "ready"; snapshot: Snapshot; sessionId: string; viewer: Viewer; justConfirmed: boolean };

/** Without credentials, the page a visitor gets depends only on the bill's status (spec §6.4). */
function visitorState(sessionId: string, status: Snapshot["status"]): State {
  if (status === "open") return { kind: "join", sessionId };
  return status === "draft" ? { kind: "waiting" } : { kind: "closed" };
}

export function SessionPage({ joinToken }: { joinToken: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  // Bumped to load again: a host link opened in this tab (a hash-only change, so no reload),
  // "Check again", or a guest who just joined.
  const [reloads, setReloads] = useState(0);
  const reload = () => {
    setReloads((n) => n + 1);
  };

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash.includes("host=")) setReloads((n) => n + 1);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    adoptHostTokenFromFragment(joinToken);
    const credentials = loadCredentials(joinToken);

    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      if (credentials && isHost(credentials)) {
        let { sessionId } = credentials;
        if (sessionId === undefined) {
          sessionId = (await lookupSession(joinToken, signal)).sessionId;
          saveCredentials(joinToken, { ...credentials, sessionId });
        }
        const snapshot = await fetchSnapshot(sessionId, credentials.hostToken, signal);
        const viewer: Viewer = { role: "host", token: credentials.hostToken };
        setState({ kind: "ready", snapshot, sessionId, viewer, justConfirmed: false });
        return;
      }

      if (credentials) {
        const { sessionId, participantToken, participantId } = credentials;
        try {
          const snapshot = await fetchSnapshot(sessionId, participantToken, signal);
          const viewer: Viewer = { role: "guest", token: participantToken, participantId };
          setState({ kind: "ready", snapshot, sessionId, viewer, justConfirmed: false });
          return;
        } catch (err) {
          // The token no longer admits this browser (the host removed them, or the bill was
          // recreated): forget it and offer to join again.
          if (!(err instanceof ApiError && err.status === 401)) throw err;
          forgetCredentials(joinToken);
        }
      }

      const { sessionId, status } = await lookupSession(joinToken, signal);
      setState(visitorState(sessionId, status));
    })().catch((err: unknown) => {
      if (signal.aborted) return;
      if (err instanceof ApiError && err.status === 404) setState({ kind: "not-found" });
      else if (err instanceof ApiError && err.status === 401) setState({ kind: "rejected" });
      else setState({ kind: "error" });
    });
    return () => {
      controller.abort();
    };
  }, [joinToken, reloads]);

  return (
    <main className="page">
      <p className="brand small">Dibs</p>
      {state.kind === "loading" && <p>Loading the bill…</p>}
      {state.kind === "join" && (
        <JoinForm
          sessionId={state.sessionId}
          joinToken={joinToken}
          onJoined={reload}
          onRefused={(status) => {
            setState(visitorState(state.sessionId, status));
          }}
        />
      )}
      {state.kind === "waiting" && <Waiting onCheckAgain={reload} />}
      {state.kind === "closed" && <p>This bill is locked, so nobody can join now.</p>}
      {state.kind === "not-found" && <p role="alert">This bill doesn't exist. It may have expired.</p>}
      {state.kind === "rejected" && (
        <p role="alert">This host link isn't valid for this bill. Open the host link you saved.</p>
      )}
      {state.kind === "error" && <p role="alert">Can't reach the server. Check your connection and reload.</p>}
      {state.kind === "ready" && <Ready state={state} joinToken={joinToken} setState={setState} onCheckAgain={reload} />}
    </main>
  );
}

function Ready({
  state,
  joinToken,
  setState,
  onCheckAgain,
}: {
  state: Extract<State, { kind: "ready" }>;
  joinToken: string;
  setState: Dispatch<SetStateAction<State>>;
  onCheckAgain: () => void;
}) {
  const { snapshot, sessionId, viewer } = state;
  const selfId =
    viewer.role === "guest" ? viewer.participantId : (snapshot.participants.find((p) => p.isHost)?.id ?? "");
  // Responses to overlapping taps can arrive out of order: keep whichever snapshot is newest.
  const onSnapshot = (next: Snapshot) => {
    setState((current) =>
      current.kind === "ready" && next.version > current.snapshot.version ? { ...current, snapshot: next } : current,
    );
  };
  const participants = (
    <Participants snapshot={snapshot} sessionId={sessionId} token={viewer.token} selfId={selfId} onSnapshot={onSnapshot} />
  );
  const claimBoard = (
    <ClaimBoard snapshot={snapshot} sessionId={sessionId} token={viewer.token} selfId={selfId} onSnapshot={onSnapshot}>
      {participants}
    </ClaimBoard>
  );

  if (snapshot.status === "locked") return <p>This bill is locked.</p>;

  if (viewer.role === "guest") {
    // A guest can only have joined an open bill, and unlocking returns to open, so a draft here
    // means something odd happened; treat it as not ready yet.
    if (snapshot.status === "draft") return <Waiting onCheckAgain={onCheckAgain} />;
    return (
      <>
        <h1>You're in</h1>
        {claimBoard}
      </>
    );
  }

  if (snapshot.status === "draft") {
    return (
      <DraftReview
        snapshot={snapshot}
        sessionId={sessionId}
        hostToken={viewer.token}
        onConfirmed={(next) => {
          setState({ ...state, snapshot: next, justConfirmed: true });
        }}
      />
    );
  }
  // The invite stays on top while people are still arriving; the host claims below it.
  return (
    <ShareSession joinToken={joinToken} hostToken={viewer.token} askToSaveHostLink={state.justConfirmed}>
      {claimBoard}
    </ShareSession>
  );
}

function Waiting({ onCheckAgain }: { onCheckAgain: () => void }) {
  return (
    <>
      <p>The host is still setting up. Check again when they say the bill is ready.</p>
      <button type="button" className="button secondary" onClick={onCheckAgain}>
        Check again
      </button>
    </>
  );
}

interface JoinFormProps {
  sessionId: string;
  joinToken: string;
  onJoined: () => void;
  /** The bill stopped being open between loading the page and tapping Join. */
  onRefused: (status: Snapshot["status"]) => void;
}

function JoinForm({ sessionId, joinToken, onJoined, onRefused }: JoinFormProps) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: SyntheticEvent) {
    event.preventDefault();
    if (!isValidName(name) || pending) return;
    setPending(true);
    setError(null);
    try {
      const { participantId, participantToken } = await joinSession(sessionId, joinToken, name.trim());
      saveCredentials(joinToken, { participantToken, participantId, sessionId });
      onJoined();
    } catch (err) {
      setPending(false);
      if (err instanceof ApiError && err.code === "wrong_status") {
        onRefused(err.sessionStatus ?? "locked");
      } else if (err instanceof ApiError && err.code === "limit_exceeded") {
        setError("This bill is full: it already has 30 people.");
      } else {
        setError("Couldn't join. Check your connection and try again.");
      }
    }
  }

  return (
    <>
      <h1>Join the bill</h1>
      <p className="lede">Enter your name, then tap what you had.</p>
      <form className="stack" onSubmit={(e) => void onSubmit(e)}>
        <label className="field">
          <span>Your name</span>
          <input
            name="displayName"
            autoComplete="given-name"
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        {name.trim() !== "" && !isValidName(name) && <p className="hint">Keep it to 30 characters.</p>}
        <button type="submit" className="button primary" disabled={!isValidName(name) || pending}>
          {pending ? "Joining…" : "Join"}
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </>
  );
}
