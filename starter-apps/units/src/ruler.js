// The instrument: two real scales, source above and target below, read off under one hairline.
import { convert, pow10 } from "./units.js";

const nice = (v) => { // smallest 1, 2 or 5 x 10^n that is >= v
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v * (1 - 1e-9)) return m * p;
  return 10 * p;
};

// Range of the source scale: starts at zero, or is centred on zero for a negative value.
export function rangeFor(x) {
  if (x == null || x === 0) return [0, 10];
  const m = nice(Math.abs(x) * 1.1);
  if (!Number.isFinite(m) || !(m > 1e-290)) return null;
  return x < 0 ? [-m, m] : [0, m];
}

const CH = 7.4;  // width of one label character
const HALF = 12; // room left of the first tick for half of its label
const L = 74;    // where every scale begins, whatever its unit: the axis must not move when a unit changes

// The power of ten taken out of a scale's numbers, and the caption that says so.
function caption(lo, hi, unit) {
  const top = Math.max(Math.abs(lo), Math.abs(hi));
  const e = Number.isFinite(top) && top > 0 && (top >= 1e4 || top < 0.1) ? Math.floor(Math.log10(top) + 1e-9) : 0;
  return { e, unit, power: e ? "×" + pow10(e) : "" };
}

// Attribute values are always strings, as the view contract shows them.
// The caption has its own column, left of L: the unit in line with the labels, the power of ten beside the ticks.
function scale(lo, hi, W, P, up, { e, unit, power }) {
  const span = hi - lo;
  if (!Number.isFinite(span) || !(span > 1e-290)) return [];
  const step = nice(span / ((W - L) / 48)), minor = step / 10;
  const y = up ? "14" : "91";
  const px = (v) => L + ((v - lo) / span) * (W - P - L);
  const mid = 48, dir = up ? -1 : 1;
  let fine = "", major = "";
  const out = [];
  for (let i = Math.ceil(lo / minor - 1e-6); i <= Math.floor(hi / minor + 1e-6); i++) {
    const x = px(i * minor).toFixed(1), isMajor = i % 10 === 0;
    const len = isMajor ? 24 : i % 5 === 0 ? 16 : 9;
    const d = `M${x} ${mid + dir * 2}V${mid + dir * (2 + len)}`;
    if (!isMajor) { fine += d; continue; }
    major += d;
    const label = String(Number(((i / 10) * (step / 10 ** e)).toPrecision(6))).replace("-", "−");
    const half = label.length * CH / 2;
    const lx = Math.max(L - HALF + half, Math.min(W - half, Number(x)));
    out.push({ t: "text", c: "lb", a: { x: lx.toFixed(1), y, "text-anchor": "middle" }, txt: label });
  }
  out.unshift({ t: "path", c: "tk fine", a: { d: fine || "M0 0" } }, { t: "path", c: "tk", a: { d: major || "M0 0" } });
  out.push({ t: "text", c: "lb un", a: { x: "0", y, "text-anchor": "start" }, txt: unit });
  if (power) out.push({ t: "text", c: "lb un", a: { x: "0", y: up ? "30" : "75", "text-anchor": "start" }, txt: power });
  return out;
}

export const fraction = (x, r) => (x == null || !r ? 0 : (x - r[0]) / (r[1] - r[0]));

export function ruler({ grp, from, to, x, W, cls }) {
  const P = 6, own = rangeFor(x), r = own ?? [0, 10], live = x != null && !!own;
  const lo = convert(grp, from, to, r[0]), hi = convert(grp, from, to, r[1]);
  const top = caption(r[0], r[1], from), low = caption(lo, hi, to);
  const at = (f) => (L + f * (W - P - L)).toFixed(1);
  const f = live ? fraction(x, r) : 0;
  return {
    t: "svg", c: "ruler " + cls, a: { viewBox: `0 0 ${W} 96`, "aria-hidden": "true" }, ch: [
      ...scale(r[0], r[1], W, P, true, top),
      { t: "line", c: "tk", a: { x1: String(L), x2: String(W - P), y1: "48", y2: "48" } },
      ...scale(lo, hi, W, P, false, low),
      { t: "g", k: cls + "-needle", c: "needle" + (live ? "" : " off"), s: `transform:translateX(${at(f)}px)`, ch: [
        { t: "line", a: { x1: "0", x2: "0", y1: "19", y2: "77" } },
        { t: "polygon", a: { points: "-5,17 5,17 0,25" } },
        { t: "polygon", a: { points: "-5,79 5,79 0,71" } },
      ] },
    ],
  };
}
