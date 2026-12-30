// Units: a two-scale measuring instrument. The tile and the window share this state and these parts.
import { present } from 'pai:os/view@0.1.0';
import { get, put } from 'pai:os/storage@0.1.0';
import { write } from 'pai:os/log@0.1.0';
import { GROUPS, groupOf, unitOf, convert, belowAbsoluteZero, parse, fmt, str, rule } from "./units.js";
import { ruler } from "./ruler.js";
import { CSS } from "./style.js";

const enc = new TextEncoder(), dec = new TextDecoder();
const KEY = "units";

// saved: the open group and, per group, its unit pair and typed text
let st = { g: "length", by: {} };
let widget = false;
let pick = null;      // "from" | "to" while the unit picker is open
let ready = false;    // the first event says tile or window; until then the drawing stays invisible
let shown = "";       // the document on screen: the tile never draws an identical one again
let settle = 3;       // ticks after opening on which the window draws itself again (see onEvent)

const cur = () => st.by[st.g];

function adopt(data) { // take saved or handed-over state, keeping only what is valid
  const by = {};
  for (const grp of GROUPS) {
    const s = data?.by?.[grp.id];
    const ok = s && unitOf(grp, s.from) && unitOf(grp, s.to) && s.from !== s.to;
    by[grp.id] = {
      from: ok ? s.from : grp.from, to: ok ? s.to : grp.to,
      raw: typeof s?.raw === "string" ? s.raw.slice(0, 24) : grp.raw,
    };
  }
  st = { g: groupOf(data?.g) ? data.g : "length", by };
}
function load() {
  let data = null;
  try { const b = get(KEY); if (b) data = JSON.parse(dec.decode(b)); }
  catch (err) { write("error", "saved state unreadable: " + err); }
  adopt(data);
}
function save() {
  try { put(KEY, enc.encode(JSON.stringify(st))); } catch (err) { write("error", "save failed: " + err); }
}

function reading() {
  const grp = groupOf(st.g), { from, to, raw } = cur();
  const p = parse(raw);
  let x = null, y = null, warn = "";
  if (p.kind === "empty") warn = "Type a value to convert";
  else if (p.kind === "bad") warn = "Not a number. Try 12.5 or 3e-6";
  else if (p.kind === "huge") warn = "Too large to convert";
  else if (belowAbsoluteZero(grp, from, p.x)) warn = "Below absolute zero";
  else {
    x = p.x; y = convert(grp, from, to, x);
    if (!Number.isFinite(y)) { x = y = null; warn = "Too large to convert"; }
  }
  return { grp, from, to, raw, x, y, warn, bad: p.kind !== "empty" };
}

const icon = (box, d) => ({ t: "svg", a: { viewBox: box, "aria-hidden": "true" }, ch: [{ t: "path", a: { d } }] });

const rail = () => ({
  t: "nav", c: "rail", a: { "aria-label": "Quantity" }, ch: GROUPS.map((x) => ({
    t: "button", k: "g-" + x.id, c: x.id === st.g ? "on" : "", x: { click: "g:" + x.id },
    a: { "aria-label": x.name, title: x.name, "aria-pressed": String(x.id === st.g) },
    // the window's names are drawn by CSS from aria-label: as text, "Length" would answer a search for "T"
    ch: [{ t: "span", c: "sy", txt: x.sym }],
  })),
});

function unitButton(side, s) {
  return {
    t: "button", k: "u-" + side, c: "unit", x: { click: "pick:" + side },
    a: { "aria-label": (side === "from" ? "From " : "To ") + unitOf(groupOf(st.g), s).n + ", change unit" },
    ch: [{ t: "span", txt: s }, icon("0 0 9 6", "M1 1l3.5 3.5L8 1")],
  };
}

