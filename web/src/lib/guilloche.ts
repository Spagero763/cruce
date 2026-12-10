// The engraving on a note. Banknote rosettes are families of one wavy ring drawn again and again
// a step out of phase, so the lines weave. The die is fixed by the link, which makes every note
// its own; the cut (how many lobes, how deep) belongs to the currency it is struck in.

export interface Die {
  weave: number;
  skew: number;
  phase: number;
  lean: number;
}

export interface Cut {
  lobes: number;
  depth: number;
  turn: number;
}

const TAU = Math.PI * 2;
const STEPS = 180;

function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function die(seed: string): Die {
  const r = rng(seed || "cruce");
  return { weave: [-3, -2, 2, 3, 4][Math.floor(r() * 5)], skew: 0.25 + r() * 0.75, phase: r() * TAU, lean: r() * TAU };
}

/** Each currency has its own number of lobes, so a note visibly changes when it is struck again. */
export const LOBES: Record<string, number> = { cNGN: 9, wARS: 7, wBRL: 10, wCOP: 8, USDT: 12, USDC: 12, USDm: 12, USAT: 12 };

function ring(cx: number, cy: number, at: (a: number) => number, turn: number): string {
  let d = "";
  for (let i = 0; i < STEPS; i++) {
    const a = (i / STEPS) * TAU;
    const r = at(a);
    d += `${i ? "L" : "M"}${(cx + r * Math.cos(a + turn)).toFixed(1)} ${(cy + r * Math.sin(a + turn)).toFixed(1)}`;
  }
  return `${d}Z`;
}

/** Three woven bands around a clear centre, where the currency's mark sits. */
export function rosette(d: Die, c: Cut, cx: number, cy: number, R: number): string[] {
  const out: string[] = [];
  const n = c.lobes;
  const m = Math.max(3, n + d.weave);
  for (let j = 0; j < 6; j++) {
    const p = (j / 6) * TAU;
    out.push(ring(cx, cy, (a) => R * (0.8 + c.depth * (0.15 * Math.sin(n * a + p) + 0.045 * d.skew * Math.sin(2 * n * a - p + d.phase))), c.turn + d.lean));
  }
  for (let j = 0; j < 5; j++) {
    const p = (j / 5) * TAU;
    out.push(ring(cx, cy, (a) => R * (0.515 + c.depth * 0.105 * Math.cos(m * a - p + d.phase)), -c.turn * 1.4 + d.lean));
  }
  for (let j = 0; j < 4; j++) {
    const p = (j / 4) * TAU;
    out.push(ring(cx, cy, (a) => R * (0.305 + c.depth * 0.06 * Math.sin(2 * n * a + p)), c.turn * 2 + d.lean));
  }
  return out;
}

export const RINGS = 15;
