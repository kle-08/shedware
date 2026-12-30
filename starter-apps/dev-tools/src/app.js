import { present } from "pai:os/view@0.1.0";
import { get, put } from "pai:os/storage@0.1.0";
import { write } from "pai:os/log@0.1.0";
import { CSS } from "./style.js";
import { scan, format, minify, plain, locate } from "./json.js";
import { utf8, byteLen, fromUtf8, b64encode, b64decode, urlSafe, hex, sha256 } from "./bytes.js";
import { utcText, localText, isoText, relative, span, parseIso, MAX_MS } from "./time.js";
import { diff, convertCase, urlDecode, queryParams, BASES, parseBase } from "./text.js";

const TOOLS = [
  { id: "json", g: "{ }", name: "JSON", short: "JSON", tags: "format minify validate pretty print beautify lint" },
  { id: "base64", g: "b64", name: "Base64", short: "Base64", tags: "encode decode binary" },
  { id: "url", g: "%20", name: "URL", short: "URL", tags: "encode decode percent query params uri link" },
  { id: "jwt", g: "a.b", name: "JWT", short: "JWT", tags: "token decode claims bearer expiry auth" },
  { id: "time", g: ":00", name: "Timestamp", short: "Time", tags: "unix epoch iso utc date time clock seconds" },
  { id: "uuid", g: "v4", name: "UUID", short: "UUID", tags: "guid random id generate" },
  { id: "hash", g: "#", name: "Hash", short: "Hash", tags: "sha-256 sha256 digest checksum" },
  { id: "diff", g: "+/-", name: "Text diff", short: "Diff", tags: "compare changes lines" },
  { id: "case", g: "aB", name: "Case converter", short: "Case", tags: "camel snake kebab pascal constant naming" },
  { id: "base", g: "0x", name: "Number base", short: "Base", tags: "binary octal decimal hex hexadecimal radix convert" },
];
const toolOf = (id) => TOOLS.find((t) => t.id === id);
const TEXT_TOOLS = new Set(["json", "base64", "url", "jwt", "hash", "diff", "case"]);
const MODES = {
  json: [["format", "Format"], ["minify", "Minify"], ["validate", "Validate"]],
  base64: [["encode", "Encode"], ["decode", "Decode"]],
  url: [["encode", "Encode"], ["decode", "Decode"]],
};
const MAX_INPUT = 300000, MAX_LINES = 1500, MAX_PAINT = 100000, MAX_COPY = 100000;

