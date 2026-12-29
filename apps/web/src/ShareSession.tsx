import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { encode } from "uqr";

interface Props {
  joinToken: string;
  hostToken: string;
  /** Right after confirming: ask the host to save their link first (D24). */
  askToSaveHostLink: boolean;
  /** Shown below the invite, not on the host link step. */
  children?: ReactNode;
}

/** After confirm (spec §6.3): "Save your host link", then the join QR code and link. */
export function ShareSession({ joinToken, hostToken, askToSaveHostLink, children }: Props) {
  const [step, setStep] = useState<"host-link" | "invite">(askToSaveHostLink ? "host-link" : "invite");
  const joinUrl = `${window.location.origin}/s/${joinToken}`;

  if (step === "host-link") {
    return (
      <>
        <h1>Save your host link</h1>
        <p>
          It's the only way back into host mode on another device or browser. There's no account to
          recover it from, so keep it somewhere you'll find it, such as a note to yourself.
        </p>
        <CopyField label="Host link" value={`${joinUrl}#host=${hostToken}`} />
        <p className="hint">Don't share it: anyone with this link can edit the bill.</p>
        <button
          type="button"
          className="button primary"
          onClick={() => {
            setStep("invite");
          }}
        >
          I've saved it
        </button>
      </>
    );
  }

  return (
    <>
      <h1>Invite the table</h1>
      <p>Everyone scans this, or opens the link, to claim what they had.</p>
      <QrCode value={joinUrl} />
      <CopyField label="Join link" value={joinUrl} />
      {children}
    </>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");

  const copy = async () => {
    try {
      // Absent on insecure origins (plain http on a LAN IP) and some in-app browsers.
      await navigator.clipboard.writeText(value);
      setNote("Copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      setNote("Select the link and copy it");
    }
  };

  return (
    <div className="copy-field">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="copy-row">
        <input
          id={id}
          ref={field}
          readOnly
          value={value}
          onFocus={(e) => {
            e.target.select();
          }}
        />
        <button type="button" className="button secondary" onClick={() => void copy()}>
          Copy <span className="visually-hidden">{label.toLowerCase()}</span>
        </button>
      </div>
      <p className="save-note" aria-live="polite">
        {note}
      </p>
    </div>
  );
}

/** Dark modules as one SVG path, with the 4-module quiet zone the QR spec requires. */
function QrCode({ value }: { value: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(value, { ecc: "M" });
    const d = qr.data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${String(x)} ${String(y)}h1v1h-1z`] : [])));
    return { size: qr.size, path: d.join("") };
  }, [value]);

  return (
    <svg
      className="qr"
      role="img"
      aria-label={`QR code for ${value}`}
      viewBox={`-4 -4 ${String(size + 8)} ${String(size + 8)}`}
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
