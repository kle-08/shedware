// Deterministic tests for the server-side translation layer (no model call, no server): the i18n.mjs helpers,
// and every message table under orchestrator/messages/ (both languages present, English really English,
// the same {placeholders} on both sides). A new table must be added to TABLES below.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { makeT, setOsLang, osLang, fill, normLang, langName } from "../i18n/i18n.mjs";
import { lintSources } from "../../tools/i18n-lint.mjs";
import { MESSAGES as SERVER } from "../i18n/messages/server.mjs";
import { MESSAGES as CORE } from "../i18n/messages/core.mjs";
import { MESSAGES as PIPELINE } from "../i18n/messages/pipeline.mjs";
import { MESSAGES as BUILDER } from "../i18n/messages/builder.mjs";

const TABLES = { server: SERVER, core: CORE, pipeline: PIPELINE, builder: BUILDER };

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

// ── helpers ──
const VI_LETTERS = /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i;
const holes = (s) => [...new Set([...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(",");

check("fill replaces every {hole} it has a value for", fill("{a} + {b} = {a}{b}", { a: 1, b: "x" }) === "1 + x = 1x");
check("fill keeps a {hole} with no value visible", fill("{a} {missing}", { a: 1 }) === "1 {missing}");
check("fill without vars returns the template", fill("{a}") === "{a}");
check("fill turns null/undefined into an empty string", fill("[{a}{b}]", { a: null, b: undefined }) === "[]");
check("fill does not re-expand a value that looks like a hole", fill("{a}", { a: "{b}", b: "no" }) === "{b}");
check("fill is safe with $ in a value", fill("{a}", { a: "$& $1" }) === "$& $1");

check(
  "normLang: en and vi are themselves, anything else is the default (English)",
  normLang("en") === "en" && normLang("vi") === "vi" && normLang("fr") === "en" && normLang(undefined) === "en",
);

const t = makeT({ hello: { vi: "Chào {name}", en: "Hello {name}" }, viOnly: { vi: "chỉ tiếng Việt" } });
setOsLang("vi");
check("the default language is Vietnamese", osLang() === "vi" && t("hello", { name: "A" }) === "Chào A");
check("an unknown key returns the key", t("no.such.key", { name: "A" }) === "no.such.key");
check("a per-call language overrides the OS language", t("hello", { name: "A" }, "en") === "Hello A" && osLang() === "vi");
setOsLang("en");
check("setOsLang switches every later call", osLang() === "en" && t("hello", { name: "A" }) === "Hello A");
check("a per-call override works the other way too", t("hello", { name: "A" }, "vi") === "Chào A");
check("an entry with no English still says what it has (Vietnamese)", t("viOnly") === "chỉ tiếng Việt");
check("langName follows the OS language and a per-call override", langName() === "English" && langName("vi") === "Vietnamese");
setOsLang("something-else");
check(
  "an unknown language falls back to English",
  osLang() === "en" && t("hello", { name: "A" }) === "Hello A" && langName() === "English",
);
setOsLang("vi");

// ── tables ──
for (const [tableName, table] of Object.entries(TABLES)) {
  const keys = Object.keys(table);
  check(`${tableName}: has entries`, keys.length > 0);
  const noBoth = keys.filter((k) => typeof table[k]?.vi !== "string" || typeof table[k]?.en !== "string" || !table[k].vi || !table[k].en);
  check(`${tableName}: every entry has vi and en`, noBoth.length === 0, noBoth.slice(0, 5).join(", "));
  const viInEn = keys.filter((k) => VI_LETTERS.test(String(table[k]?.en || "")));
  check(`${tableName}: no Vietnamese letters in en`, viInEn.length === 0, viInEn.slice(0, 5).join(", "));
  const holeDiff = keys.filter((k) => holes(table[k]?.vi) !== holes(table[k]?.en));
  check(`${tableName}: vi and en use the same {placeholders}`, holeDiff.length === 0, holeDiff.slice(0, 5).join(", "));
  const badKey = keys.filter((k) => !/^[A-Za-z0-9_.-]+$/.test(k));
  check(`${tableName}: keys are plain identifiers`, badKey.length === 0, badKey.slice(0, 5).join(", "));
}

// ── the server table through the real translator ──
const ts = makeT(SERVER);
check("server: Vietnamese line is the original wording", ts("build.start", { name: "Ghi chú" }, "vi") === "Dựng Ghi chú…");
check("server: English line", ts("build.start", { name: "Notes" }, "en") === "Building Notes…");
check(
  "server: status words exist for every request status the log prints",
  ["published", "awaiting_approval", "awaiting_feedback", "failed", "exists", "queued", "no_change"].every((s) => SERVER[`status.${s}`]),
);
check(
  "server: vault lock reasons exist for every lock kind",
  ["generated", "system", "unused"].every((k) => SERVER[`vault.lock.${k}`]),
);

// ── nothing a user reads is hardcoded in one language (the same scan as `node tools/i18n-lint.mjs`) ──
const left = lintSources();
check(
  "no hardcoded Vietnamese outside the tables (shell + orchestrator sources)",
  left.length === 0,
  left
    .slice(0, 5)
    .map((h) => `${h.file}:${h.line}`)
    .join(", "),
);

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