function io(r) {
  const f = r.y == null ? null : fmt(r.y);
  // three type sizes only: one size per digit count made the figure jump on almost every press
  const len = f ? f.m.length + f.e.length * 0.62 : 0, n = len <= 9 ? 9 : len <= 11 ? 11 : 14;
  const result = f
    ? { t: "button", k: "res", c: "res", s: "--n:" + n,
        a: { copy: String(Number(r.y.toPrecision(12))), "aria-label": `${str(f)} ${r.to}, copy result`, title: "Copy result" },
        ch: [{ t: "span", txt: f.m }, ...(f.e ? [{ t: "span", c: "ex", txt: f.e }] : [])] }
    : { t: "div", k: "res0", c: "res none", s: "--n:" + n, txt: "–––", a: { "aria-hidden": "true" } };
  return {
    t: "section", c: "io", ch: [
      { t: "div", ch: [
        { t: "div", c: "inrow", ch: [
          // one key for good: a new key makes a new field, which drops the focus and closes the phone's keyboard
          { t: "input", k: "v", x: { input: "val" }, a: {
            name: "v", type: "text", inputmode: "decimal", autocomplete: "off", maxlength: "24",
            placeholder: "Value", value: r.raw, "aria-label": "Value in " + unitOf(r.grp, r.from).n } },
          // both sit right of the text; × is always there and always works (only dimmer on an empty field), so the value never shifts
          ...(r.grp.id === "temperature" ? [{ t: "button", k: "neg", c: "neg", txt: "±", x: { click: "neg" }, a: { "aria-label": "Change sign" } }] : []),
          { t: "button", k: "clr", c: r.raw ? "" : "idle", txt: "×", x: { click: "clear" }, a: { "aria-label": "Clear value" } },
        ] },
        { t: "div", c: "cap", a: { role: "status" }, ch: r.warn
          ? [{ t: "span", c: r.bad ? "warn" : "", txt: r.warn }]
          : [{ t: "b", txt: r.grp.name }, { t: "span", c: "ell", txt: unitOf(r.grp, r.from).n + " → " + unitOf(r.grp, r.to).n }] },
        result,
      ] },
      { t: "div", c: "side", ch: [
        unitButton("from", r.from),
        { t: "button", k: "swap", c: "swap", x: { click: "swap" }, a: { "aria-label": "Swap units", title: "Swap units" },
          ch: [icon("0 0 22 22", "M7 18V4M3.5 7.5L7 4l3.5 3.5M15 4v14M11.5 14.5L15 18l3.5-3.5")] },
        unitButton("to", r.to),
      ] },
    ],
  };
}

function picker() {
  const grp = groupOf(st.g), chosen = cur()[pick];
  const gaps = (3 - (grp.units.length % 3)) % 3;
  return [
    { t: "div", c: "ph", ch: [
      { t: "span", txt: pick === "from" ? "Convert from" : "Convert to" },
      { t: "button", k: "close", txt: "Close", x: { click: "close" } },
    ] },
    { t: "div", c: "grid", ch: [
      ...grp.units.map((u) => ({
        t: "button", k: "p-" + u.s, c: u.s === chosen ? "on" : "", x: { click: "unit:" + u.s },
        a: { "aria-pressed": String(u.s === chosen) },
        ch: [{ t: "span", c: "s", txt: u.s }, { t: "span", c: "n", txt: u.n }],
      })),
      ...Array.from({ length: gaps }, (_, i) => ({ t: "div", k: "gap" + i, c: "gap" })),
    ] },
  ];
}

const table = (r) => ({
  t: "section", c: "tbl", ch: [
    { t: "h2", txt: r.x == null ? "All units" : `${str(fmt(r.x))} ${r.from} in all units` },
    { t: "div", c: "rows", ch: r.grp.units.map((u) => {
      const y = r.x == null ? NaN : convert(r.grp, r.from, u.s, r.x);
      return {
        t: "button", k: "r-" + u.s, c: u.s === r.to ? "on" : u.s === r.from ? "src" : "", x: { click: "to:" + u.s },
        ch: [{ t: "span", c: "s", txt: u.s }, { t: "span", c: "n", txt: u.n },
          { t: "span", c: "v", txt: Number.isFinite(y) ? str(fmt(y)) : "–" }],
      };
    }) },
  ],
});

