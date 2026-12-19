// Runs INSIDE the engine, before the app (bridge.mjs evaluates this text there; build-loader.mjs inlines it).
// A bare engine is the language and nothing else. This adds what an app may fairly expect to be there:
// text encoding (storage holds bytes), a console, timer functions that exist but never fire, and enough of
// Intl to show a number, an amount of money, a date or a time in English or Vietnamese. Without the last
// one, toLocaleString() would quietly print 1234567.891 for every locale.
(() => {
  const g = globalThis;
  const b2s = (u) => {
    let s = "";
    for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode.apply(null, u.subarray(i, i + 4096));
    return s;
  };
  const s2b = (s) => {
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  };

  // ── text encoding (UTF-8 only) ──
  g.TextEncoder = class TextEncoder {
    get encoding() {
      return "utf-8";
    }
    encode(input = "") {
      const s = String(input);
      const out = [];
      for (let i = 0; i < s.length; i++) {
        let c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(i + 1) - 0xdc00);
          i++;
        } else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return new Uint8Array(out);
    }
  };
  g.TextDecoder = class TextDecoder {
    get encoding() {
      return "utf-8";
    }
    decode(input) {
      if (input === undefined) return "";
      const u = input instanceof Uint8Array ? input : new Uint8Array(input.buffer || input);
      let s = "";
      for (let i = 0; i < u.length; ) {
        const b = u[i++];
        let c = 0xfffd;
        if (b < 0x80) c = b;
        else if (b >= 0xc2 && b < 0xe0 && i < u.length) c = ((b & 31) << 6) | (u[i++] & 63);
        else if (b >= 0xe0 && b < 0xf0 && i + 1 < u.length) {
          c = ((b & 15) << 12) | ((u[i] & 63) << 6) | (u[i + 1] & 63);
          i += 2;
        } else if (b >= 0xf0 && b < 0xf5 && i + 2 < u.length) {
          c = ((b & 7) << 18) | ((u[i] & 63) << 12) | ((u[i + 1] & 63) << 6) | (u[i + 2] & 63);
          i += 3;
        }
        if (c > 0xffff) {
          c -= 0x10000;
          s += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
        } else s += String.fromCharCode(c);
      }
      return s;
    }
  };

  // ── the boundary: values cross to the host as JSON; bytes travel as a string of byte-sized characters ──
  g.__pai_enc = (v) => JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? { $bytes: b2s(x) } : x));
  g.__pai_dec = (s) =>
    s === undefined ? undefined : JSON.parse(s, (k, x) => (x && typeof x === "object" && typeof x.$bytes === "string" ? s2b(x.$bytes) : x));

  // ── console → the app's log; timers that never fire ──
  const say =
    (level) =>
    (...a) => {
      try {
        g.__pai_call("log", "write", JSON.stringify([level, a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")]));
      } catch {
        /* the app has no log interface: its console says nothing */
      }
    };
  g.console = { log: say("info"), info: say("info"), debug: say("info"), warn: say("warn"), error: say("error") };
  // The app runs only when the OS calls it, so a timer could never fire. The functions exist so that calling
  // one is not an error; the first call of each says so in the app's log. Periodic work uses the OS timer tick.
  const warned = {};
  const neverFires = (name) => () => {
    if (!warned[name]) g.console.warn(name + "() does NOT fire in this runtime: drive periodic work from the {source:\"timer\"} tick instead");
    warned[name] = true;
    return 0;
  };
  const never = () => 0;
  g.setTimeout = neverFires("setTimeout");
  g.setInterval = neverFires("setInterval");
  g.clearTimeout = never;
  g.clearInterval = never;
  g.queueMicrotask = (f) => void Promise.resolve().then(f);
  g.structuredClone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  // ── Intl, as far as an app's screen needs it ──
  // How a locale writes numbers: [group separator, decimal separator]. Anything not listed is written as English.
  const NUM = { en: [",", "."], vi: [".", ","], de: [".", ","], es: [".", ","], it: [".", ","], pt: [".", ","], id: [".", ","], nl: [".", ","], tr: [".", ","], fr: [" ", ","], ru: [" ", ","], pl: [" ", ","], sv: [" ", ","], ja: [",", "."], zh: [",", "."], ko: [",", "."] };
  // [symbol, digits after the decimal point]
  const CUR = { USD: ["$", 2], EUR: ["€", 2], GBP: ["£", 2], JPY: ["¥", 0], CNY: ["CN¥", 2], KRW: ["₩", 0], VND: ["₫", 0], INR: ["₹", 2], AUD: ["A$", 2], CAD: ["CA$", 2], CHF: ["CHF", 2], SGD: ["S$", 2], THB: ["฿", 2], IDR: ["Rp", 0], PHP: ["₱", 2], MYR: ["RM", 2], HKD: ["HK$", 2], TWD: ["NT$", 2], BRL: ["R$", 2], MXN: ["MX$", 2] };
  const NAMES = {
    en: {
      months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
      days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
      am: "AM",
      pm: "PM",
    },
    vi: {
      months: ["tháng 1", "tháng 2", "tháng 3", "tháng 4", "tháng 5", "tháng 6", "tháng 7", "tháng 8", "tháng 9", "tháng 10", "tháng 11", "tháng 12"],
      days: ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"],
      am: "SA",
      pm: "CH",
    },
  };
  // The short forms of a compact number: [at least, suffix], largest first.
  const COMPACT = {
    en: [
      [1e12, "T"],
      [1e9, "B"],
      [1e6, "M"],
      [1e3, "K"],
    ],
    vi: [
      [1e9, "\u00a0T"],
      [1e6, "\u00a0Tr"],
      [1e3, "\u00a0N"],
    ],
  };
  const langOf = (locales) => String((Array.isArray(locales) ? locales[0] : locales) || "en").toLowerCase().split(/[-_]/)[0];
  const tagOf = (locales) => String((Array.isArray(locales) ? locales[0] : locales) || "en-US");

  /** |n| with at most `max` and at least `min` digits after the point. */
  const fixed = (n, min, max) => {
    let [int, frac = ""] = Math.abs(n).toFixed(max).split(".");
    while (frac.length > min && frac.endsWith("0")) frac = frac.slice(0, -1);
    return frac ? int + "." + frac : int;
  };
  class NumberFormat {
    constructor(locales, o = {}) {
      this.tag = tagOf(locales);
      this.lang = langOf(locales);
      this.o = o;
    }
    resolvedOptions() {
      return { locale: this.tag, ...this.o };
    }
    format(value) {
      const n = Number(value);
      if (!isFinite(n)) return isNaN(n) ? "NaN" : n > 0 ? "∞" : "-∞";
      const o = this.o;
      const [group, point] = NUM[this.lang] || NUM.en;
      const cur = o.style === "currency" ? CUR[String(o.currency || "USD").toUpperCase()] || [String(o.currency).toUpperCase() + " ", 2] : null;
      let x = o.style === "percent" ? n * 100 : n;
      let suffix = "";
      if (o.notation === "compact") {
        const steps = COMPACT[this.lang] || COMPACT.en;
        const hit = steps.find(([v]) => Math.abs(x) >= v);
        if (hit) {
          x /= hit[0];
          suffix = hit[1];
        }
      }
      const dflt = cur ? cur[1] : o.style === "percent" ? 0 : o.notation === "compact" ? (Math.abs(x) < 10 && suffix ? 1 : 0) : 3;
      const min = o.minimumFractionDigits ?? Math.min(cur ? cur[1] : 0, o.maximumFractionDigits ?? Infinity);
      const max = Math.max(min, o.maximumFractionDigits ?? Math.max(dflt, min));
      const [int, frac] = fixed(x, min, max).split(".");
      const grouped = o.useGrouping === false ? int : int.replace(/\B(?=(\d{3})+(?!\d))/g, group);
      let body = grouped + (frac ? point + frac : "") + suffix;
      if (o.style === "percent") body += this.lang === "en" || this.lang === "ja" || this.lang === "zh" || this.lang === "ko" ? "%" : " %";
      if (cur) body = this.lang === "en" || this.lang === "ja" || this.lang === "zh" || this.lang === "ko" ? cur[0] + body : body + " " + cur[0].trim();
      return (n < 0 ? "-" : "") + body;
    }
  }

  const pad = (n) => String(n).padStart(2, "0");
  const STYLES = {
    date: { full: { weekday: "long", year: "numeric", month: "long", day: "numeric" }, long: { year: "numeric", month: "long", day: "numeric" }, medium: { year: "numeric", month: "short", day: "numeric" }, short: { year: "2-digit", month: "numeric", day: "numeric" } },
    time: { full: { hour: "numeric", minute: "2-digit", second: "2-digit" }, long: { hour: "numeric", minute: "2-digit", second: "2-digit" }, medium: { hour: "numeric", minute: "2-digit", second: "2-digit" }, short: { hour: "numeric", minute: "2-digit" } },
  };
  class DateTimeFormat {
    constructor(locales, o = {}) {
      this.tag = tagOf(locales);
      this.lang = langOf(locales);
      let f = { ...o };
      if (o.dateStyle) f = { ...f, ...STYLES.date[o.dateStyle] };
      if (o.timeStyle) f = { ...f, ...STYLES.time[o.timeStyle] };
      if (!["weekday", "year", "month", "day", "hour", "minute", "second"].some((k) => f[k])) f = { ...f, year: "numeric", month: "numeric", day: "numeric" };
      this.o = f;
    }
    resolvedOptions() {
      return { locale: this.tag, timeZone: this.o.timeZone || "local", ...this.o };
    }
    format(value) {
      const d = value === undefined ? new Date() : new Date(value);
      if (isNaN(d.getTime())) throw new RangeError("Invalid time value");
      const o = this.o;
      const names = NAMES[this.lang] || NAMES.en;
      const vi = names === NAMES.vi;
      const utc = String(o.timeZone || "").toUpperCase() === "UTC";
      const at = (local, world) => (utc ? d[world]() : d[local]());
      const Y = at("getFullYear", "getUTCFullYear"),
        M = at("getMonth", "getUTCMonth"),
        D = at("getDate", "getUTCDate"),
        W = at("getDay", "getUTCDay"),
        h = at("getHours", "getUTCHours"),
        m = at("getMinutes", "getUTCMinutes"),
        s = at("getSeconds", "getUTCSeconds");
      // English outside the US writes the day first, and two digits for a numeric day and month.
      const british = this.lang === "en" && /-(gb|au|nz|in|ie|za)$/i.test(this.tag);
      const two = (k) => o[k] === "2-digit" || (british && o.month !== "long" && o.month !== "short" && !!o.year && !!o.month && !!o.day);
      const year = o.year ? (o.year === "2-digit" ? pad(Y % 100) : String(Y)) : "";
      const day = o.day ? (two("day") ? pad(D) : String(D)) : "";
      const weekday = o.weekday ? (o.weekday === "long" ? names.days[W] : vi ? (W === 0 ? "CN" : "Th " + (W + 1)) : names.days[W].slice(0, 3)) : "";
      const word = o.month === "long" || o.month === "short";
      const month = !o.month ? "" : o.month === "long" ? names.months[M] : o.month === "short" ? (vi ? "thg " + (M + 1) : names.months[M].slice(0, 3)) : two("month") ? pad(M + 1) : String(M + 1);
      let date = "";
      if (word) {
        // English: "Mon, Jan 17, 2027"; Vietnamese: "Th 2, 17 thg 1, 2027"
        if (vi) date = [weekday, [day, month].filter(Boolean).join(" "), year].filter(Boolean).join(", ");
        else if (british) date = [weekday, [day, month, year].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        else date = [weekday, [[month, day].filter(Boolean).join(" "), year].filter(Boolean).join(day ? ", " : " ")].filter(Boolean).join(", ");
      } else if (month || day || year) {
        const lang = this.lang;
        const parts = lang === "en" && !british ? [month, day, year] : lang === "ja" || lang === "zh" || lang === "ko" ? [year, month, day] : [day, month, year];
        date = parts.filter(Boolean).join(lang === "de" || lang === "ru" || lang === "pl" || lang === "tr" ? "." : "/");
        if (weekday) date = weekday + ", " + date;
      } else date = weekday;
      let time = "";
      if (o.hour || o.minute || o.second) {
        const h12 = o.hour12 ?? (o.hourCycle ? o.hourCycle === "h12" || o.hourCycle === "h11" : this.lang === "en" && !british);
        const hh = h12 ? ((h + 11) % 12) + 1 : h;
        const bits = [];
        if (o.hour) bits.push(o.hour === "2-digit" || (!h12 && (o.minute || o.second)) ? pad(hh) : String(hh));
        if (o.minute) bits.push(o.hour || o.minute === "2-digit" ? pad(m) : String(m));
        if (o.second) bits.push(o.minute || o.second === "2-digit" ? pad(s) : String(s));
        time = bits.join(":") + (h12 && o.hour ? " " + (h < 12 ? names.am : names.pm) : "");
      }
      return [date, time].filter(Boolean).join(vi && date && time ? " " : date && time ? ", " : "");
    }
  }
  g.Intl = {
    NumberFormat,
    DateTimeFormat,
    getCanonicalLocales: (l) => (Array.isArray(l) ? l.map(String) : l === undefined ? [] : [String(l)]),
  };
  Number.prototype.toLocaleString = function (locales, options) {
    return new NumberFormat(locales, options).format(this);
  };
  Date.prototype.toLocaleDateString = function (locales, options = {}) {
    const o = { ...options };
    for (const k of ["hour", "minute", "second", "timeStyle"]) delete o[k];
    return new DateTimeFormat(locales, o).format(this);
  };
  Date.prototype.toLocaleTimeString = function (locales, options = {}) {
    const asked = ["hour", "minute", "second", "timeStyle"].some((k) => options[k]);
    const o = asked ? { ...options } : { hour: "numeric", minute: "2-digit", second: "2-digit", ...options };
    for (const k of ["weekday", "year", "month", "day", "dateStyle"]) delete o[k];
    return new DateTimeFormat(locales, o).format(this);
  };
  Date.prototype.toLocaleString = function (locales, options) {
    const has = options && ["weekday", "year", "month", "day", "hour", "minute", "second", "dateStyle", "timeStyle"].some((k) => options[k]);
    return new DateTimeFormat(locales, has ? options : { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", ...options }).format(this);
  };
})();
