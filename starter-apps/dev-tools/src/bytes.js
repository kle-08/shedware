// UTF-8, Base64 and SHA-256: the runtime has no atob and no crypto.
const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);
export const byteLen = (s) => enc.encode(s).length;

// Strict: returns null when the bytes are not valid UTF-8 text.
export function fromUtf8(b) {
  const out = [];
  for (let i = 0; i < b.length;) {
    const c = b[i++];
    if (c < 0x80) { out.push(String.fromCharCode(c)); continue; }
    const more = c >= 0xc2 && c <= 0xdf ? 1 : c >= 0xe0 && c <= 0xef ? 2 : c >= 0xf0 && c <= 0xf4 ? 3 : 0;
    if (!more) return null;
    let cp = c & (0x3f >> more);
    for (let k = 0; k < more; k++) {
      const d = b[i++];
      if (d === undefined || (d & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (d & 0x3f);
    }
    if ((more === 2 && cp < 0x800) || (more === 3 && cp < 0x10000) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    out.push(String.fromCodePoint(cp));
  }
  return out.join("");
}

const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function b64encode(b) {
  const out = [];
  for (let i = 0; i < b.length; i += 3) {
    const v = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out.push(ABC[v >> 18] + ABC[(v >> 12) & 63] + (i + 1 < b.length ? ABC[(v >> 6) & 63] : "=") + (i + 2 < b.length ? ABC[v & 63] : "="));
  }
  return out.join("");
}
export const urlSafe = (s) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Accepts standard and URL-safe alphabets, whitespace, and missing padding.
// → { bytes } | { pos, char, padded } (bad character) | { short:true } (cut off)
export function b64decode(s) {
  const out = [];
  let v = 0, bits = 0, n = 0, pad = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) continue;
    if (c === "=" && n > 0 && pad < 2) { pad++; continue; }
    const x = c === "-" ? 62 : c === "_" ? 63 : ABC.indexOf(c);
    if (x < 0 || pad) return { pos: i, char: String.fromCodePoint(s.codePointAt(i)), padded: pad > 0 };
    n++; v = ((v << 6) | x) & 0xffffff; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((v >> bits) & 255); }
  }
  if (n % 4 === 1 || (pad && (n + pad) % 4 !== 0)) return { short: true };
  return { bytes: Uint8Array.from(out) };
}
export const hex = (b, sep = "") => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(sep);

// SHA-256 constants: fractional bits of the square and cube roots of the first primes.
const K = [], H0 = [];
const frac = (x) => ((x - Math.floor(x)) * 4294967296) | 0;
for (let p = 2; K.length < 64; p++) {
  let prime = true;
  for (let d = 2; d * d <= p; d++) if (p % d === 0) { prime = false; break; }
  if (!prime) continue;
  if (H0.length < 8) H0.push(frac(Math.sqrt(p)));
  K.push(frac(Math.cbrt(p)));
}
const rr = (x, n) => (x >>> n) | (x << (32 - n));
export function sha256(msg) {
  const len = msg.length, total = ((len + 72) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(msg); m[len] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(total - 8, Math.floor(len / 536870912)); dv.setUint32(total - 4, (len << 3) >>> 0);
  const h = Int32Array.from(H0), w = new Int32Array(64);
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getInt32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      w[i] = w[i - 16] + w[i - 7] + (rr(x, 7) ^ rr(x, 18) ^ (x >>> 3)) + (rr(y, 17) ^ rr(y, 19) ^ (y >>> 10));
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
  }
  const out = new Uint8Array(32), od = new DataView(out.buffer);
  h.forEach((x, i) => od.setInt32(i * 4, x));
  return out;
}
