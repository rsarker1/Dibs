import { useCallback, useMemo, useReducer, useState } from "react";
import {
  checkDraft,
  confirmBlockers,
  formatCents,
  LIMITS,
  type CheckStatus,
  type ConfirmBlocker,
  type Draft,
  type LimitViolation,
} from "@dibs/split-math";
import { ApiError, confirmSession, saveDraft, type Snapshot } from "./api";
import { useAutosave, type SaveStatus } from "./autosave";
import { editorReducer, fromReceipt, previewDraft, type AmountField, type FieldId, type LineText } from "./draft-editor";

const TIP_PRESETS = ["15", "18", "20", "22"];

interface Props {
  snapshot: Snapshot;
  sessionId: string;
  hostToken: string;
  onConfirmed: (snapshot: Snapshot) => void;
}

/** The host's receipt review (spec §6.3): manual entry, live checks, autosave. */
export function DraftReview({ snapshot, sessionId, hostToken, onConfirmed }: Props) {
  const [state, dispatch] = useReducer(editorReducer, snapshot.receipt, fromReceipt);
  const { draft, invalid } = useMemo(() => previewDraft(state), [state]);
  const checks = useMemo(() => checkDraft(draft), [draft]);
  const errors = useMemo(() => fieldErrors(invalid, checks.violations, state.lines), [invalid, checks, state.lines]);

  const saveable = invalid.length === 0 && checks.violations.length === 0 ? draft : null;
  // The version of the draft on the server, which confirm names (stale_draft guards the rest).
  const [savedVersion, setSavedVersion] = useState(snapshot.version);
  const save = useCallback(async (value: Draft) => {
    setSavedVersion((await saveDraft(sessionId, hostToken, value)).version);
  }, [sessionId, hostToken]);
  const saveStatus = useAutosave(saveable, save);

  const host = snapshot.participants.find((p) => p.isHost);
  const lineCount = state.lines.length;

  return (
    <>
      <h1>Your bill</h1>
      <p className="meta">
        Hosted by {host?.displayName} · <span className="badge">Draft</span>{" "}
        <SaveNote status={saveStatus} invalid={invalid.length > 0} overLimit={checks.violations.length > 0} />
      </p>

      <section className="section">
        <h2>Items</h2>
        {lineCount === 0 && <p className="hint">No items yet. Add each line from the receipt.</p>}
        <div className="lines">
          {state.lines.map((line, index) => (
            <LineEditor
              key={line.key}
              line={line}
              n={index + 1}
              isFirst={index === 0}
              isLast={index === lineCount - 1}
              errors={errors}
              dispatch={dispatch}
            />
          ))}
        </div>
        <button
          type="button"
          className="button secondary"
          disabled={lineCount >= LIMITS.lines}
          onClick={() => {
            dispatch({ type: "addLine" });
          }}
        >
          Add item
        </button>
        <FieldError id="lines" errors={errors} />
        <FieldError id="units" errors={errors} />
      </section>

      <section className="section">
        <h2>From the receipt</h2>
        <div className="amounts">
          <AmountInput field="printedSubtotal" label="Printed subtotal" state={state} errors={errors} dispatch={dispatch} />
          <AmountInput field="tax" label="Tax" state={state} errors={errors} dispatch={dispatch} />
          <AmountInput field="service" label="Service charge" state={state} errors={errors} dispatch={dispatch} />
          <AmountInput field="printedTotal" label="Printed total" state={state} errors={errors} dispatch={dispatch} />
        </div>
      </section>

      <TipEditor state={state} errors={errors} dispatch={dispatch} />

      <section className="section">
        <h2>Checks</h2>
        <ul className="checks">
          <Check
            title="Items add up to the printed subtotal"
            status={checks.subtotalCheck}
            detail={subtotalDetail(draft, checks.itemSubtotalCents, checks.subtotalCheck)}
          />
          <Check
            title="Subtotal, tax and service add up to the printed total"
            status={checks.totalCheck}
            detail={totalDetail(draft, checks.totalCheck)}
          />
          <Check
            title="Unclear lines"
            status={checks.unreadableLines.length === 0 ? "pass" : "fail"}
            failLabel="Check"
            detail={
              checks.unreadableLines.length === 0
                ? "None"
                : `${String(checks.unreadableLines.length)} ${checks.unreadableLines.length === 1 ? "line" : "lines"} to check`
            }
          />
        </ul>
      </section>

      <section className="section">
        <dl className="totals">
          <dt>Items</dt>
          <dd>{money(checks.itemSubtotalCents)}</dd>
          <dt>Tax and service</dt>
          <dd>{money((draft.taxCents ?? 0) + (draft.serviceCents ?? 0))}</dd>
          <dt>Tip</dt>
          <dd>{money(checks.tipCents)}</dd>
          <dt className="grand">Total</dt>
          <dd className="grand">{money(checks.grandTotalCents)}</dd>
        </dl>
        <FieldError id="grandTotal" errors={errors} />
      </section>

      <ConfirmSection
        blockers={confirmBlockers(draft)}
        invalid={invalid.length > 0}
        saveStatus={saveStatus}
        confirm={async () => {
          onConfirmed(await confirmSession(sessionId, hostToken, savedVersion));
        }}
      />
    </>
  );
}

