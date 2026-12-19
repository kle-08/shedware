// Every function the app contract (contracts/wit/world.wit) offers must exist in BOTH runtimes that hand an app
// its imports: the browser SDK (host-web/js/sdk.js) and the server-side runtime (runtime/app-imports.mjs, the
// scheduled runs and the headless checks). jco links an app against every function of an interface it imports,
// so ONE missing function fails instantiate() for every run of that app — the server lacked files.request-photo
// and every scheduled run of an app with a receipt camera died at start (the freelance playthrough).
// Run: node orchestrator/tests/wit-parity-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../config/paths.ts";
import { buildImports } from "../runtime/app-imports.mjs";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// interface -> function names, read from the contract itself
const wit = readFileSync(join(REPO, "contracts", "wit", "world.wit"), "utf8");
const contract = {};
let cur = null;
for (const line of wit.split("\n")) {
  const i = line.match(/^interface ([a-z-]+) \{/);
  if (i) cur = contract[i[1]] = [];
  else if (/^\}/.test(line)) cur = null;
  else if (cur) {
    const f = line.match(/^\s+([a-z][a-z-]*): func\(/);
    if (f) cur.push(f[1]);
  }
}
const camel = (n) => n.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
ok(
  Object.keys(contract).length >= 15 && contract.files?.includes("request-photo"),
  `the contract reads (${Object.keys(contract).length} interfaces)`,
);

// The server-side runtime with every capability granted.
const all = {
  storage: "own",
  scratch: true,
  notify: true,
  data: { read: [], write: [] },
  ai: { tier: "fast" },
  net: { hosts: [] },
  files: { daily_cap: 0 },
  bucket: { name: "b" },
  player: true,
  connector: { name: "c" },
  location: { precise: false },
  context: true,
};
const imports = buildImports({
  post: () => {},
  caps: all,
  pending: new Set(),
  rid: (p) => p + "1",
  entId: () => "ent_1",
  nowIso: () => "",
});
const missingServer = [];
for (const [iface, fns] of Object.entries(contract)) {
  const got = imports[`pai:os/${iface}`];
  for (const fn of fns)
    if (!got || (typeof got[fn] !== "function" && typeof got[camel(fn)] !== "function")) missingServer.push(`${iface}.${fn}`);
}
ok(missingServer.length === 0, "the server-side runtime offers every function of the contract", missingServer.join(", "));
// jco asks for the camelCase spelling of a multi-word function.
const noCamel = [];
for (const [iface, fns] of Object.entries(contract))
  for (const fn of fns.filter((f) => f.includes("-")))
    if (typeof imports[`pai:os/${iface}`]?.[camel(fn)] !== "function") noCamel.push(`${iface}.${camel(fn)}`);
ok(noCamel.length === 0, "…under the name jco looks up (camelCase)", noCamel.join(", "));

// The browser SDK: every function of the contract appears there by name (it builds its table inline).
const sdk = readFileSync(join(REPO, "host-web", "js", "sdk.js"), "utf8");
const missingSdk = [];
for (const [iface, fns] of Object.entries(contract))
  for (const fn of fns) {
    const names = [fn, camel(fn)];
    if (!names.some((n) => new RegExp(`(^|[\\s{,"'])${n}["']?\\s*[:(]`, "m").test(sdk))) missingSdk.push(`${iface}.${fn}`);
  }
ok(missingSdk.length === 0, "the browser SDK names every function of the contract", missingSdk.join(", "));

// The view tags: the browser's renderer (sdk.js VIEW_TAGS) and the contract the fuzz gate checks against
// (contracts/schema/view.schema.json) must list the same ones. The renderer gained <video>/<audio> with the
// player capability and the contract never did; once the gate really fuzzed such apps (B14), every build of a
// music app failed with "schema_error" (the owner's audio-library app, 2026-12-14).
{
  const block = sdk.match(/const VIEW_TAGS = new Set\(\[([\s\S]*?)\]\)/);
  const rendered = new Set(block ? [...block[1].matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]) : []);
  const schema = JSON.parse(readFileSync(join(REPO, "contracts", "schema", "view.schema.json"), "utf8"));
  const find = (o) =>
    o && typeof o === "object" ? (Array.isArray(o.t?.enum) ? o.t.enum : Object.values(o).map(find).find(Boolean)) : null;
  const contract = new Set(find(schema) || []);
  const onlyRendered = [...rendered].filter((t) => !contract.has(t));
  const onlyContract = [...contract].filter((t) => !rendered.has(t));
  ok(rendered.size > 40 && contract.size > 40, `both tag lists read (${rendered.size} rendered, ${contract.size} in the contract)`);
  ok(
    onlyRendered.length === 0 && onlyContract.length === 0,
    "the renderer and the view contract allow the same tags",
    `only rendered: ${onlyRendered.join(",") || "—"}; only in the contract: ${onlyContract.join(",") || "—"}`,
  );
}

const r = imports["pai:os/files"].requestPhoto("receipt");
ok(r && r.tag === "err" && /nobody/.test(r.val), "on the server, asking for a photo answers with an error the app can show");

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
