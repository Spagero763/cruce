import { memo, useId, useMemo, useRef, useState } from "react";
import { die, LOBES, rosette, type Cut } from "../lib/guilloche";
import { gsap, lite, prefersReducedMotion, useGSAP } from "../lib/motion";
import { CurrencyMark } from "./CurrencyMark";
import { Rolling } from "./Rolling";
import "./Note.css";

const FRONT = { cx: 476, cy: 174, r: 168 };
const BACK = { cx: 318, cy: 174, r: 236 };
const lobesOf = (code: string) => LOBES[code] ?? 11;

export type NoteTone = "waiting" | "moving" | "landed" | "problem";

interface Props {
  /** Fixes the engraving. Sender and receiver pass the same one, so they hold the same note. */
  seed: string;
  /** The currency it is struck in. Changing it re-cuts the rosette. */
  code: string;
  amount: string;
  label: string;
  denom: string;
  sub?: string | null;
  serial: string;
  name?: string | null;
  signedLabel: string;
  signed?: boolean;
  until?: string | null;
  face?: "front" | "back";
  tone?: NoteTone;
  /** How much of the engraving is inked, 0 to 1. Collecting a note strikes it stage by stage. */
  inked?: number;
  stamp?: string | null;
  back: { eyebrow: string; title: string; words?: string | null; hint?: string | null };
  onOpen?: () => void;
}

/**
 * A banknote that hasn't decided its currency. One side is sealed and says who it is from; the
 * other carries the amount, engraved with a rosette that is re-cut for whichever money it pays.
 */
