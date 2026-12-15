import QRCode from "qrcode";
import { useEffect, useMemo, useRef } from "react";
import "./Code.css";

type Props = { url: string; title: string; body: string; close: string; onClose: () => void };

const QUIET = 3;

/** A money link as a code to scan, alone on the screen so a camera across the room can read it. */
export function Code({ url, title, body, close, onClose }: Props) {
  const shut = useRef<HTMLButtonElement>(null);
  const code = useMemo(() => {
    const { modules } = QRCode.create(url, { errorCorrectionLevel: "M" });
    let d = "";
    for (let y = 0; y < modules.size; y++) for (let x = 0; x < modules.size; x++) if (modules.data[y * modules.size + x]) d += `M${x} ${y}h1v1h-1z`;
    return { size: modules.size, d };
  }, [url]);

  useEffect(() => {
    shut.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const box = `${-QUIET} ${-QUIET} ${code.size + QUIET * 2} ${code.size + QUIET * 2}`;
  return (
    <div className="code" role="dialog" aria-modal="true" aria-label={title}>
      <button ref={shut} type="button" className="text-btn code-shut" onClick={onClose}>
        {close}
      </button>
      <h2 className="display code-title">{title}</h2>
      <div className="code-card">
        <svg viewBox={box} shapeRendering="crispEdges" aria-hidden>
          <path d={code.d} />
        </svg>
      </div>
      <p className="code-body">{body}</p>
    </div>
  );
}
