// Quantities, units and the arithmetic. Every linear factor is the unit's exact size in the group's base unit.
const LBF = 4.4482216152605; // 0.45359237 kg x 9.80665 m/s2
const MMHG = 133.322387415;
const GAL = 3.785411784;

// unit: [symbol, name, factor]
const g = (id, sym, name, from, to, raw, units) => ({
  id, sym, name, from, to, raw, units: units.map(([s, n, k]) => ({ s, n, k })),
});

export const GROUPS = [
  g("length", "L", "Length", "mi", "km", "1", [
    ["µm", "micrometer", 1e-6], ["mm", "millimeter", 0.001], ["cm", "centimeter", 0.01], ["m", "meter", 1],
    ["km", "kilometer", 1000], ["in", "inch", 0.0254], ["ft", "foot", 0.3048], ["yd", "yard", 0.9144],
    ["mi", "mile", 1609.344], ["nmi", "nautical mile", 1852],
  ]),
  g("mass", "m", "Mass", "lb", "kg", "1", [
    ["mg", "milligram", 1e-6], ["g", "gram", 0.001], ["kg", "kilogram", 1], ["t", "metric ton", 1000],
    ["oz", "ounce", 0.028349523125], ["lb", "pound", 0.45359237], ["st", "stone", 6.35029318], ["US ton", "short ton", 907.18474],
  ]),
  g("temperature", "T", "Temperature", "°F", "°C", "72", [
    ["°C", "Celsius", 1], ["°F", "Fahrenheit", 1], ["K", "kelvin", 1],
  ]),
  g("volume", "V", "Volume", "US gal", "l", "1", [
    ["ml", "milliliter", 0.001], ["l", "liter", 1], ["m³", "cubic meter", 1000],
    ["tsp", "US teaspoon", GAL / 768], ["tbsp", "US tablespoon", GAL / 256], ["fl oz", "US fluid ounce", GAL / 128],
    ["cup", "US cup", GAL / 16], ["pt", "US pint", GAL / 8], ["qt", "US quart", GAL / 4], ["US gal", "US gallon", GAL],
  ]),
  g("area", "A", "Area", "ft²", "m²", "100", [
    ["mm²", "sq millimeter", 1e-6], ["cm²", "sq centimeter", 1e-4], ["m²", "square meter", 1], ["ha", "hectare", 1e4],
    ["km²", "sq kilometer", 1e6], ["in²", "square inch", 0.00064516], ["ft²", "square foot", 0.09290304],
    ["yd²", "square yard", 0.83612736], ["ac", "acre", 4046.8564224], ["mi²", "square mile", 2589988.110336],
  ]),
  // base: metre per hour, so that every factor here is exact
  g("speed", "v", "Speed", "mph", "km/h", "60", [
    ["m/s", "meter / second", 3600], ["km/h", "kilometer / hour", 1000], ["ft/s", "foot / second", 1097.28],
    ["mph", "mile / hour", 1609.344], ["kn", "knot", 1852],
  ]),
  g("pressure", "p", "Pressure", "psi", "kPa", "32", [
    ["Pa", "pascal", 1], ["hPa", "hectopascal", 100], ["kPa", "kilopascal", 1000], ["MPa", "megapascal", 1e6],
    ["bar", "bar", 1e5], ["atm", "atmosphere", 101325], ["psi", "pound / sq inch", LBF / 0.00064516],
    ["mmHg", "mm of mercury", MMHG], ["inHg", "inch of mercury", MMHG * 25.4],
  ]),
  g("energy", "E", "Energy", "kcal", "kJ", "100", [
    ["J", "joule", 1], ["kJ", "kilojoule", 1000], ["cal", "calorie (4.184 J)", 4.184], ["kcal", "kilocalorie", 4184],
    ["Wh", "watt-hour", 3600], ["kWh", "kilowatt-hour", 3.6e6], ["BTU", "BTU (IT)", 1055.05585262],
    ["ft·lbf", "foot-pound", 0.3048 * LBF], ["eV", "electronvolt", 1.602176634e-19],
  ]),
  g("data", "D", "Data", "GB", "GiB", "1", [
    ["bit", "1/8 byte", 0.125], ["B", "byte", 1],
    ["kB", "1000 bytes", 1e3], ["MB", "1000² bytes", 1e6], ["GB", "1000³ bytes", 1e9], ["TB", "1000⁴ bytes", 1e12],
    ["KiB", "1024 bytes", 1024], ["MiB", "1024² bytes", 1024 ** 2], ["GiB", "1024³ bytes", 1024 ** 3], ["TiB", "1024⁴ bytes", 1024 ** 4],
  ]),
  g("time", "t", "Time", "h", "min", "1.5", [
    ["µs", "microsecond", 1e-6], ["ms", "millisecond", 0.001], ["s", "second", 1], ["min", "minute", 60], ["h", "hour", 3600],
    ["d", "day", 86400], ["wk", "week", 604800], ["yr", "365.25 days", 31557600],
  ]),
];
export const groupOf = (id) => GROUPS.find((x) => x.id === id);
export const unitOf = (grp, s) => grp.units.find((u) => u.s === s);

