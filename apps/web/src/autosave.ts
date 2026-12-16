import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";

export type SaveStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "retrying" }
  /** The server refused for good (e.g. the bill is no longer a draft). No more saves. */
  | { kind: "refused"; code: string | undefined };

const DEBOUNCE_MS = 400;
const RETRY_MS = 3000;

/**
 * Saves `value` a moment after it stops changing. One request at a time, always the latest value,
 * so saves can't land out of order. `null` means "not saveable right now": nothing is sent.
 * Network and 5xx errors retry; a 4xx stops saving.
 */
export function useAutosave<T>(value: T | null, save: (value: T) => Promise<void>): SaveStatus {
  const json = value === null ? null : JSON.stringify(value);
  const [status, setStatus] = useState<SaveStatus>({ kind: "idle" });
  const latest = useRef(json);
  const saved = useRef(json); // What's on the server: the value loaded is already saved.
  const inFlight = useRef(false);
  const refused = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saveRef = useRef(save);
  saveRef.current = save;

  latest.current = json;

  const flush = useCallback(async (): Promise<void> => {
    const pending = latest.current;
    if (inFlight.current || refused.current || pending === null || pending === saved.current) return;
    clearTimeout(retryTimer.current);
    inFlight.current = true;
    setStatus({ kind: "saving" });
    try {
      await saveRef.current(JSON.parse(pending) as T);
      saved.current = pending;
      setStatus({ kind: "saved" });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        refused.current = true;
        setStatus({ kind: "refused", code: err.code });
      } else {
        setStatus({ kind: "retrying" });
        retryTimer.current = setTimeout(() => void flush(), RETRY_MS);
      }
      return;
    } finally {
      inFlight.current = false;
    }
    // Changed while that request was out: save again.
    if (latest.current !== saved.current) void flush();
  }, []);

  useEffect(() => {
    if (json === null || json === saved.current) return;
    const timer = setTimeout(() => void flush(), DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [json, flush]);

  // Warn before closing the tab with unsaved changes.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (latest.current !== saved.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      clearTimeout(retryTimer.current);
    };
  }, []);

  // A newer edit is waiting out the debounce: it isn't saved, whatever the last request did.
  if ((status.kind === "saved" || status.kind === "idle") && json !== null && json !== saved.current) {
    return { kind: "saving" };
  }
  return status;
}