const one = () => ({ a: "" });
const blank = {
  json: one, base64: one, url: one, jwt: one, hash: one, case: one,
  diff: () => ({ a: "", b: "" }),
  time: () => ({ s: "", ms: "", iso: "", src: "", t: null, err: null }),
  base: () => ({ bin: "", oct: "", dec: "", hex: "", src: "", err: null }),
  uuid: () => ({ ids: [], err: "" }),
};
const EXAMPLE = {
  json: () => ({ a: '{"service":"billing-api","version":"2.4.1","replicas":3,"debug":false,"regions":["ap-southeast-1","eu-west-1"],"limits":{"cpu":"500m","memory":"256Mi"}}' }),
  base64: (mode) => ({ a: mode === "decode" ? "SGVsbG8sIHRlcm1pbmFsIQ==" : "Hello, terminal!" }),
  url: (mode) => ({ a: mode === "decode" ? "https://example.com/search?q=usb%20hub&page=2&sort=price_asc" : "usb hub & cable, 50% off" }),
  jwt: () => ({ a: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMDQyIiwicm9sZSI6ImFkbWluIiwiZXhwIjoxNzY3MjI1NjAwfQ.c2lnbmF0dXJlLW5vdC1jaGVja2Vk" }),
  hash: () => ({ a: "Hello, terminal!" }),
  case: () => ({ a: "user profile image URL" }),
  diff: () => ({ a: "PORT=8080\nLOG_LEVEL=debug\nDB_POOL=10\nCACHE_TTL=300", b: "PORT=8080\nLOG_LEVEL=info\nDB_POOL=10\nCACHE_TTL=300\nRATE_LIMIT=60" }),
  time: () => solveTime("s", "1767225600"),
  base: () => solveBase("dec", "255"),
};

// What the user pastes stays in memory only: it can be a token or a secret.
// Storage keeps the last tool, the modes, the UUID count and the random pool.
const S = {
  view: "home", tool: "json", last: "", find: "", count: "4", flash: 0, widget: null,
  mode: { json: "format", base64: "encode", url: "decode" },
  d: Object.fromEntries(Object.keys(blank).map((k) => [k, blank[k]()])), undo: {},
};
let pool = "", saved = "";

const enc = new TextEncoder(), dec = new TextDecoder();
function save() {
  const s = JSON.stringify({ last: S.last, mode: S.mode, count: S.count, pool });
  if (s === saved) return;
  saved = s;
  try { put("prefs", enc.encode(s)); } catch (e) { write("error", "save failed: " + e); }
}
function load() {
  try {
    const b = get("prefs");
    if (!b) return;
    const p = JSON.parse(dec.decode(b));
    if (toolOf(p.last)) S.last = S.tool = p.last;
    for (const t in MODES) if (MODES[t].some((m) => m[0] === p.mode?.[t])) S.mode[t] = p.mode[t];
    if (typeof p.count === "string" && p.count) S.count = p.count;
    if (typeof p.pool === "string") pool = p.pool;
  } catch (e) { write("error", "load failed: " + e); }
}

// ---------- logic that changes state ----------
function solveTime(src, text) {
  const v = text.trim();
  if (!v) return blank.time();
  const d = { ...blank.time(), src, [src]: text };
  let r;
  if (src === "iso") r = parseIso(v);
  else if (src === "s") r = /^[+-]?\d+(\.\d+)?$/.test(v) ? { t: Math.round(Number(v) * 1000) } : { error: "Unix seconds are digits only, like 1767225600." };
  else r = /^[+-]?\d+$/.test(v) ? { t: Number(v) } : { error: "Unix milliseconds are digits only, like 1767225600000." };
  if (!r.error && Math.abs(r.t) > MAX_MS) r = { error: "That moment is too far away. Dates work up to the year 275760." };
  if (r.error) return { ...d, err: r.error };
  const t = r.t;
  return { ...d, s: String(t / 1000), ms: String(t), iso: isoText(t), [src]: text, t };
}
function solveBase(src, text) {
  if (!text.trim()) return blank.base();
  const d = { ...blank.base(), src, [src]: text };
  const r = parseBase(text, BASES.find((b) => b.id === src));
  if (r.title) return { ...d, err: r };
  for (const b of BASES) if (b.id !== src) d[b.id] = r.value.toString(b.radix);
  return d;
}
// No system random source here: hash a pool kept across runs with the clock and Math.random.
function makeUuids(n) {
  const out = [];
  while (out.length < n) {
    pool = hex(sha256(utf8(`${pool}|${Date.now()}|${Math.random()}|${Math.random()}|${out.length}`)));
    const b = sha256(utf8("id" + pool)).slice(0, 16);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const x = hex(b);
    out.push(`${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`);
  }
  return out;
}
function generate() {
  const n = /^\d{1,3}$/.test(S.count.trim()) ? Number(S.count) : 0;
  if (n < 1 || n > 100) S.d.uuid.err = "Pick a whole number from 1 to 100.";
  else S.d.uuid = { ids: makeUuids(n), err: "" };
}

function isBlank(id) {
  const d = S.d[id];
  if (id === "uuid") return !d.ids.length && !d.err;
  if (id === "diff") return !d.a && !d.b;
  if (id === "time" || id === "base") return !d.src;
  // Spaces alone are real input for Encode and Hash, but nothing to work on elsewhere.
  return id === "hash" || S.mode[id] === "encode" ? !d.a : !d.a.trim();
}
const isExample = (id) => id !== "uuid" && ["encode", "decode"].some((m) => JSON.stringify(EXAMPLE[id](m)) === JSON.stringify(S.d[id]));
function replaceData(id, next) {
  if (!isBlank(id) && !isExample(id)) S.undo[id] = S.d[id];
  S.d[id] = next;
}

// ---------- view helpers ----------
const el = (t, c, ch, more) => ({ t, ...(c ? { c } : {}), ...(typeof ch === "string" ? { txt: ch } : ch ? { ch: ch.filter(Boolean) } : {}), ...more });
const div = (c, ch, more) => el("div", c, ch, more);
const sp = (c, txt, more) => el("span", c, txt, more);
const btn = (c, label, action, more) => el("button", c, label, { x: { click: action }, ...more });
const num = (n) => n.toLocaleString("en-US");
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
const copy = (text, what) => (text.length > MAX_COPY ? sp("tip", "Too long for Copy, select it instead") : el("button", "cp", "Copy", { a: { copy: text, "aria-label": "Copy " + what } }));
const svg = (size, d, stroke, w, c = "") => el("svg", c, [el("path", "", null, { a: { d, fill: "none", stroke, "stroke-width": w } })], { a: { width: String(size), height: String(size), viewBox: `0 0 ${size} ${size}`, "aria-hidden": "true" } });
const status = (ok, ...parts) => div("stat", [sp(ok ? "ok" : "no", ok ? "exit 0" : "exit 1"), ...parts.filter(Boolean).map((p) => (typeof p === "string" ? sp("", p) : p))], { a: { role: "status" } });
const row = (label, value, what) => div("r", [sp("k", label), sp("v", value), copy(value, what || label)]);

function empty(id, text) {
  const mark = id === "json"
    ? svg(48, "M18 8h-4v12l-5 4 5 4v12h4M30 8h4v12l5 4-5 4v12h-4", "currentColor", "2.5", "ds-empty-ic")
    : sp("eg", toolOf(id).g, { a: { "aria-hidden": "true" } });
  return div("ds-empty", [mark, el("p", "", text), btn(id === "uuid" ? "b" : "ds-btn-primary", "Try an example", "example:" + id)]);
}
const problem = (title, where, fix, extra = []) => div("err", [el("p", "et", title), where && el("p", "ew", where), ...extra, el("p", "", fix)], { a: { role: "alert" } });

// A textarea stacked on a mirror of its own text: the mirror sets the height and
// draws line numbers, the error line and token colours behind the real field.
function editor(id, key, label, placeholder, o = {}) {
  const value = S.d[id][key], name = `${id}-${key}`;
  const lines = value.split("\n");
  const big = lines.length > MAX_LINES || value.length > MAX_PAINT;
  const isMt = !value && !o.flat;
  let mirror = null;
  if (isMt) mirror = div("mir", [sp("cur", "")], { a: { "aria-hidden": "true" } });
  else if (!big) {
    const body = o.paint ? [div("l", o.paint)] : lines.map((l, i) => {
      if (!o.bad || o.bad.line !== i + 1) return div("l", l);
      const at = o.bad.offset, ch = l.slice(at, at + (l.codePointAt(at) > 0xffff ? 2 : 1));
      return div(S.flash ? "l x fl" : "l x", [
        el("input", "jump", null, { k: "jump", a: { type: "checkbox", id: "error-line", tabindex: "-1" } }),
        sp("", l.slice(0, at)), ch && sp("hit", ch), sp("", l.slice(at + ch.length)),
      ], { k: "bad-" + S.flash });
    });
    mirror = div("mir", body, { a: { "aria-hidden": "true" } });
  }
  const cls = ["ed", o.flat && "flat", o.plain && "plain", isMt && "mt", o.paint && !big && "paint", big && "big"].filter(Boolean).join(" ");
  const a = { name, value, placeholder, "aria-label": label, rows: "1", spellcheck: "false", autocapitalize: "off", autocomplete: "off" };
  if (o.bad) a["aria-invalid"] = "true";
  return div(cls, [mirror, el("textarea", "", value, { k: "field-" + name, a, x: { input: `in:${id}:${key}` } })], { k: "ed-" + name });
}
const bigOut = (text) => el("textarea", "bigout", text, { k: "bigout", a: { value: text, readonly: "readonly", "aria-label": "Output" } });
const codeBlock = (text, lines) => (lines.length > MAX_LINES || text.length > MAX_PAINT ? bigOut(text)
  : div("code", lines.map((l) => (l.length === 1 && !l[0][0] ? div("l", l[0][1]) : div("l", l.map(([c, t]) => sp(c, t)))))));
const paneHead = (label, right) => div("ph", [sp("", label), right]);
const tooBig = (s) => s.length > MAX_INPUT;
const bigProblem = () => problem("Input too large", "", "This tool handles up to 300,000 characters. Paste a smaller piece.");
const inputRow = (id, label, placeholder) => div("r in wide", [sp("k", "Input"), editor(id, "a", label, placeholder, { flat: true })]);
const boxed = (input, rest, stat = null) => ({ body: [div("box", [input, ...rest])], stat });
const tooBigBox = (input) => boxed(input, [bigProblem()], status(false, "Input too large"));

// ---------- tools: each returns { body: [nodes], stat } ----------
const VIEW = {
  json() {
    const src = S.d.json.a, mode = S.mode.json, none = isBlank("json");
    let bad = null, right, stat = null, head = null;
    if (none) {
      const what = { format: "the formatted result", minify: "the minified result", validate: "the check" }[mode];
      right = empty("json", `Paste JSON in the input and ${what} shows up here.`);
    } else if (tooBig(src)) { right = bigProblem(); stat = status(false, "Input too large"); } else {
      const r = scan(src);
      if (!r.ok) {
        bad = locate(src, r.err.pos);
        right = jsonError(src, r.err, bad);
        stat = status(false, "Invalid JSON", `${bad.line}:${bad.col}`);
      } else {
        const nested = r.rootType === "object" || r.rootType === "array";
        const top = r.rootType === "object" ? plural(r.count, "top-level key") : nested ? plural(r.count, "item") : `a single ${r.rootType}`;
        if (mode === "validate") {
          const facts = [["Result", "Valid JSON"], ["Top level", nested ? `${r.rootType}, ${top}` : r.rootType], ["Keys in total", num(r.keys)], ["Deepest level", num(r.depth)], ["Size", plural(byteLen(src), "byte")]];
          right = div("", facts.map(([k, v]) => div("r", [sp("k", k), sp(k === "Result" ? "v ok" : "v", v)])));
          stat = status(true, "Valid JSON", top);
        } else {
          const lines = mode === "minify" ? [[["", minify(src, r.toks)]]] : format(src, r.toks);
          const out = plain(lines);
          right = codeBlock(out, lines); head = copy(out, "output");
          stat = status(true, "Valid JSON", mode === "minify" ? `${num(byteLen(src))} to ${plural(byteLen(out), "byte")}` : plural(lines.length, "line"), top);
        }
      }
    }
    return { stat, body: [div("panes", [
      div("pane", [paneHead("Input", !none && sp("", plural(byteLen(src), "byte"))), editor("json", "a", "JSON input", "Paste or type JSON", { bad })]),
      div("pane", [paneHead("Output", head), right]),
    ])] };
  },

  base64() {
    const src = S.d.base64.a, encode = S.mode.base64 === "encode";
    const input = inputRow("base64", encode ? "Text to encode" : "Base64 to decode", encode ? "Type or paste text" : "Paste Base64");
    if (isBlank("base64")) return boxed(input, [empty("base64", encode ? "Type any text to turn it into Base64." : "Paste Base64 to read the text inside.")]);
    if (tooBig(src)) return tooBigBox(input);
    if (encode) {
      const b = utf8(src), out = b64encode(b), safe = urlSafe(out);
      return boxed(input, [row("Output", out), safe !== out && row("URL-safe", safe, "URL-safe output")], status(true, "Encoded", `${num(b.length)} to ${plural(out.length, "byte")}`));
    }
    const r = b64decode(src);
    if (!r.bytes) {
      const at = r.short ? null : locate(src, r.pos);
      return boxed(input, [r.short
        ? problem("Base64 is cut off", "", "The length does not add up. Check that you copied all of it, including any = at the end.")
        : problem(r.padded ? "Text after the padding" : `"${r.char}" is not Base64`, `Line ${at.line}, column ${at.col}`, "Base64 uses letters, digits, + and / (or - and _), with = only at the end. If this is plain text, switch to Encode.")],
      status(false, "Not Base64"));
    }
    const text = fromUtf8(r.bytes), size = plural(r.bytes.length, "byte");
    if (text === null) return boxed(input, [row("Bytes (hex)", hex(r.bytes, " "), "bytes"), el("p", "note", "This decodes to binary data, not text, so the raw bytes are shown.")], status(true, "Decoded", size, "binary"));
    return boxed(input, [row("Output", text)], status(true, "Decoded", size));
  },

  url() {
    const src = S.d.url.a, encode = S.mode.url === "encode";
    const input = inputRow("url", encode ? "Text to encode" : "URL to decode", encode ? "Type or paste text" : "Paste a URL");
    if (isBlank("url")) return boxed(input, [empty("url", encode ? "Type text to make it safe to put inside a URL." : "Paste a URL to decode it and list its query params.")]);
    if (tooBig(src)) return tooBigBox(input);
    const params = queryParams(src), shown = params.slice(0, 500);
    const table = params.length > 0 && el("table", "q", [
      el("thead", "", [el("tr", "", [el("th", "", "Query param"), el("th", "", "Value")])]),
      el("tbody", "", shown.map(([k, v]) => el("tr", "", [el("td", "", k), el("td", "", v)]))),
    ]);
    const count = params.length ? plural(params.length, "query param") + (shown.length < params.length ? ", first 500 shown" : "") : "No query params";
    let r;
    if (encode) {
      try { r = { text: encodeURIComponent(src) }; } catch { r = { title: "Broken character", fix: "The text holds half of an emoji or symbol. Delete it and type it again." }; }
    } else r = urlDecode(src);
    if (r.title) {
      const at = r.pos === undefined ? null : locate(src, r.pos);
      return boxed(input, [problem(r.title, at && `Line ${at.line}, column ${at.col}`, r.fix), table], status(false, encode ? "Not encoded" : "Not decoded", count));
    }
    return boxed(input, [row("Output", r.text), table], status(true, encode ? "Encoded" : "Decoded", count));
  },

  jwt() {
    const raw = S.d.jwt.a;
    let right, stat = null, paint = null;
    if (isBlank("jwt")) right = [paneHead("Decoded"), empty("jwt", "Paste a token to read its header, its payload and when it expires.")];
    else if (tooBig(raw)) { right = [paneHead("Decoded"), bigProblem()]; stat = status(false, "Input too large"); } else {
      const r = readJwt(raw);
      if (r.title) { right = [paneHead("Decoded"), problem(r.title, r.where, r.fix)]; stat = status(false, "Not a readable JWT"); } else {
        const a = raw.indexOf("."), b = raw.indexOf(".", a + 1);
        paint = [sp("h", raw.slice(0, a)), sp("", "."), sp("p", raw.slice(a + 1, b)), sp("", "."), sp("sg", raw.slice(b + 1))];
        const part = (label, cls, text) => div("part", [div("ph", [sp(cls, label), copy(text, label.toLowerCase())]), div("pre", text)]);
        right = [expiry(r.claims), part("Header", "h", r.header), part("Payload", "p", r.payload),
          el("p", "note", [sp("nb", "Decoded only, signature not verified. "), sp("", "Anyone can write a token with these claims, so check the signature on your server before trusting it.")])];
        stat = status(true, "Decoded", typeof r.alg === "string" ? r.alg : "no alg", plural(Object.keys(r.claims).length, "claim"));
      }
    }
    return { stat, body: [div("panes jwt", [div("pane", [paneHead("Token"), editor("jwt", "a", "JWT input", "Paste a JWT", { plain: true, paint })]), div("pane", right)])] };
  },

  time() {
    const d = S.d.time;
    const field = (key, label, eg) => linkedField("time", d, key, label, eg, d.t !== null);
    const fields = [field("s", "Unix seconds", "1767225600"), field("ms", "Unix milliseconds", "1767225600000"), field("iso", "ISO 8601", "2026-01-01T00:00:00Z")];
    const tip = el("p", "tip", "Edit the Unix or ISO fields and the rest follow. A date without a zone counts as UTC.");
    if (d.err) return { body: [tip, div("box", [...fields, problem({ s: "Not Unix seconds", ms: "Not Unix milliseconds", iso: "Not a valid date" }[d.src], "", d.err)])], stat: status(false, "Not converted") };
    if (d.t === null) return { body: [tip, div("box", [...fields, empty("time", "Type into any field above, or start from the current time.")])], stat: null };
    const local = localText(d.t);
    return {
      body: [
        tip,
        div("box", [...fields, row("UTC", utcText(d.t)), local && row("Your time", local), row("From now", relative(d.t, Date.now()))]),
        d.src === "s" && /^\d{12,}$/.test(d.s.trim()) && div("none", [sp("", `That lands in the year ${new Date(d.t).getUTCFullYear()}. Is it in milliseconds?`), btn("b", "Read it as milliseconds", "asms")]),
      ],
      stat: status(true, "Converted"),
    };
  },

  uuid() {
    const d = S.d.uuid;
    const tip = el("p", "tip", "Random version 4 IDs. Good for records and test data, not for passwords or secret keys.");
    const rows = d.ids.map((id) => div("r u", [sp("v", id), copy(id, id)]));
    const body = d.err ? [problem("Check the number", "", d.err), ...rows] : rows.length ? rows : [empty("uuid", "Choose how many you need, then press Generate.")];
    return { body: [tip, div("box", body)], stat: d.err ? status(false, "Nothing generated") : rows.length ? status(true, plural(rows.length, "UUID"), "version 4") : null };
  },

  hash() {
    const src = S.d.hash.a;
    const input = inputRow("hash", "Text to hash", "Type or paste text");
    if (isBlank("hash")) return boxed(input, [empty("hash", "Type any text to get its SHA-256 fingerprint.")]);
    if (tooBig(src)) return tooBigBox(input);
    const b = utf8(src), h = sha256(b);
    return boxed(input, [row("SHA-256", hex(h)), row("As Base64", b64encode(h), "hash as Base64")], status(true, `${plural(b.length, "byte")} hashed`, src !== src.trim() && "Includes spaces or line breaks at the ends"));
  },

  diff() {
    const { a, b } = S.d.diff;
    let out, stat = null, head = null;
    if (isBlank("diff")) out = empty("diff", "Paste two versions of a text to see which lines were added or removed.");
    else if (tooBig(a) || tooBig(b)) { out = bigProblem(); stat = status(false, "Input too large"); } else {
      const rows = diff(a, b), add = rows.filter((r) => r.op === "+").length, del = rows.filter((r) => r.op === "-").length;
      if (!add && !del) { out = el("p", "note", "Both sides are the same."); stat = status(true, "No differences", plural(rows.length, "line")); } else {
        const text = rows.map((r) => r.op + " " + r.text).join("\n");
        head = copy(text, "differences");
        out = rows.length > MAX_LINES || text.length > MAX_PAINT ? bigOut(text)
          : div("code", rows.map((r) => div(r.op === "+" ? "d add" : r.op === "-" ? "d del" : "d", [sp("ln", r.a ? String(r.a) : ""), sp("ln", r.b ? String(r.b) : ""), sp("m", r.op.trim()), sp("", r.text)])));
        stat = status(true, sp("plus", `+${num(add)} added`), sp("minus", `-${num(del)} removed`), `${num(rows.length - add - del)} unchanged`);
      }
    }
    return { stat, body: [div("panes diff", [
      div("pane", [paneHead("Original"), editor("diff", "a", "Original text", "Paste the original text")]),
      div("pane", [paneHead("Changed"), editor("diff", "b", "Changed text", "Paste the changed text")]),
      div("pane out", [paneHead("Differences", head), out]),
    ])] };
  },

  case() {
    const src = S.d.case.a;
    const input = inputRow("case", "Name to convert", "Type a name, one per line");
    if (isBlank("case")) return boxed(input, [empty("case", "Type a name in any style to get it in all five.")]);
    if (tooBig(src)) return tooBigBox(input);
    const r = convertCase(src);
    if (!r) return boxed(input, [problem("No words found", "", "Type at least one letter or digit.")], status(false, "Nothing to convert"));
    return boxed(input, r.map(([k, v]) => row(k, v)), status(true, "Converted", plural(src.split("\n").filter((l) => l.trim()).length, "name")));
  },

  base() {
    const d = S.d.base;
    const fields = BASES.map((b) => linkedField("base", d, b.id, b.label, b.eg, !d.err && d.src));
    const tip = el("p", "tip", "Edit any field and the rest follow. Whole numbers of any size, negatives too.");
    if (d.err) return { body: [tip, div("box", [...fields, problem(d.err.title, "", d.err.fix)])], stat: status(false, "Not converted") };
    if (isBlank("base")) return { body: [tip, div("box", [...fields, empty("base", "Type a number into any field above.")])], stat: null };
    const bits = parseBase(d.bin, BASES[0]).value?.toString(2).replace("-", "").length;
    return { body: [tip, div("box", fields)], stat: status(true, "Converted", bits && plural(bits, "bit")) };
  },
};

const linkedField = (id, d, key, label, eg, canCopy) => div("r in", [
  sp("k", label),
  el("input", "v", null, {
    k: `field-${id}-${key}`, x: { input: `in:${id}:${key}` },
    a: { type: "text", name: `${id}-${key}`, value: d[key], placeholder: "e.g. " + eg, "aria-label": label, autocomplete: "off", autocapitalize: "off", spellcheck: "false", ...(d.err && d.src === key ? { "aria-invalid": "true" } : {}) },
  }),
  canCopy && copy(d[key].trim(), label),
]);

function jsonError(src, err, at) {
  const lines = src.split("\n"), w = String(at.line).length;
  // Long lines are cut to a window around the error so the caret stays in view.
  const chars = [...lines[at.line - 1]], col = at.col - 1;
  const from = col > 40 ? col - 30 : 0, lead = from ? "…" : "";
  const flat = (a) => a.join("").replace(/\t/g, " ");
  const here = lead + flat(chars.slice(from, from + 60)) + (chars.length > from + 60 ? "…" : "");
  const prev = at.line > 1 ? [...lines[at.line - 2]] : null;
  const snip = div("snip", [
    prev && div("", `${String(at.line - 1).padStart(w)} | ${flat(prev.slice(0, 60))}${prev.length > 60 ? "…" : ""}`),
    div("", `${at.line} | ${here}`),
    div("car", `${" ".repeat(w)} | ${" ".repeat(col - from + lead.length)}^ ${err.caret}`),
  ]);
  const box = problem(err.title, `Line ${at.line}, column ${at.col}`, `${err.fix} The output updates as soon as the JSON is valid.`, [snip]);
  // A label pointing at a hidden checkbox on the bad line: the browser scrolls there by itself.
  if (lines.length <= MAX_LINES && src.length <= MAX_PAINT) box.ch.push(el("label", "b go", `Go to line ${at.line}`, { a: { for: "error-line" }, x: { click: "goto" } }));
  return box;
}

function readJwt(raw) {
  const parts = raw.trim().replace(/^Bearer\s+/i, "").replace(/\s+/g, "").split(".");
  if (parts.length === 5) return { title: "Encrypted token", where: "", fix: "This one has five parts (a JWE). Its contents can only be read with the private key." };
  if (parts.length !== 3) return { title: "Not a JWT", where: `Found ${plural(parts.length, "part")}, expected 3`, fix: "A JWT looks like header.payload.signature, with a dot between the parts. Check that you copied all of it." };
  const out = {};
  for (const [i, key] of ["header", "payload"].entries()) {
    const where = `Part ${i + 1} of 3, the ${key}`;
    const b = b64decode(parts[i]);
    const text = b.bytes && b.bytes.length ? fromUtf8(b.bytes) : null;
    if (text === null) return { title: `The ${key} is damaged`, where, fix: "It is not valid Base64url text. A character may be missing or changed." };
    const r = scan(text);
    if (!r.ok || r.rootType !== "object") return { title: `The ${key} is not JSON`, where, fix: r.ok ? "It decodes, but not to a JSON object." : `It decodes to text, but the JSON is broken (${r.err.title.toLowerCase()}). The token may be cut off.` };
    out[key] = plain(format(text, r.toks));
    if (i === 0) out.alg = JSON.parse(text).alg; else out.claims = JSON.parse(text);
  }
  return out;
}
function expiry(c) {
  const now = Date.now(), ok = (v) => typeof v === "number" && Math.abs(v * 1000) <= MAX_MS;
  const when = (t) => utcText(t * 1000) + " UTC";
  const lines = [];
  let big, cls = "big";
  if (c.exp === undefined) { big = "No expiry"; lines.push("The payload has no exp claim, so this token does not run out by itself."); } else if (!ok(c.exp)) { big = "Unreadable expiry"; cls += " no"; lines.push("The exp claim should be a number of Unix seconds."); } else {
    const t = c.exp * 1000;
    if (t <= now) { big = `Expired ${span(now - t)} ago`; cls += " no"; } else { big = `Expires in ${span(t - now)}`; cls += " ok"; }
    lines.push(when(c.exp));
  }
  if (ok(c.nbf) && c.nbf * 1000 > now) lines.push("Not valid before " + when(c.nbf));
  if (ok(c.iat)) lines.push("Issued " + when(c.iat));
  return div("exp", [el("p", cls, big), ...lines.map((l) => el("p", "when", l))]);
}

// ---------- layout ----------
const logo = () => el("svg", "logo", [
  el("rect", "", null, { a: { x: "0.5", y: "0.5", width: "29", height: "29", rx: "7" } }),
  el("path", "", null, { a: { d: "M8 9l6 6-6 6M16 21h7", fill: "none", "stroke-width": "2.6" } }),
], { a: { width: "30", height: "30", viewBox: "0 0 30 30", "aria-hidden": "true" } });
const brand = () => div("brand", [logo(), sp("", "Dev Tools")]);

function navItem(t) {
  const on = t.id === S.tool;
  return btn(on ? "tool on" : "tool", [
    sp("g", t.g, { a: { "aria-hidden": "true" } }), sp("", t.name),
    S.view === "home" && t.id === S.last && sp("last", "Last used"),
  ], "open:" + t.id, { k: "tool-" + t.id, ...(on ? { a: { "aria-current": "true" } } : {}) });
}
function side() {
  const q = S.find.trim().toLowerCase().split(/\s+/);
  const hits = TOOLS.filter((t) => q.every((w) => `${t.name} ${t.tags}`.toLowerCase().includes(w)));
  return div("side", [
    brand(),
    el("input", "find", null, { k: "find", a: { type: "search", name: "find", value: S.find, placeholder: "Find a tool", "aria-label": "Find a tool", autocomplete: "off" }, x: { input: "find" } }),
    hits.length ? div("nav", hits.map(navItem))
      : div("none", [sp("", `No tool matches "${S.find.trim()}".`), btn("b", "Show all tools", "findclear")], { a: { role: "status" } }),
    el("p", "local", "Works offline. Nothing you paste leaves this device."),
  ]);
}
function actions(id) {
  const out = [], modes = MODES[id];
  if (modes) out.push(div("seg", modes.map(([m, label]) => btn(S.mode[id] === m ? "sel" : "", label, `mode:${id}:${m}`, { a: { "aria-pressed": String(S.mode[id] === m) } })), { a: { role: "group", "aria-label": "Mode" } }));
  if (id === "uuid") {
    out.push(el("label", "cnt", [sp("", "How many"), el("input", "", null, { k: "uuid-count", a: { type: "number", name: "uuid-count", value: S.count, min: "1", max: "100", placeholder: "1-100" }, x: { input: "count" } })]), btn("ds-btn-primary", "Generate", "generate"));
    if (S.d.uuid.ids.length) out.push(el("button", "b", "Copy all", { a: { copy: S.d.uuid.ids.join("\n") } }));
  }
  if (id === "time") out.push(btn("b", "Use current time", "now"));
  if (S.undo[id]) out.push(btn("b", "Undo", "undo:" + id));
  if (!isBlank(id)) {
    out.push(btn("b", "Try an example", "example:" + id));
    if (id === "diff") out.push(btn("b", "Swap sides", "swap"));
    if (id !== "uuid") out.push(btn("b", "Clear", "clear:" + id));
  }
  return div("acts", out);
}
function work() {
  const id = S.tool, v = VIEW[id]();
  return div(["json", "jwt", "diff"].includes(id) ? "work" : "work narrow", [
    div("head", [btn("back", [svg(22, "M14 4l-7 7 7 7", "currentColor", "2.4")], "back", { a: { "aria-label": "Back to tools" } }), el("h1", "", toolOf(id).name), actions(id)]),
    ...v.body, v.stat,
  ], { k: "work-" + id });
}
function tile({ w, h }) {
  if (w < 300 || h < 140) return div("tile mini", [w < 130 ? logo() : brand()], { a: { "open-app": "", "aria-label": "Open Dev Tools" } });
  return div("tile", [brand(), div("tg", TOOLS.map((t) => div("tc", [sp("g", t.g), sp("", t.short)], { a: { "open-app": JSON.stringify({ tool: t.id }), "aria-label": "Open " + t.name } })))]);
}
function render() {
  const root = S.widget ? tile(S.widget) : div(S.view === "home" ? "app home" : "app tooling", [side(), work()]);
  const err = present(JSON.stringify({ style: CSS, root }));
  if (err) write("error", "present: " + err);
}

// ---------- events ----------
const unix = (s) => String(s ?? "").replace(/\r\n?/g, "\n");
function openTool(id) { if (toolOf(id)) { S.tool = S.last = id; S.view = "tool"; } }

function onView(e) {
  const values = e.values || {}, [act, id, arg] = String(e.action || "").split(":");
  // Every event carries the live text of all fields; linked fields (time, base) only change by their own input event.
  for (const name in values) {
    const [t, key] = name.split("-");
    if (TEXT_TOOLS.has(t) && key in S.d[t]) S.d[t][key] = unix(values[name]);
  }
  if ("uuid-count" in values) S.count = String(values["uuid-count"] ?? "");
  if ("find" in values) S.find = String(values.find ?? "");

  if (["in", "example", "generate", "now"].includes(act)) S.last = S.tool;
  if (act === "open") openTool(id);
  else if (act === "back") S.view = "home";
  else if (act === "findclear") S.find = "";
  else if (act === "in") {
    delete S.undo[id];
    const v = unix(values[`${id}-${arg}`]);
    if (id === "time") S.d.time = solveTime(arg, v);
    if (id === "base") S.d.base = solveBase(arg, v);
  } else if (act === "mode" && MODES[id]) {
    const example = id !== "json" && isExample(id);
    S.mode[id] = arg;
    if (example) S.d[id] = EXAMPLE[id](arg);
  } else if (act === "example" && toolOf(id)) {
    if (id === "uuid") { S.count = "5"; generate(); } else replaceData(id, EXAMPLE[id](S.mode[id]));
  } else if (act === "clear" && toolOf(id)) replaceData(id, blank[id]());
  else if (act === "undo" && S.undo[id]) { S.d[id] = S.undo[id]; delete S.undo[id]; }
  else if (act === "swap") S.d.diff = { a: S.d.diff.b, b: S.d.diff.a };
  else if (act === "count") S.d.uuid.err = "";
  else if (act === "generate") generate();
  else if (act === "now") replaceData("time", solveTime("ms", String(Date.now())));
  else if (act === "asms") S.d.time = solveTime("ms", S.d.time.s.trim());
  else if (act === "goto") S.flash++;
  save();
}

export function init() { load(); render(); }
export function onEvent(eventJson) {
  let e;
  try { e = JSON.parse(eventJson); } catch { return; }
  if (e.source === "env") S.widget = e.widget ? { w: e.w || 356, h: e.h || 172 } : null;
  else if (e.source === "open") {
    try { openTool(JSON.parse(e.item || "{}").tool); } catch { /* a plain open shows the list */ }
    save();
  } else if (e.source === "view") onView(e);
  else return;
  render();
}
