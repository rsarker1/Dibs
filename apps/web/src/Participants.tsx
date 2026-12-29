import { useState, type SyntheticEvent } from "react";
import { ApiError, renameSelf, type Snapshot } from "./api";
import { isValidName, participantLabel } from "./names";

interface Props {
  snapshot: Snapshot;
  sessionId: string;
  token: string;
  /** The viewer's own participant row. */
  selfId: string;
  onSnapshot: (snapshot: Snapshot) => void;
}

/** Who's at the table, with a rename for your own row (spec §6.4, D23). */
export function Participants({ snapshot, sessionId, token, selfId, onSnapshot }: Props) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const self = snapshot.participants.find((p) => p.id === selfId);

  async function onSubmit(event: SyntheticEvent) {
    event.preventDefault();
    if (!isValidName(name) || pending) return;
    setPending(true);
    setError(null);
    try {
      const { snapshot: next } = await renameSelf(sessionId, token, name.trim());
      onSnapshot(next);
      setEditing(false);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "wrong_status"
          ? "The bill is locked now, so names can't change."
          : "Couldn't change your name. Check your connection and try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="section">
      <h2 id="whos-here">Who's here</h2>
      <ul className="people" aria-labelledby="whos-here">
        {snapshot.participants.map((p) => (
          <li key={p.id}>
            {participantLabel(p)}
            {p.isHost && <> <span className="badge">Host</span></>}
            {p.id === selfId && <span className="meta"> (you)</span>}
          </li>
        ))}
      </ul>

      {self && !editing && (
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            setName(self.displayName);
            setError(null);
            setEditing(true);
          }}
        >
          Change your name
        </button>
      )}
      {editing && (
        <form className="stack" onSubmit={(e) => void onSubmit(e)}>
          <label className="field">
            <span>New name</span>
            <input
              name="displayName"
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          {name.trim() !== "" && !isValidName(name) && <p className="hint">Keep it to 30 characters.</p>}
          <div className="copy-row">
            <button type="submit" className="button primary" disabled={!isValidName(name) || pending}>
              {pending ? "Saving…" : "Save name"}
            </button>
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
