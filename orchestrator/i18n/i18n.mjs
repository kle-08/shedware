// Server-side strings a user reads (chat lines, activity log, errors shown in the shell) in the OS language.
// The OS has one owner and one language at a time, so the language is process-wide: the server sets it at
// boot and whenever the owner changes it (setOsLang); every module just asks for a line.
// Each module keeps its own table under orchestrator/messages/ and builds a translator from it:
//   const t = makeT(MESSAGES);   t("build.failed", { name })  →  the line in the OS language
// A table entry is { en: "…{name}…", vi: "…{name}…" }; `{x}` is replaced with vars.x. English is the source
// text, so an unknown language falls back to it; an unknown key returns the key (visible, never a crash).

/** The languages the OS speaks. */
export const LANGS = ["vi", "en"];
/**
 * The language of an install whose owner has not chosen one. THE ONLY PLACE it is written: every other module
 * asks osLang() / langOf() and never names a language itself. (A build once lost its language on the way and
 * a literal fallback further down quietly made every app Vietnamese — AUDIT.md B43, B44.)
 */
export const DEFAULT_LANG = "en";

/** @param {unknown} lang @returns {"vi"|"en"} */
export const normLang = (lang) => (LANGS.includes(/** @type {string} */ (lang)) ? /** @type {"vi"|"en"} */ (lang) : DEFAULT_LANG);

/**
 * The owner's region (locale, time zone, country, currency) stored in the shell settings: taken from the browser
 * the first time the OS was opened (host-web/js/region.js), editable in Settings. null when there is none yet.
 * @returns {{locale?:string, timeZone?:string, country?:string, currency?:string}|null}
 */
export const regionOf = (entities) => {
  const r = entities?.shellSettings?.()?.data?.region;
  return r && typeof r === "object" ? r : null;
};
/** The region as a model reads it, or "" when nothing is known. */
export const regionText = (r) => {
  const parts = [
    r?.country && `country ${r.country}`,
    r?.currency && `currency ${r.currency}`,
    r?.timeZone && `time zone ${r.timeZone}`,
    r?.locale && `locale ${r.locale}`,
  ].filter(Boolean);
  return parts.join(", ");
};

/** The language stored in the shell settings of this entity store (what the owner chose). */
export const langOf = (entities) => normLang(entities?.shellSettings?.()?.data?.lang);

let current = DEFAULT_LANG;
/** @param {unknown} lang */
export const setOsLang = (lang) => {
  current = normLang(lang);
};
/** @returns {"vi"|"en"} */
export const osLang = () => current;

/** @param {string} template @param {Object<string, unknown>} [vars] @returns {string} */
export const fill = (template, vars) =>
  vars ? String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? "") : m)) : String(template);

/**
 * @param {Object<string, {vi:string, en:string}>} table
 * @returns {(key: string, vars?: Object<string, unknown>, lang?: unknown) => string} `lang` overrides the OS language for one call
 */
export const makeT = (table) => (key, vars, lang) => {
  const e = table[key];
  // The language asked for, else the default, else whatever the entry has (an entry written in one language
  // only still says something).
  return e ? fill(e[lang === undefined ? current : normLang(lang)] ?? e[DEFAULT_LANG] ?? Object.values(e)[0], vars) : key;
};

/** Language name for a model prompt's "write the output in …" line. */
export const langName = (lang) => (normLang(lang === undefined ? current : lang) === "en" ? "English" : "Vietnamese");
