// docs/routes.md is generated from http/routes.ts; this keeps it current and keeps the "checks" column honest.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_SIGNED, LOCAL, TOKEN, renderRoutesDoc, routes } from "../../tools/routes-doc.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};
const all = routes();
ok(all.length >= 100, `the route list is read from the code (${all.length} routes)`);
const paths = new Set(all.map((r) => r.path));
const ghost = [...DEVICE_SIGNED, ...TOKEN, ...LOCAL].filter((p) => !paths.has(p));
ok(ghost.length === 0, `every route listed as checked exists${ghost.length ? " — missing: " + ghost.join(", ") : ""}`);
ok(
  readFileSync(join(HERE, "..", "docs", "routes.md"), "utf8") === renderRoutesDoc(),
  "docs/routes.md matches the code (run: node tools/routes-doc.mjs)",
);

// A route listed as device-signed must reach code that verifies a signature. The handler for each is named in
// routes.ts on the route's line (or the lines right after); that handler's module must call verifyWith.
const src = readFileSync(join(HERE, "http", "routes.ts"), "utf8");
const modules = [
  "files/uploads.ts",
  "files/thumbs.ts",
  "services/services.ts",
  "llm/provider-setting.ts",
  "approvals/approvals.ts",
  "apps/admin.ts",
  "skins/skins.ts",
  "integrations/connectors.ts",
  "integrations/bucket-media.ts",
  "http/routes.ts",
].map((f) => ({ f, text: readFileSync(join(HERE, f), "utf8") }));
const unsigned = [];
for (const p of DEVICE_SIGNED) {
  // The route's entry in the ROUTES table: from its key to the next key.
  const at = src.search(new RegExp(`"(GET|POST) ${p.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}": async`));
  const rest = src.slice(at + 10);
  const next = rest.search(/\n\s*"(GET|POST) \/[^"]*": async/);
  const chunk = at < 0 ? "" : src.slice(at, at + 10 + (next > 0 ? next : 900));
  const handler = (chunk.match(/\b(handle\w+)\(/) || [])[1];
  const inline = /verify(With|Device)\(/.test(chunk);
  const def = handler && modules.find((m) => new RegExp(`const ${handler} = `).test(m.text));
  const body = def ? def.text.slice(def.text.search(new RegExp(`const ${handler} = `))).slice(0, 2500) : "";
  if (!inline && !/verify(With|Device)\(/.test(body)) unsigned.push(`${p} (${handler || "?"})`);
}
ok(
  unsigned.length === 0,
  `every route listed as device-signed verifies a signature${unsigned.length ? " — NOT FOUND for: " + unsigned.join(", ") : ""}`,
);

// A route listed as taking the local token must check it before it does anything.
const unchecked = [...LOCAL].filter((p) => {
  const at = src.indexOf(`"POST ${p}": async`);
  return at < 0 || !/localTokenValid\(/.test(src.slice(at, at + 300));
});
ok(
  unchecked.length === 0,
  `every route listed as local checks the local token${unchecked.length ? " — NOT FOUND for: " + unchecked.join(", ") : ""}`,
);

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
