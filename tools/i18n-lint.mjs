// Finds Vietnamese text hardcoded outside the translation tables, so nothing a user reads is stuck in one
// language. Usage: node tools/i18n-lint.mjs [file…]   (no args = every shell + orchestrator source file)
// A line with Vietnamese letters is fine when it is: a comment; a table entry (`vi: "…"`); marked
// `i18n-ok` (with the reason); or between `i18n-ok-begin` and `i18n-ok-end` (e.g. example user phrases
// inside an English model prompt). Test files and message tables (orchestrator/messages/) are skipped.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { sourceFiles } from "../orchestrator/lib/source-files.mjs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const VI = /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i;
const SKIP =
  /(-test\.mjs|test-env\.mjs|\/e2e\/|\/messages\/|\/node_modules\/|\/registry\/|\/workspace\/|\/apps\/|mario-baseline\.mjs|net-mock\.mjs|orchestrator\/tests\/)/;

const defaults = () => [
  ...readdirSync(join(ROOT, "host-web/js"))
    .filter((f) => /\.(js|mjs)$/.test(f))
    .map((f) => join(ROOT, "host-web/js", f)),
  join(ROOT, "host-web/index.html"),
  join(ROOT, "host-web/sw.js"),
  join(ROOT, "host-web/serve.mjs"),
  // Every source file of the orchestrator, in whatever folder (new modules are TypeScript, AUDIT.md §4 rule
  // 4), plus the eval fixtures. Prompts are English text for a model and mark their example phrases with
  // i18n-ok-begin/end.
  ...sourceFiles().map((f) => join(ROOT, "orchestrator", f)),
  ...readdirSync(join(ROOT, "orchestrator/evals"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(ROOT, "orchestrator/evals", f)),
];

/** @param {string} file @returns {Array<{line:number, text:string}>} */
export const lintFile = (file) => {
  const hits = [];
  let allowed = false,
    block = false;
  readFileSync(file, "latin1")
    .split("\n")
    .forEach((raw, i) => {
      const line = Buffer.from(raw, "latin1").toString("utf8");
      if (line.includes("i18n-ok-begin")) {
        allowed = true;
        return;
      }
      if (line.includes("i18n-ok-end")) {
        allowed = false;
        return;
      }
      const trimmed = line.trim();
      if (block) {
        if (trimmed.includes("*/")) block = false;
        return;
      }
      if (trimmed.startsWith("/*") && !trimmed.includes("*/")) {
        block = true;
        return;
      }
      if (allowed || !VI.test(line)) return;
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("<!--")) return;
      if (line.includes("i18n-ok") || /\bvi:\s*["'`(]/.test(line)) return;
      // Vietnamese only in a trailing comment is fine too.
      const code = line.replace(/\s\/\/ .*$/, "");
      if (!VI.test(code)) return;
      hits.push({ line: i + 1, text: trimmed.slice(0, 150) });
    });
  return hits;
};

/** Every default source file's hits, as one list. @returns {Array<{file:string, line:number, text:string}>} */
export const lintSources = () =>
  defaults()
    .filter((f) => !SKIP.test(f))
    .flatMap((f) => lintFile(f).map((h) => ({ file: relative(ROOT, f), ...h })));

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const files = (process.argv.length > 2 ? process.argv.slice(2).map((f) => join(process.cwd(), f)) : defaults()).filter(
    (f) => !SKIP.test(f),
  );
  let total = 0;
  for (const f of files) {
    const hits = lintFile(f);
    total += hits.length;
    if (hits.length) console.log(`${relative(ROOT, f)}: ${hits.length}`);
    if (process.env.I18N_VERBOSE || process.argv.length > 2) for (const h of hits) console.log(`  ${h.line}: ${h.text}`);
  }
  console.log(`\n${total} hardcoded Vietnamese line(s) in ${files.length} file(s)`);
  process.exit(total ? 1 : 0);
}
