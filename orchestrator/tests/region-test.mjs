// A fresh OS takes its language and region from the browser (host-web/js/lang.js, region.js), and the region
// reaches the build prompts and the master, so apps stop guessing a currency or a time zone from the language.
// Pure. Run: node orchestrator/tests/region-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { browserLang } from "../../host-web/js/lang.js";
import { browserRegion } from "../../host-web/js/region.js";
import { regionOf, regionText } from "../i18n/i18n.mjs";
import { regionRule } from "../prompts/build/prompts.ts";
import { buildMasterPrompt } from "../prompts/master/build.ts";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// ── the language: the first the OS speaks, else English ──
ok(browserLang(["vi-VN", "en-US"]) === "vi", "a Vietnamese browser gets Vietnamese");
ok(browserLang(["fr-FR", "en-GB"]) === "en", "the first spoken language wins (French is skipped)");
ok(browserLang(["de-DE", "ja"]) === "en", "a browser in languages the OS does not speak gets English");
ok(browserLang([]) === "en", "a browser that says nothing gets English");

// ── the region, from the browser's own settings ──
const us = browserRegion({ locale: "en-US", timeZone: "America/New_York" });
ok(
  us.country === "US" && us.currency === "USD" && us.timeZone === "America/New_York" && us.from === "browser",
  "en-US: US, USD",
  JSON.stringify(us),
);
const vn = browserRegion({ locale: "vi-VN", timeZone: "Asia/Ho_Chi_Minh" });
ok(vn.country === "VN" && vn.currency === "VND", "vi-VN: VN, VND", JSON.stringify(vn));
const de = browserRegion({ locale: "de-DE", timeZone: "Europe/Berlin" });
ok(de.country === "DE" && de.currency === "EUR", "de-DE: EUR", JSON.stringify(de));
const bare = browserRegion({ locale: "en", timeZone: "UTC" });
ok(bare.country === "US", "a locale with no region part takes its language's likely one (en → US)", JSON.stringify(bare));
const odd = browserRegion({ locale: "en-AQ", timeZone: "UTC" });
ok(odd.country === "AQ" && odd.currency === "", "a country with no known currency leaves it empty for the owner", JSON.stringify(odd));

// ── stored, read, and said to the models ──
const fakeEntities = (region) => ({ shellSettings: () => ({ data: { lang: "en", region } }) });
ok(
  regionOf(fakeEntities(us))?.currency === "USD" && regionOf(fakeEntities(undefined)) === null,
  "the stored region reads back, none is null",
);
ok(
  regionText(us) === "country US, currency USD, time zone America/New_York, locale en-US",
  "the region as a model reads it",
  regionText(us),
);
const rule = regionRule({ region: vn }).join("\n");
ok(rule.includes("currency VND") && rule.includes("Asia/Ho_Chi_Minh") && /Never infer/.test(rule), "a build is told the owner's region");
ok(regionRule({ region: null }).length === 0, "no region: the build prompt says nothing about it");
const master = buildMasterPrompt({ region: regionText(de) });
ok(master.includes("Owner's region") && master.includes("currency EUR"), "the master is told the owner's region");

// ── English is the source: the shell's lookup falls back to it, and the page's pre-boot text is English ──
{
  const { makeT, setLang, getLang } = await import("../../host-web/js/lang.js");
  const t = makeT({ both: { vi: "Xin chào", en: "Hello" }, enOnly: { en: "Only English" } });
  const before = getLang();
  setLang("vi");
  ok(t("both") === "Xin chào" && t("enOnly") === "Only English", "a key with no Vietnamese text shows the English one");
  setLang(before);
  const { I18N } = await import("../../host-web/js/i18n.js");
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../../host-web/index.html", import.meta.url), "utf8");
  ok(/<html lang="en">/.test(html), "the shell page declares English before the script sets the OS language");
  const unesc = (s) =>
    s
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<");
  const wrong = [];
  for (const m of html.matchAll(/<[a-z][^>]*\sdata-i18n="([^"]+)"[^>]*>([^<]*)</g))
    if (I18N[m[1]] && unesc(m[2]) !== I18N[m[1]].en) wrong.push(m[1]);
  for (const [d, a] of [
    ["data-i18n-title", "title"],
    ["data-i18n-aria", "aria-label"],
    ["data-i18n-ph", "placeholder"],
  ])
    for (const tag of html.match(/<[a-z][^>]*>/g) || []) {
      const k = tag.match(new RegExp(`${d}="([^"]+)"`));
      const v = tag.match(new RegExp(`\\s${a}="([^"]*)"`));
      if (k && v && I18N[k[1]] && unesc(v[1]) !== I18N[k[1]].en) wrong.push(k[1]);
    }
  ok(wrong.length === 0, "every pre-boot text in the page is the English entry of its key", wrong.join(", "));
}

// ── dates and times the shell draws follow the OS language (the `locale` entry), not one fixed locale ──
{
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL("../../host-web/js/", import.meta.url);
  const fixed = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js") && x !== "i18n.js")) {
    const src = readFileSync(new URL(f, dir), "utf8");
    const re = /toLocale(?:Time|Date)?String\(\s*["'`][A-Za-z-]+["'`]|toLocale(?:Time|Date)?String\([^)\n]*\?\s*"[a-z]{2}-[A-Z]{2}"/g;
    for (const m of src.matchAll(re)) fixed.push(`${f}: ${m[0]}`);
  }
  ok(fixed.length === 0, "no shell file formats a date or a time in a fixed locale", fixed.join(" | "));
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
