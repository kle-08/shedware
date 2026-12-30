const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n) => String(n).padStart(2, "0");
export const MAX_MS = 8.64e15;

export function utcText(t) {
  const d = new Date(t);
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
}
export function localText(t) {
  const d = new Date(t), off = -d.getTimezoneOffset(), a = Math.abs(off);
  if (Number.isNaN(off)) return "";
  const zone = "UTC" + (off < 0 ? "-" : "+") + Math.floor(a / 60) + (a % 60 ? ":" + p2(Math.floor(a % 60)) : "");
  return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} at ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} (${zone})`;
}
export const isoText = (t) => new Date(t).toISOString().replace(".000Z", "Z");

export function span(ms) {
  const s = Math.floor(Math.abs(ms) / 1000);
  const [n, u] = s < 60 ? [s, "second"] : s < 3600 ? [Math.floor(s / 60), "minute"] : s < 172800 ? [Math.floor(s / 3600), "hour"]
    : s < 63072000 ? [Math.floor(s / 86400), "day"] : [Math.floor(s / 31557600), "year"];
  return `${n.toLocaleString("en-US")} ${u}${n === 1 ? "" : "s"}`;
}
export function relative(t, now) {
  if (Math.abs(t - now) < 1000) return "Right now";
  return t < now ? span(now - t) + " ago" : "In " + span(t - now);
}

// ISO 8601 date or date-time. No zone given = UTC. → { t } | { error }
export function parseIso(s) {
  const m = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(s);
  if (!m) return { error: "Use the form 2026-01-01T00:00:00Z. The time and the zone are optional." };
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4] ?? 0, m[5] ?? 0, m[6] ?? 0].map(Number);
  if (mo < 1 || mo > 12) return { error: `There is no month ${m[2]}. Months go from 01 to 12.` };
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const max = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d < 1 || d > max) return { error: `${MONTHS[mo - 1]} ${y} has ${max} days, so day ${m[3]} does not exist.` };
  if (h > 23 || mi > 59 || sec > 59) return { error: "The time has to be between 00:00:00 and 23:59:59." };
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, mi, sec, m[7] ? Number(m[7].padEnd(3, "0").slice(0, 3)) : 0);
  let t = dt.getTime();
  if (m[8] && m[8].toUpperCase() !== "Z") {
    const zh = Number(m[8].slice(1, 3)), zm = Number(m[8].slice(-2));
    if (zh > 14 || zm > 59) return { error: `${m[8]} is not a real time zone offset.` };
    t -= (m[8][0] === "-" ? -1 : 1) * (zh * 60 + zm) * 60000;
  }
  return Number.isFinite(t) ? { t } : { error: "That date is outside the supported range." };
}