export const Note = memo(function Note({ seed, code, amount, label, denom, sub, serial, name, signedLabel, signed = true, until, face = "front", tone = "waiting", inked = 1, stamp, back, onOpen }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const cut = useRef<Cut>({ lobes: lobesOf(code), depth: 1, turn: 0 });
  const first = useRef({ code: true, face: true });
  const [mark, setMark] = useState(code);
  const ringId = `bn${useId().replace(/[^\w-]/g, "")}`;
  const d = useMemo(() => die(seed), [seed]);

  // Drawn by React once per die; a re-cut then moves the same paths by hand, frame by frame.
  const paths = useMemo(() => ({ front: rosette(d, cut.current, FRONT.cx, FRONT.cy, FRONT.r), back: rosette(d, cut.current, BACK.cx, BACK.cy, BACK.r) }), [d]);

  const { contextSafe } = useGSAP({ scope: root });

  useGSAP(
    () => {
      const el = root.current!;
      const draw = () => {
        const f = rosette(d, cut.current, FRONT.cx, FRONT.cy, FRONT.r);
        const b = rosette(d, cut.current, BACK.cx, BACK.cy, BACK.r);
        el.querySelectorAll(".bn-front .bn-ring").forEach((p, i) => p.setAttribute("d", f[i]));
        el.querySelectorAll(".bn-back .bn-ring").forEach((p, i) => p.setAttribute("d", b[i]));
      };
      if (first.current.code) {
        first.current.code = false;
        return;
      }
      if (prefersReducedMotion()) {
        cut.current.lobes = lobesOf(code);
        draw();
        setMark(code);
        return;
      }
      // The pattern relaxes into plain rings, takes its new number of lobes, and is pressed in again.
      const medal = el.querySelector(".bn-medal");
      gsap
        .timeline({ onUpdate: draw })
        .to(cut.current, { depth: 0, duration: 0.3, ease: "power2.in" }, 0)
        .to(medal, { scale: 0.55, duration: 0.3, ease: "power2.in", svgOrigin: `${FRONT.cx} ${FRONT.cy}` }, 0)
        .add(() => {
          cut.current.lobes = lobesOf(code);
          setMark(code);
        })
        .to(cut.current, { depth: 1, duration: 0.8, ease: "press" })
        .to(medal, { scale: 1, duration: 0.7, ease: "press", svgOrigin: `${FRONT.cx} ${FRONT.cy}` }, "<")
        .to(cut.current, { turn: `+=${Math.PI / lobesOf(code)}`, duration: 1.1, ease: "power2.inOut" }, 0);
    },
    { scope: root, dependencies: [code, d] },
  );

  useGSAP(
    () => {
      const card = root.current!.querySelector(".bn");
      const to = face === "back" ? 180 : 0;
      if (first.current.face || prefersReducedMotion()) {
        first.current.face = false;
        gsap.set(card, { rotateY: to });
        return;
      }
      gsap
        .timeline()
        .to(card, { rotateY: to, duration: 1, ease: "power3.inOut" }, 0)
        .to(card, { scale: 1.06, y: -10, duration: 0.5, ease: "power2.out" }, 0)
        .to(card, { scale: 1, y: 0, duration: 0.55, ease: "power2.inOut" }, 0.5);
    },
    { scope: root, dependencies: [face] },
  );

  // A note held under the pointer leans toward it. Only where there is a pointer to lean to.
  useGSAP(
    () => {
      const el = root.current!;
      if (lite() || window.matchMedia("(hover: none)").matches) return;
      const tilt = el.querySelector(".bn-tilt");
      const rx = gsap.quickTo(tilt, "rotateX", { duration: 0.6, ease: "hold" });
      const ry = gsap.quickTo(tilt, "rotateY", { duration: 0.6, ease: "hold" });
      const move = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        rx(((e.clientY - r.top) / r.height - 0.5) * -9);
        ry(((e.clientX - r.left) / r.width - 0.5) * 11);
      };
      const leave = () => {
        rx(0);
        ry(0);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerleave", leave);
      return () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerleave", leave);
      };
    },
    { scope: root },
  );

  const press = contextSafe(() => {
    if (!prefersReducedMotion()) gsap.fromTo(root.current!.querySelector(".bn"), { scale: 0.97 }, { scale: 1, duration: 0.5, ease: "press" });
    onOpen?.();
  });

  const micro = `CRUCE · ${serial} · CELO · `.repeat(6);
  const rim = FRONT.r * 0.992;

  return (
    <div ref={root} className="bn-stage" data-tone={tone} style={{ "--inked": inked } as never}>
      <div className="bn-tilt">
        <div className="bn">
          <div className="bn-face bn-front" aria-hidden={face === "back"}>
            <svg className="bn-art" viewBox="0 0 600 348" preserveAspectRatio="xMidYMid slice" aria-hidden>
              <defs>
                <path id={ringId} d={`M${FRONT.cx - rim} ${FRONT.cy}a${rim} ${rim} 0 1 1 ${rim * 2} 0a${rim} ${rim} 0 1 1 ${-rim * 2} 0`} />
              </defs>
              {paths.front.map((p, i) => (
                <path key={i} className={`bn-ring bn-ring--${i < 6 ? "a" : i < 11 ? "b" : "c"}`} d={p} pathLength={1} style={{ "--i": i } as never} />
              ))}
              <text className="bn-micro">
                <textPath href={`#${ringId}`} textLength={Math.floor(rim * Math.PI * 2 - 4)} lengthAdjust="spacing">
                  {micro}
                </textPath>
              </text>
              <g className="bn-medal">
                <circle cx={FRONT.cx} cy={FRONT.cy} r={FRONT.r * 0.2} className="bn-medal-disc" />
                <g transform={`translate(${FRONT.cx - 22} ${FRONT.cy - 22}) scale(2.75)`}>
                  <CurrencyMark code={mark} />
                </g>
              </g>
            </svg>
            <span className="bn-tone" aria-hidden />
            <div className="bn-body">
              <div className="bn-top">
                <svg viewBox="0 0 64 64" className="bn-logo" aria-hidden>
                  <path d="M14 22c10 0 14 20 36 20" />
                  <path d="M14 42c10 0 14-20 36-20" />
                </svg>
                <span className="bn-serial mono">№ {serial}</span>
              </div>
              <div className="bn-value" style={{ "--len": Math.max(6, amount.length) } as never}>
                <span className="bn-label">{label}</span>
                {amount ? <Rolling value={amount} className="display bn-amount" /> : <span className="display bn-amount bn-amount--none">···</span>}
                <span key={denom} className="bn-denom">
                  {denom}
                </span>
                {sub && <span className="bn-sub">{sub}</span>}
              </div>
              <div className="bn-foot">
                {name ? (
                  <div className={`bn-sign ${signed ? "is-signed" : ""}`}>
                    <span className="bn-cap">{signedLabel}</span>
                    <span className="bn-name">{name}</span>
                    <svg viewBox="0 0 120 14" className="bn-flourish" preserveAspectRatio="none" aria-hidden>
                      <path d="M2 9c14-9 20 6 34-1s14-8 24 0 16 4 26-2 18-3 32 3" pathLength={1} />
                    </svg>
                  </div>
                ) : (
                  <span />
                )}
                {until && <span className="bn-until bn-plate mono">{until}</span>}
              </div>
            </div>
            {stamp && (
              <span className="bn-stamp display" aria-hidden>
                {stamp}
              </span>
            )}
          </div>

          <div className="bn-face bn-back" aria-hidden={face === "front"}>
            <svg className="bn-art" viewBox="0 0 600 348" preserveAspectRatio="xMidYMid slice" aria-hidden>
              {paths.back.map((p, i) => (
                <path key={i} className={`bn-ring bn-ring--${i < 6 ? "a" : i < 11 ? "b" : "c"}`} d={p} pathLength={1} style={{ "--i": i } as never} />
              ))}
            </svg>
            <div className="bn-body bn-body--back">
              <span className="bn-label">{back.eyebrow}</span>
              <div className="bn-back-main">
                <span className="display bn-back-title">{back.title}</span>
                {back.words && <span className="bn-words">“{back.words}”</span>}
              </div>
              <div className="bn-foot">
                <svg viewBox="0 0 64 64" className="bn-logo" aria-hidden>
                  <path d="M14 22c10 0 14 20 36 20" />
                  <path d="M14 42c10 0 14-20 36-20" />
                </svg>
                {back.hint && <span className="bn-until mono">{back.hint}</span>}
              </div>
            </div>
          </div>
        </div>
      </div>
      {onOpen && face === "back" && <button type="button" className="bn-open" onClick={press} aria-label={back.hint ?? back.title} />}
    </div>
  );
});
