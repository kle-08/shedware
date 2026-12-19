// The OS language ("vi" | "en") for every shell module, the kernel layer included. Deliberately tiny and
// dependency-free: kernel.js, sandbox.js, verify.js and theme.js import it, so it must load even when the
// presentation (app.js + the big string table in i18n.js) is broken — safe mode still speaks the owner's
// language. The setting itself lives on the server (shell.lang); the presentation calls setLang() when it
// reads it, and the last known value is kept in localStorage so the next boot starts in the right language
// before the server has answered.
const KEY = "pai.lang";
/** The language of a shell that has not been told one yet. The only place the shell names it (the
 *  orchestrator has the same single place in i18n/i18n.mjs). */
export const DEFAULT_LANG = "en";
const norm = (l) => (l === "vi" || l === "en" ? l : DEFAULT_LANG);
let lang = DEFAULT_LANG;
try {
  lang = norm(localStorage.getItem(KEY));
} catch {
  /* storage is unavailable (private mode, quota): go on without it */
}
/**
 * The first of the browser's languages the OS speaks, else the default (a fresh OS adopts it once — app.js).
 * @param {readonly string[]} [langs] the browser's languages, best first
 * @returns {"vi"|"en"}
 */
export const browserLang = (langs = globalThis.navigator?.languages || [globalThis.navigator?.language || ""]) => {
  for (const l of langs || []) {
    const base = String(l || "")
      .toLowerCase()
      .split("-")[0];
    if (base === "vi" || base === "en") return base;
  }
  return DEFAULT_LANG;
};

const subs = new Set();

export const getLang = () => lang;

/** Run `fn` whenever the language changes (for text that was put on screen before the language was known). */
export const onLang = (fn) => {
  subs.add(fn);
};

/** @param {string} next */
export const setLang = (next) => {
  const to = norm(next);
  if (to === lang) return;
  lang = to;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  for (const fn of subs) {
    try {
      fn(lang);
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
  }
};

/**
 * Build a translator over a table of `key: { en, vi }` (English is the source; a language with no text for a
 * key falls back to it). `t(key, vars)` picks the entry for the current
 * language and fills `{name}` from vars; `{n|one|many}` picks a word by vars.n (1 → one, else many). An
 * unknown key comes back as the key itself.
 * @param {Record<string, {vi:string, en:string}>} table
 * @returns {(key:string, vars?:Record<string, unknown>) => string}
 */
export const makeT = (table) => (key, vars) => {
  const e = table[key];
  if (!e) return key;
  // The current language, else English (the source), else whatever the entry has.
  const s = e[lang] ?? e[DEFAULT_LANG] ?? Object.values(e)[0] ?? key;
  if (!vars) return s;
  return s.replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (m, k, one, many) => {
    if (!(k in vars)) return m;
    return one === undefined ? String(vars[k]) : Number(vars[k]) === 1 ? one : many;
  });
};
