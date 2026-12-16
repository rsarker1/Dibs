import { useEffect, useState } from "react";
import { fetchHealth, type Health } from "./api";

type State = { kind: "loading" } | { kind: "ok"; health: Health } | { kind: "error"; message: string };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((health) => {
        setState({ kind: "ok", health });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      controller.abort();
    };
  }, []);

  return (
    <main className="page">
      <h1>Dibs</h1>
      {state.kind === "loading" && <p>Checking the server…</p>}
      {state.kind === "error" && <p role="alert">Can't reach the server: {state.message}</p>}
      {state.kind === "ok" && (
        <dl className="health">
          <dt>API</dt>
          <dd>{state.health.status}</dd>
          <dt>Postgres</dt>
          <dd>{state.health.database.serverVersion}</dd>
          <dt>Migration</dt>
          <dd>{state.health.database.latestMigration ?? "none"}</dd>
        </dl>
      )}
    </main>
  );
}
