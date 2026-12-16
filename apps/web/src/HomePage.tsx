import { useState, type SyntheticEvent } from "react";
import { createSession } from "./api";
import { saveHostCredentials } from "./credentials";
import { navigate } from "./router";

/** Spec §4.3: 1–30 characters after trimming, counted as the server counts them. */
function isValidName(name: string): boolean {
  const length = Array.from(name.trim()).length;
  return length >= 1 && length <= 30;
}

export function HomePage() {
  const [step, setStep] = useState<"start" | "name">("start");
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: SyntheticEvent) {
    event.preventDefault();
    if (!isValidName(name) || pending) return;
    setPending(true);
    setError(null);
    try {
      const { sessionId, joinToken, hostToken } = await createSession(name.trim());
      saveHostCredentials(joinToken, { hostToken, sessionId });
      navigate(`/s/${joinToken}`);
    } catch {
      setError("Couldn't start the bill. Check your connection and try again.");
      setPending(false);
    }
  }

  return (
    <main className="page">
      <h1 className="brand">Dibs</h1>
      <p className="lede">Split the bill to the cent. Everyone taps what they had.</p>

      {step === "start" ? (
        <button
          type="button"
          className="button primary"
          onClick={() => {
            setStep("name");
          }}
        >
          New bill
        </button>
      ) : (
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
            {pending ? "Starting…" : "Start bill"}
          </button>
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </main>
  );
}