type Dispatch = React.Dispatch<Parameters<typeof editorReducer>[1]>;

function LineEditor({
  line,
  n,
  isFirst,
  isLast,
  errors,
  dispatch,
}: {
  line: LineText;
  n: number;
  isFirst: boolean;
  isLast: boolean;
  errors: Map<FieldId, string>;
  dispatch: Dispatch;
}) {
  const id = (field: string) => `line:${line.key}:${field}`;
  const hasError = ["name", "quantity", "total"].some((f) => errors.has(id(f)));
  const edit = (field: "name" | "quantity" | "total") => (e: React.ChangeEvent<HTMLInputElement>) => {
    dispatch({ type: "editLine", key: line.key, field, value: e.target.value });
  };
  const label = `Item ${String(n)}`;

  return (
    <fieldset aria-label={label} className={["line", line.unreadable && "unclear", hasError && "error"].filter(Boolean).join(" ")}>
      <input aria-label={`${label} name`} placeholder="Item name" value={line.name} onChange={edit("name")} />
      <FieldError id={id("name")} errors={errors} />
      <div className="line-amounts">
        <label className="qty">
          <span aria-hidden="true">Qty</span>
          <input
            aria-label={`${label} quantity`}
            inputMode="numeric"
            value={line.quantity}
            aria-invalid={errors.has(id("quantity"))}
            onChange={edit("quantity")}
          />
        </label>
        <label className="money">
          <span aria-hidden="true">$</span>
          <input
            aria-label={`${label} total`}
            inputMode="decimal"
            placeholder="0.00"
            value={line.total}
            aria-invalid={errors.has(id("total"))}
            onChange={edit("total")}
          />
        </label>
      </div>
      <FieldError id={id("quantity")} errors={errors} />
      <FieldError id={id("total")} errors={errors} />
      <div className="line-actions">
        <label className="toggle">
          <input
            type="checkbox"
            aria-label={`${label} unclear`}
            checked={line.unreadable}
            onChange={() => {
              dispatch({ type: "toggleUnreadable", key: line.key });
            }}
          />
          <span aria-hidden="true">Unclear</span>
        </label>
        <span className="spacer" />
        <IconButton label={`Move item ${String(n)} up`} disabled={isFirst} onClick={() => { dispatch({ type: "moveLine", key: line.key, by: -1 }); }}>↑</IconButton>
        <IconButton label={`Move item ${String(n)} down`} disabled={isLast} onClick={() => { dispatch({ type: "moveLine", key: line.key, by: 1 }); }}>↓</IconButton>
        {!isLast && (
          <IconButton label={`Merge item ${String(n)} with item ${String(n + 1)}`} onClick={() => { dispatch({ type: "mergeWithNext", key: line.key }); }}>
            Merge ↓
          </IconButton>
        )}
        <IconButton label={`Delete item ${String(n)}`} onClick={() => { dispatch({ type: "deleteLine", key: line.key }); }}>✕</IconButton>
      </div>
    </fieldset>
  );
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function AmountInput({
  field,
  label,
  state,
  errors,
  dispatch,
}: {
  field: AmountField;
  label: string;
  state: { [K in AmountField]: string };
  errors: Map<FieldId, string>;
  dispatch: Dispatch;
}) {
  return (
    <div className="field">
      <label className="money">
        <span className="field-label" aria-hidden="true">{label}</span>
        <span aria-hidden="true">$</span>
        <input
          aria-label={label}
          inputMode="decimal"
          placeholder="0.00"
          value={state[field]}
          aria-invalid={errors.has(field)}
          onChange={(e) => {
            dispatch({ type: "setAmount", field, value: e.target.value });
          }}
        />
      </label>
      <FieldError id={field} errors={errors} />
    </div>
  );
}

function TipEditor({ state, errors, dispatch }: { state: Parameters<typeof editorReducer>[0]; errors: Map<FieldId, string>; dispatch: Dispatch }) {
  const isPreset = state.tipMode === "percent" && TIP_PRESETS.includes(state.tipPercent);
  const [custom, setCustom] = useState(state.tipMode === "percent" && !isPreset && !["", "0"].includes(state.tipPercent));
  const showCustom = state.tipMode === "percent" && custom;

  return (
    <section className="section">
      <h2>Tip</h2>
      <p className="hint">On the item subtotal, before tax and service.</p>
      <div className="segmented" role="group" aria-label="Tip">
        {TIP_PRESETS.map((percent) => (
          <button
            key={percent}
            type="button"
            aria-pressed={!showCustom && state.tipMode === "percent" && state.tipPercent === percent}
            onClick={() => {
              setCustom(false);
              dispatch({ type: "setTipPercent", value: percent });
            }}
          >
            {percent}%
          </button>
        ))}
        <button
          type="button"
          aria-pressed={showCustom}
          onClick={() => {
            setCustom(true);
            dispatch({ type: "setTipMode", mode: "percent" });
          }}
        >
          Custom
        </button>
        <button
          type="button"
          aria-pressed={state.tipMode === "fixed"}
          onClick={() => {
            dispatch({ type: "setTipMode", mode: "fixed" });
          }}
        >
          Fixed amount
        </button>
      </div>
      {showCustom && (
        <label className="money">
          <input
            aria-label="Tip percent"
            inputMode="decimal"
            placeholder="18"
            value={state.tipPercent}
            aria-invalid={errors.has("tip")}
            onChange={(e) => {
              dispatch({ type: "setTipPercent", value: e.target.value });
            }}
          />
          <span aria-hidden="true">%</span>
        </label>
      )}
      {state.tipMode === "fixed" && (
        <label className="money">
          <span aria-hidden="true">$</span>
          <input
            aria-label="Tip amount"
            inputMode="decimal"
            placeholder="0.00"
            value={state.tipFixed}
            aria-invalid={errors.has("tip")}
            onChange={(e) => {
              dispatch({ type: "setTipFixed", value: e.target.value });
            }}
          />
        </label>
      )}
      <FieldError id="tip" errors={errors} />
    </section>
  );
}

function Check({ title, status, detail, failLabel = "Fail" }: { title: string; status: CheckStatus; detail: string; failLabel?: string }) {
  const titleId = `check-${title.replaceAll(/\W+/g, "-")}`;
  const word = status === "pass" ? "Pass" : status === "fail" ? failLabel : "Waiting";
  return (
    <li className={`check ${status}`} aria-labelledby={titleId}>
      <span className="check-status">{word}</span>
      <span>
        <span id={titleId} className="check-title">{title}</span>
        <span className="check-detail">{detail}</span>
      </span>
    </li>
  );
}

function ConfirmSection({
  blockers,
  invalid,
  saveStatus,
  confirm,
}: {
  blockers: ConfirmBlocker[];
  invalid: boolean;
  saveStatus: SaveStatus;
  confirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reasons = [
    ...(invalid ? ["Fix the highlighted fields."] : []),
    ...new Set(blockers.map(blockerText)),
    // Confirm must name the version on screen, so it waits for the save. A refused save says so above.
    ...(!invalid && (saveStatus.kind === "saving" || saveStatus.kind === "retrying") ? ["Saving your changes…"] : []),
  ];
  const ready = reasons.length === 0 && saveStatus.kind !== "refused" && !busy;

  return (
    <section className="section">
      <p className="hint">Once the bill is open, everyone can join and claim. You can still fix typos and set the tip.</p>
      <button
        type="button"
        className="button primary"
        disabled={!ready}
        onClick={() => {
          setBusy(true);
          setError(null);
          confirm().catch((err: unknown) => {
            setError(confirmErrorText(err));
            setBusy(false);
          });
        }}
      >
        Confirm and open the bill
      </button>
      {reasons.length > 0 && (
        <ul className="blockers">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {error !== null && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </section>
  );
}

function blockerText(blocker: ConfirmBlocker): string {
  switch (blocker.rule) {
    case "noLines":
      return "Add at least one item.";
    case "missingAmount":
      return `Item ${String(blocker.line + 1)} needs a total.`;
    case "zeroSubtotal":
      return `The items must add up to more than ${formatCents(0)}.`;
    case "subtotalCheck":
      return "The items must add up to the printed subtotal.";
    case "totalCheck":
      return "Subtotal, tax and service must add up to the printed total.";
    case "limit":
      return "Fix the fields over a limit.";
  }
}

function confirmErrorText(err: unknown): string {
  if (!(err instanceof ApiError)) return "Couldn't reach the server. Check your connection and try again.";
  switch (err.code) {
    case "confirm_blocked":
      return [...new Set(err.blockers.map(blockerText))].join(" ");
    case "stale_draft":
      return "Your latest changes were still saving. Try again.";
    case "wrong_status":
      return "This bill is no longer a draft. Reload to see it.";
    default:
      return "Couldn't open the bill. Try again.";
  }
}

function FieldError({ id, errors }: { id: FieldId; errors: Map<FieldId, string> }) {
  const message = errors.get(id);
  return message ? <p className="field-error">{message}</p> : null;
}

function SaveNote({ status, invalid, overLimit }: { status: SaveStatus; invalid: boolean; overLimit: boolean }) {
  if (status.kind === "refused") {
    return (
      <span role="alert" className="save-note bad">
        {status.code === "wrong_status"
          ? "This bill is no longer a draft, so changes can't be saved. Reload to see it."
          : "The server didn't accept these changes. Reload and try again."}
      </span>
    );
  }
  if (invalid) return <span className="save-note bad">Fix the highlighted fields to save.</span>;
  if (overLimit) return <span className="save-note bad">Over a limit: not saved.</span>;
  const text = { idle: "", saving: "Saving…", saved: "Saved", retrying: "Couldn't save. Retrying…" }[status.kind];
  return <span className="save-note" aria-live="polite">{text}</span>;
}

/** Every inline message, keyed by field. Parse errors win over limit errors on the same field. */
function fieldErrors(invalid: FieldId[], violations: LimitViolation[], lines: LineText[]): Map<FieldId, string> {
  const errors = new Map<FieldId, string>();
  const key = (line: number) => lines[line]?.key ?? "";
  for (const v of violations) {
    switch (v.limit) {
      case "lines":
        errors.set("lines", `Max ${String(LIMITS.lines)} items.`);
        break;
      case "units":
        errors.set("units", `Max ${String(LIMITS.units)} units across all items (add up the quantities).`);
        break;
      case "grandTotal":
        errors.set("grandTotal", `The bill can't be over ${formatCents(LIMITS.grandTotalCents)}.`);
        break;
      case "tipPercent":
        errors.set("tip", "Max 100%");
        break;
      case "quantity":
        errors.set(`line:${key(v.line)}:quantity`, `${String(LIMITS.quantityMin)}–${String(LIMITS.quantityMax)}`);
        break;
      case "lineTotal":
        errors.set(`line:${key(v.line)}:total`, `Max ${formatCents(LIMITS.lineTotalCents)}`);
        break;
      case "lineName":
        errors.set(`line:${key(v.line)}:name`, `Max ${String(LIMITS.lineNameChars)} characters`);
        break;
      case "printedAmount":
        errors.set(v.field, `Max ${formatCents(LIMITS.grandTotalCents)}`);
        break;
    }
  }
  for (const id of invalid) {
    errors.set(id, id.endsWith(":quantity") ? "Whole number" : id === "tip" ? "Not a valid tip" : "Not a valid amount");
  }
  return errors;
}

/** formatCents for computed totals, which are out of range only when a limit is already broken. */
const money = (cents: number) => (Number.isSafeInteger(cents) && cents >= 0 ? formatCents(cents) : "—");

const offBy = (a: number, b: number) => money(Math.abs(a - b));

function subtotalDetail(draft: Draft, items: number, status: CheckStatus): string {
  const printed = draft.printedSubtotalCents;
  if (printed === null) return "Enter the printed subtotal.";
  if (status === "incomplete") return "Needs a valid total on every item.";
  if (status === "pass") return money(items);
  return `Items ${money(items)}, printed ${money(printed)}: off by ${offBy(items, printed)}`;
}

function totalDetail(draft: Draft, status: CheckStatus): string {
  const { printedSubtotalCents: subtotal, printedTotalCents: total } = draft;
  if (subtotal === null || total === null) return "Enter the printed subtotal and total.";
  const sum = subtotal + (draft.taxCents ?? 0) + (draft.serviceCents ?? 0);
  if (status === "pass") return money(total);
  return `Adds up to ${money(sum)}, printed ${money(total)}: off by ${offBy(sum, total)}`;
}
