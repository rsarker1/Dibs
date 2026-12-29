import { useState, type ReactNode } from "react";
import { formatCents } from "@dibs/split-math";
import { ApiError, sendAction, type Snapshot } from "./api";
import { applyPending, currentSplit, initials, unitRows, type ClaimAction, type UnitRow } from "./claim-board";
import { participantLabel } from "./names";

interface Props {
  snapshot: Snapshot;
  sessionId: string;
  token: string;
  /** The viewer's own participant row: taps claim for them. */
  selfId: string;
  onSnapshot: (snapshot: Snapshot) => void;
  /** Shown below the items, above the sticky footer, so the footer stays last on the page. */
  children?: ReactNode;
}

/**
 * The open bill (spec §6.5): one row per unit to tap, and a footer with your running total and
 * what's still unclaimed. A tap shows at once; the server's snapshot then replaces it (D12).
 */
export function ClaimBoard({ snapshot, sessionId, token, selfId, onSnapshot, children }: Props) {
  const [pending, setPending] = useState<ClaimAction[]>([]);
  const [error, setError] = useState<string | null>(null);

  const claims = applyPending(snapshot.claims, pending);
  const split = currentSplit(snapshot, pending);
  const rows = unitRows(snapshot, claims, selfId);
  const yourTotal = split?.participants.find((p) => p.participantId === selfId)?.totalCents ?? 0;

  async function tap(row: UnitRow) {
    // Explicit claim or unclaim, from what you see now: never a toggle (D10).
    const action: ClaimAction = {
      actionId: crypto.randomUUID(),
      type: row.mine ? "unclaim" : "claim",
      unitId: row.unitId,
      participantId: selfId,
    };
    setPending((p) => [...p, action]);
    setError(null);
    try {
      const { snapshot: next } = await sendAction(sessionId, token, action.actionId, {
        type: action.type,
        unitId: action.unitId,
      });
      onSnapshot(next);
    } catch (err) {
      // Retrying with the same actionId comes with the client resilience work (#11).
      setError(
        err instanceof ApiError && err.code === "wrong_status"
          ? "The bill is locked now, so claims can't change."
          : "Couldn't save that tap. Check your connection and tap again.",
      );
    } finally {
      setPending((p) => p.filter((a) => a.actionId !== action.actionId));
    }
  }

  return (
    <>
      <section className="section">
        <h2 id="items">Tap what you had</h2>
        <ul className="units" aria-labelledby="items">
          {rows.map((row) => (
            <li key={row.unitId}>
              <button
                type="button"
                className="unit"
                aria-pressed={row.mine}
                onClick={() => {
                  void tap(row);
                }}
              >
                <span className="unit-name">{row.label}</span>
                <span className="unit-price">{formatCents(row.amountCents)}</span>
                <span className="unit-claimers">
                  {row.claimers.map((p) => (
                    <span key={p.id} className={p.id === selfId ? "avatar self" : "avatar"} aria-hidden="true">
                      {initials(p)}
                    </span>
                  ))}
                  <span className="visually-hidden">{claimedBy(row, selfId)}</span>
                </span>
                {/* A fraction of the exact price, never a rounded amount (D25). */}
                {row.claimers.length > 1 && (
                  <span className="unit-shared">Split {String(row.claimers.length)} ways</span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {error && <p role="alert">{error}</p>}
      </section>
      {children}

      <footer className="claim-footer">
        <dl>
          <div>
            <dt>Your total</dt>
            <dd data-testid="your-total">{formatCents(yourTotal)}</dd>
          </div>
          <div>
            <dt>Unclaimed</dt>
            <dd data-testid="unclaimed">{formatCents(split?.unclaimedCents ?? 0)}</dd>
          </div>
        </dl>
      </footer>
    </>
  );
}

function claimedBy(row: UnitRow, selfId: string): string {
  if (row.claimers.length === 0) return "Nobody yet";
  const names = row.claimers.map((p) => (p.id === selfId ? "you" : participantLabel(p)));
  return `Claimed by ${names.join(", ")}`;
}