function render() {
  const r = reading();
  const formula = { t: "div", c: "rule", txt: rule(r.grp, r.from, r.to) };
  const scales = (W, cls) => ruler({ ...r, W, cls });
  let root;
  if (widget) {
    const item = JSON.stringify({ g: st.g, from: r.from, to: r.to, raw: r.raw });
    const more = { t: "button", k: "all", c: "all", a: { "open-app": item },
      ch: [{ t: "span", txt: "All units" }, icon("0 0 9 9", "M2 7.5L7.5 2M3 1.5h4.5V6")] };
    root = { t: "div", c: "u tile", ch: [rail(), pick
      ? { t: "div", c: "pick", k: "pick", ch: picker() }
      : { t: "div", c: "body", k: "body", ch: [io(r), scales(328, "rslim"), { t: "div", c: "foot", ch: [formula, more] }] }] };
  } else {
    root = { t: "div", c: "u win", ch: [rail(),
      ...(pick ? [{ t: "div", c: "scrim", k: "scrim", ch: [{ t: "div", c: "sheet", k: "sheet", a: { role: "dialog", "aria-label": "Choose a unit" }, ch: picker() }] }] : []),
      { t: "main", c: "body", k: "body", ch: [io(r), scales(328, "rslim"), scales(880, "rwide"), { t: "div", c: "foot", ch: [formula] }, table(r)] },
    ] };
  }
  if (!ready) root.c += " wait";
  const doc = JSON.stringify({ style: CSS, root });
  if (widget && doc === shown) return;
  shown = doc;
  present(doc);
}

function setUnit(side, s) {
  const c = cur(), other = side === "from" ? "to" : "from";
  if (!unitOf(groupOf(st.g), s)) return;
  if (c[other] === s) c[other] = c[side]; // picking the opposite unit turns the pair round
  c[side] = s;
}

const snapshot = () => JSON.stringify([st, pick]);

function onView(e) {
  const before = snapshot();
  const typed = e.values?.v; // every view event carries the live text
  if (typeof typed === "string") cur().raw = typed.slice(0, 24);
  const [op, ...rest] = String(e.action ?? "").split(":"), arg = rest.join(":");
  if (op === "g" && groupOf(arg)) { st.g = arg; pick = null; }
  else if (op === "pick") pick = arg === "to" ? "to" : "from";
  else if (op === "close") pick = null;
  else if (op === "unit" && pick) { setUnit(pick, arg); pick = null; }
  else if (op === "to") { if (arg !== cur().from) setUnit("to", arg); }
  else if (op === "swap") { const c = cur(); [c.from, c.to] = [c.to, c.from]; }
  else if (op === "clear") cur().raw = "";
  else if (op === "neg") {
    const s = cur().raw.trim();
    cur().raw = /^[-−–]/.test(s) ? s.slice(1) : "-" + s.replace(/^\+/, "");
  }
  const changed = snapshot() !== before;
  if (widget && !changed) return; // on the tile a press that changed nothing draws nothing
  ready = true;
  if (changed) save();
  render(); // the window answers every press: without it its body stayed unpressable in the browser test
}

function onOpen(item) { // the tile hands over exactly what it shows
  let it = null;
  try { it = JSON.parse(item); } catch { /* opened without an item */ }
  if (it && groupOf(it.g)) {
    adopt({ g: it.g, by: { ...st.by, [it.g]: { from: it.from, to: it.to, raw: it.raw } } });
    pick = null;
    save();
  }
  ready = true;
  render();
}

export function init() { load(); render(); }

export function onEvent(eventJson) {
  let e;
  try { e = JSON.parse(eventJson); } catch { return; }
  if (e.source === "view") onView(e);
  else if (e.source === "env") { widget = !!e.widget; ready = true; render(); }
  else if (e.source === "open") onOpen(e.item);
  // The window's first drawing takes no presses below the rail until a later one replaces it (browser test,
  // v0.1.2 to v0.1.4). So the window draws itself again on its first ticks, then ignores them. Never the tile.
  else if (e.source === "timer" && !widget && settle > 0) { settle--; ready = true; render(); }
}