const toC = { "°C": (x) => x, "°F": (x) => ((x - 32) * 5) / 9, K: (x) => x - 273.15 };
const fromC = { "°C": (c) => c, "°F": (c) => (c * 9) / 5 + 32, K: (c) => c + 273.15 };

export function convert(grp, from, to, x) {
  if (from === to) return x;
  if (grp.id === "temperature") {
    const y = fromC[to](toC[from](x));
    return Math.abs(y) < 1e-9 ? 0 : y; // offsets leave float dust around zero
  }
  const a = unitOf(grp, from).k, b = unitOf(grp, to).k;
  return a >= b ? x * (a / b) : x / (b / a);
}
export const belowAbsoluteZero = (grp, from, x) => grp.id === "temperature" && toC[from](x) < -273.15 - 1e-9;

// Text -> { kind: "ok" | "empty" | "bad" | "huge", x }
export function parse(raw) {
  let s = String(raw ?? "").replace(/[\s_\u00a0\u202f]/g, "").replace(/[−–]/g, "-");
  if (/^[+-]?[.,]?$/.test(s)) return { kind: "empty" };
  if (/^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d*)?(e[+-]?\d*)?$/i.test(s)) s = s.replace(/,/g, "");
  else if (!s.includes(".")) s = s.replace(",", "."); // a lone comma from a phone keypad is a decimal comma
  s = s.replace(/e[+-]?$/i, ""); // an exponent still being typed
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return { kind: "bad" };
  const x = Number(s);
  return Number.isFinite(x) ? { kind: "ok", x: x === 0 ? 0 : x } : { kind: "huge" };
}

const SUP = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
export const pow10 = (e) => "10" + String(e).split("").map((c) => SUP[c]).join("");
const minus = (s) => s.replace("-", "−");
// Grouped by hand: the runtime's toLocaleString prints float dust (160,934.39999999999418) past ~10 decimals.
const plain = (x) => {
  const [i, d] = String(x).split(".");
  return i.replace(/\B(?=(\d{3})+$)/g, ",") + (d ? "." + d : "");
};

// Number -> { m: mantissa or whole number, e: " × 10ⁿ" or "" }
export function fmt(x, sig = 7, big = 1e9) {
  if (x === 0) return { m: "0", e: "" };
  const r = Math.abs(x) >= 10 ** sig ? Math.round(x) : Number(x.toPrecision(sig));
  if (Math.abs(r) >= big || Math.abs(r) < 1e-3) {
    const [m, e] = x.toExponential(Math.min(sig - 2, 9)).split("e");
    return { m: minus(String(Number(m))), e: " × " + pow10(Number(e)) };
  }
  return { m: minus(plain(r)), e: "" };
}
export const str = (f) => f.m + f.e;

const TEMP_RULE = {
  "°C>°F": "°F = °C × 9/5 + 32", "°F>°C": "°C = (°F − 32) × 5/9",
  "°C>K": "K = °C + 273.15", "K>°C": "°C = K − 273.15",
  "°F>K": "K = (°F − 32) × 5/9 + 273.15", "K>°F": "°F = (K − 273.15) × 9/5 + 32",
};
const digits = (x) => x.toExponential(14).split("e")[0].replace(".", "").replace(/0+$/, "").length;

// The rule in use, written the way round that is exact by definition (1 in = 2.54 cm, also for cm to in).
export function rule(grp, from, to) {
  if (grp.id === "temperature") return TEMP_RULE[from + ">" + to];
  const f = convert(grp, from, to, 1), b = convert(grp, to, from, 1);
  const df = digits(f), db = digits(b);
  const fwd = df === db ? f >= 1 : df < db;
  const v = fwd ? f : b, sci = v < 1e-3 || v >= 1e13;
  const exact = Math.min(df, db) <= (sci ? 10 : 13); // more digits than are shown: say "≈"
  const [p, q] = fwd ? [from, to] : [to, from];
  return `1 ${p} ${exact ? "=" : "≈"} ${str(fmt(v, exact ? 13 : 10, 1e13))} ${q}`;
}
