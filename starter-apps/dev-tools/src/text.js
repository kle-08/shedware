// Text diff, case conversion, URL parsing, number bases.
const splitLines = (s) => (s === "" ? [] : s.split("\n"));

// Myers line diff → [{ op:" "|"-"|"+", a, b, text }], removals before additions in each block.
// Past LIMIT edits the middle is shown as fully replaced: still correct, just not minimal.
const LIMIT = 300;
export function diff(ta, tb) {
  const A = splitLines(ta), B = splitLines(tb);
  let lo = 0, ea = A.length, eb = B.length;
  while (lo < ea && lo < eb && A[lo] === B[lo]) lo++;
  while (ea > lo && eb > lo && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const a = A.slice(lo, ea), b = B.slice(lo, eb), n = a.length, m = b.length;
  const same = new Map(); // index in a -> index in b
  const max = Math.min(n + m, LIMIT), trace = [];
  const down = (v, k, d) => k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
  let v = new Map([[1, 0]]), found = n + m === 0;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v); v = new Map(v);
    for (let k = -d; k <= d; k += 2) {
      let x = down(v, k, d) ? v.get(k + 1) : v.get(k - 1) + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x++;
      v.set(k, x);
      if (x >= n && x - k >= m) { found = true; break; }
    }
  }
  if (found) {
    let x = n, y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
      const pv = trace[d], k = x - y, pk = down(pv, k, d) ? k + 1 : k - 1;
      const px = d ? pv.get(pk) : 0, py = d ? px - pk : 0;
      while (x > px && y > py) { x--; y--; same.set(x, y); }
      x = px; y = py;
    }
  }
  const rows = [];
  const keep = (i, j) => rows.push({ op: " ", a: i + 1, b: j + 1, text: A[i] });
  for (let i = 0; i < lo; i++) keep(i, i);
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && same.get(i) === j) { keep(lo + i++, lo + j++); continue; }
    while (i < n && !same.has(i)) { rows.push({ op: "-", a: lo + i + 1, text: a[i] }); i++; }
    const stop = i < n ? same.get(i) : m;
    while (j < stop) { rows.push({ op: "+", b: lo + j + 1, text: b[j] }); j++; }
  }
  for (let q = 0; ea + q < A.length; q++) keep(ea + q, eb + q);
  return rows;
}

const words = (s) => s.replace(/['’]/g, "")
  .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
  .split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean).map((w) => w.toLowerCase());
const cap = (w) => { const [f, ...r] = w; return f.toUpperCase() + r.join(""); };
const CASES = [
  ["camelCase", (w) => w.map((x, i) => (i ? cap(x) : x)).join("")],
  ["snake_case", (w) => w.join("_")],
  ["kebab-case", (w) => w.join("-")],
  ["PascalCase", (w) => w.map(cap).join("")],
  ["CONSTANT_CASE", (w) => w.join("_").toUpperCase()],
];
export function convertCase(text) {
  const lines = text.split("\n").map(words);
  if (!lines.some((l) => l.length)) return null;
  return CASES.map(([name, fn]) => [name, lines.map(fn).join("\n")]);
}

// → { text } | { pos, title, fix }
export function urlDecode(s) {
  try { return { text: decodeURIComponent(s) }; } catch { /* find out where */ }
  const bad = /%(?![0-9a-fA-F]{2})/.exec(s);
  if (bad) return { pos: bad.index, title: "Broken percent code", fix: "A % has to be followed by two hex digits, like %20. Write a real percent sign as %25." };
  const run = /(?:%[0-9a-fA-F]{2})+/g;
  for (let m; (m = run.exec(s));) {
    try { decodeURIComponent(m[0]); } catch { return { pos: m.index, title: "Not UTF-8 text", fix: `${m[0].slice(0, 24)} does not decode to a character. It may be cut off, or use another encoding.` }; }
  }
  return { pos: 0, title: "Cannot decode this", fix: "Check the percent codes in the input." };
}
export function queryParams(s) {
  let q = s.trim();
  const hash = q.indexOf("#");
  if (hash >= 0) q = q.slice(0, hash);
  const at = q.indexOf("?");
  if (at >= 0) q = q.slice(at + 1);
  else if (!/^[^\s=&/:]+=\S*$/.test(q)) return [];
  const dec = (x) => urlDecode(x.replace(/\+/g, " ")).text ?? x;
  return q.split("&").filter(Boolean).map((p) => {
    const e = p.indexOf("=");
    return e < 0 ? [dec(p), ""] : [dec(p.slice(0, e)), dec(p.slice(e + 1))];
  });
}

export const BASES = [
  { id: "bin", label: "Binary", radix: 2, pre: "0b", digits: /[01]/, allowed: "0 and 1", eg: "101010" },
  { id: "oct", label: "Octal", radix: 8, pre: "0o", digits: /[0-7]/, allowed: "0 to 7", eg: "52" },
  { id: "dec", label: "Decimal", radix: 10, pre: "", digits: /[0-9]/, allowed: "0 to 9", eg: "42" },
  { id: "hex", label: "Hex", radix: 16, pre: "0x", digits: /[0-9a-fA-F]/, allowed: "0 to 9 and a to f", eg: "2a" },
];
// → { value:BigInt } | { title, fix }
export function parseBase(text, base) {
  let s = text.replace(/[\s_,]/g, "");
  const neg = s[0] === "-";
  if (neg || s[0] === "+") s = s.slice(1);
  if (base.pre && s.toLowerCase().startsWith(base.pre)) s = s.slice(2);
  if (!s) return { title: "No digits yet", fix: `Type a ${base.label.toLowerCase()} number, like ${base.eg}.` };
  if (s.length > 2000) return { title: "Number too long", fix: "This tool handles up to 2,000 digits." };
  const bad = [...s].find((c) => !base.digits.test(c));
  if (bad === "." && base.id === "dec") return { title: "Whole numbers only", fix: "Remove the decimal point and what follows it." };
  if (bad) return { title: `"${bad}" is not a ${base.label.toLowerCase()} digit`, fix: `${base.label} numbers use ${base.allowed}.` };
  const v = BigInt(base.pre + s);
  return { value: neg ? -v : v };
}
