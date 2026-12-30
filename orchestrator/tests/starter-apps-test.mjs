// The apps that come with the code (apps/starter.ts, issue #142): a new install packages and installs them
// itself, once, without the owner's signature. What that rests on is checked here: the folder is the one the
// code names, it holds nothing that leaves the machine, an install in use is never given them, and an app the
// owner deleted does not come back.
import { TEST_REGISTRY, TEST_WEB_APPS } from "./test-env.mjs"; // FIRST: redirect build outputs to temp
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { makeEntities } from "../storage/entities.mjs";
import { specFromRequest } from "../build/builder.mjs";
import { deleteApp, process_ } from "../build/pipeline.mjs";
import { createBuildFlow } from "../build/flow.ts";
import { createBuildControl } from "../build/build-control.mjs";
import { STARTER_APPS, offMachineCaps, readStarter, starterHash } from "../apps/starter.ts";
import { parseManifestCaps } from "../runtime/capabilities.mjs";
import { paths } from "../config/paths.ts";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let pass = 0,
  fail = 0;
const check = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra && !cond ? "  — " + extra : ""}`);
};

ensureKeys();
const base = join(tmpdir(), `pai-starter-${process.pid}`);
mkdirSync(base, { recursive: true });

// ── the folders in the repository ──
check("six apps come with the code", STARTER_APPS.length === 6, String(STARTER_APPS.length));
for (const app of STARTER_APPS) {
  const info = readStarter(app);
  check(`${app.id}: its folder is the one the list names (hash, id, kind)`, info.ok === true, JSON.stringify(info));
  const toml = readFileSync(paths.starterApps(app.id, "manifest.toml"), "utf8");
  const off = offMachineCaps(parseManifestCaps(toml));
  check(`${app.id}: holds nothing that leaves the machine`, off.length === 0, off.join(", "));
  check(`${app.id}: named in English and Vietnamese`, info.ok && !!info.names.en && !!info.names.vi, JSON.stringify(info.names));
}
check(
  "the three widgets are widgets, with a tile size of their own",
  ["calendar", "units", "clock"].every((id) => {
    const app = STARTER_APPS.find((a) => a.id === id);
    const info = app && readStarter(app);
    return app?.surface === "widget" && info?.ok && !!info.size;
  }),
);

// ── what may not be held ──
const holds = (caps) => offMachineCaps(caps).sort().join(",");
check(
  "own storage, shared local data and scratch are allowed",
  holds({ storage: "own", scratch: true, data: { read: ["x"], write: ["x"] } }) === "",
);
check(
  "the network, a model, a connector, a bucket, files, a notification, the position and a background run are not",
  holds({
    net: { hosts: ["example.com"] },
    ai: { tier: "fast" },
    connector: { name: "mail" },
    bucket: { name: "b" },
    files: {},
    notify: true,
    location: {},
    schedule: { every: "1h" },
    context: {},
  }) === "ai,bucket,connector,context,files,location,net,notify,schedule",
  holds({ net: {}, ai: {}, connector: { name: "m" }, bucket: {}, files: {}, notify: true, location: {}, schedule: {}, context: {} }),
);

// ── a folder that is not the reviewed one ──
const copyOf = (id, name = id) => {
  const dir = join(base, name, id);
  rmSync(dir, { recursive: true, force: true });
  cpSync(paths.starterApps(id), dir, { recursive: true });
  return { dir, root: join(base, name) };
};
const clock = STARTER_APPS.find((a) => a.id === "clock");
const refused = (name, r, rx) => check(`refused: ${name}`, r.ok === false && rx.test(r.error), JSON.stringify(r));
{
  const { dir, root } = copyOf("clock", "changed");
  writeFileSync(join(dir, "src", "app.js"), readFileSync(join(dir, "src", "app.js"), "utf8") + "\n// one more line\n");
  refused("a folder whose source changed", readStarter(clock, root), /not the one that was reviewed/);
}
{
  const { dir, root } = copyOf("clock", "extra");
  writeFileSync(join(dir, "notes.txt"), "x");
  refused("a folder with a file that has no place in it", readStarter(clock, root), /no place/);
}
{
  const { dir, root } = copyOf("clock", "linked");
  rmSync(join(dir, "flows.json"), { force: true });
  symlinkSync(join(paths.starterApps("clock"), "flows.json"), join(dir, "flows.json"));
  refused("a folder with a link in it", readStarter(clock, root), /link|plain|regular/i);
}
refused("a folder that is not there", readStarter(clock, join(base, "nowhere")), /no starter app/);

// ── the install ──
const db = openDb(join(base, "starter.db"));
const entities = makeEntities(db._db);
entities.seedCoreTypes();
entities.seedDefaultShell("en", "setting", true);
check("a new install's shell says the apps are still to come", entities.shellSettings()?.data?.starter === "pending");
const ctx = { db, specFromRequest, pending: new Map(), lang: () => "en" };
let modelCalls = 0;
const said = [];
const events = [];
const activity = [];
const pinned = [];
const flow = createBuildFlow({
  db,
  ctx,
  builder: async () => {
    modelCalls++;
    throw new Error("the build agent was called for a starter app");
  },
  useAgent: true,
  inflight: new Set(),
  builds: createBuildControl(),
  entities,
  broadcast: (m) => (m.type === "reply" ? said.push(m.text) : events.push(m)),
  logActivity: (kind, text) => activity.push(text),
  sayDone: (t) => said.push(t),
  statusText: (s) => s,
  notifyOwner: () => {},
  pinAppWidget: (spec) => spec?.widget && pinned.push(spec.id),
  tx: (k) => k,
});

// A folder that asks for the network, named by its own (matching) hash: built, and refused where it would be installed.
{
  const { dir, root } = copyOf("clock", "greedy");
  writeFileSync(
    join(dir, "manifest.toml"),
    readFileSync(join(dir, "manifest.toml"), "utf8").replace(
      "[capabilities]",
      '[capabilities]\n\n[capabilities.net]\nhosts = ["example.com"]',
    ),
  );
  const out = await flow.installStarterApps([{ id: "clock", surface: "widget", sha256: starterHash(dir) }], root);
  check(
    "a starter app that asks for the network is not installed",
    out[0]?.status === "failed" &&
      /may not hold net/.test(out[0]?.error || "") &&
      !db.latestVersion("clock") &&
      !existsSync(join(TEST_WEB_APPS, "clock")),
    JSON.stringify(out),
  );
}

const out = await flow.installStarterApps();
check("all six are installed", out.length === 6 && out.every((r) => r.status === "published"), JSON.stringify(out));
check(
  "no model was called and nothing was said in the chat",
  modelCalls === 0 && said.length === 0,
  `${modelCalls} ${JSON.stringify(said)}`,
);
check("nothing waits for an approval", ctx.pending.size === 0);
for (const app of STARTER_APPS) {
  const m = existsSync(join(TEST_WEB_APPS, app.id, "manifest.json"))
    ? JSON.parse(readFileSync(join(TEST_WEB_APPS, app.id, "manifest.json"), "utf8"))
    : null;
  const row = db.latestVersion(app.id);
  const sigs = existsSync(join(TEST_WEB_APPS, app.id, "SIGNATURES"))
    ? JSON.parse(readFileSync(join(TEST_WEB_APPS, app.id, "SIGNATURES"), "utf8"))
    : {};
  check(
    `${app.id}: installed under its own version, signed, as ${app.surface === "graphics" ? "a graphics app" : app.surface === "widget" ? "a widget" : "an app"}`,
    !!m &&
      !!row &&
      m.version === row.version &&
      !!sigs.agent &&
      !!sigs.owner &&
      (app.surface === "graphics" ? m.tier === "graphics" : m.lang === "js" && m.tier === "view") &&
      !!m.widget === (app.surface === "widget"),
    JSON.stringify({ m: m && { version: m.version, tier: m.tier, lang: m.lang, widget: m.widget }, row: row?.version }),
  );
  const src = app.surface === "graphics" ? "app.mjs" : "app.js";
  check(
    `${app.id}: the stored source is the folder's, byte for byte`,
    !!row &&
      readFileSync(join(TEST_REGISTRY, app.id, row.version, "src", src), "utf8") ===
        readFileSync(paths.starterApps(app.id, "src", src), "utf8"),
  );
}
check("the three widgets were put on the home board", pinned.sort().join(",") === "calendar,clock,units", pinned.join(","));
check(
  "every device is told of each new app",
  STARTER_APPS.every((a) => events.some((e) => e.type === "version" && e.app === a.id)),
);
check(
  "the notes app declared its data type",
  (entities.allTypes?.() || []).some((t) => t.name === "markdown_note"),
);

// ── once ──
const second = await flow.installStarterApps();
check(
  "asked again, nothing is installed over what is there",
  second.every((r) => r.status === "exists"),
  JSON.stringify(second),
);
await deleteApp(db, "clock");
check("the owner deleted one", !db.latestVersion("clock") && !existsSync(join(TEST_WEB_APPS, "clock")));

// A request that says of itself that it is a starter app is an ordinary request: the word is not taken from it.
{
  const { ok: _ok, ...starter } = readStarter(STARTER_APPS.find((x) => x.id === "clock"));
  const before = modelCalls;
  const request = { kind: "create_app", app_id: "clock", text: "", name: "Clock", lang: "en", surface: "widget", starter, dataTypes: "" };
  const builder = async () => {
    modelCalls++;
    throw new Error("no agent here");
  };
  const res = await process_(ctx, request, builder, {}).catch((e) => ({ status: "failed", error: String(e?.message || e) }));
  check(
    "a request that carries the starter mark itself is built as any request, and nothing is installed",
    modelCalls > before && res.status !== "published" && !db.latestVersion("clock") && !existsSync(join(TEST_WEB_APPS, "clock")),
    JSON.stringify({ status: res.status, error: res.error, calls: modelCalls - before }),
  );
}

// ── the server: it installs them at the first start only, and writes down that it did ──
{
  process.env.PAI_STARTER_APPS = "";
  const dir = join(base, "fresh");
  mkdirSync(dir, { recursive: true });
  const prevDb = process.env.PAI_DB;
  process.env.PAI_DB = join(dir, "fresh.db");
  // The apps folder is shared by this file's instances, so the ids are taken: nothing is installed here, and
  // what is checked is the bookkeeping.
  const { createOrchestrator } = await import("../server.mjs");
  const a = createOrchestrator();
  check("a fresh install's shell is marked", a.entities.shellSettings()?.data?.starter === "pending");
  // The first start could not install one of them (here: its folder is not the reviewed one).
  const broken = STARTER_APPS.map((x) => (x.id === "clock" ? { ...x, sha256: "0".repeat(64) } : x));
  const failed = await a.starterApps(broken);
  check(
    "what could not be installed at the first start is owed, and only that",
    failed.find((r) => r.id === "clock")?.status === "failed" &&
      JSON.stringify(a.entities.shellSettings()?.data?.starter) === JSON.stringify({ left: ["clock"], tries: 1 }),
    JSON.stringify([failed, a.entities.shellSettings()?.data?.starter]),
  );
  const first = await a.starterApps();
  check(
    "the next start installs what is owed, and asks for nothing else",
    first.length === 1 && first[0].id === "clock" && first[0].status === "published",
    JSON.stringify(first),
  );
  check("…and writes down that it was made", a.entities.shellSettings()?.data?.starter === "done");
  check(
    "a widget installed at the start is on the home board",
    a.entities.workspaces().some((w) => w.data.kind === "home" && (w.data.panels || []).some((p) => p.source?.app === "clock")),
  );
  await deleteApp(a.db, "clock");
  check("a later start makes none", (await a.starterApps()).length === 0);
  check("…so an app the owner deleted stays deleted", !a.db.latestVersion("clock") && !existsSync(join(TEST_WEB_APPS, "clock")));
  a.db._db?.close?.();
  // A box that never becomes able to install one stops trying after three starts.
  process.env.PAI_DB = join(dir, "never.db");
  const c = createOrchestrator();
  for (let i = 0; i < 3; i++) await c.starterApps(STARTER_APPS.map((x) => ({ ...x, sha256: "0".repeat(64) })));
  check("after three starts that could not, it is not tried again", c.entities.shellSettings()?.data?.starter === "done");
  c.db._db?.close?.();
  // An install that was in use before this change: its shell carries no mark, and it is given nothing.
  process.env.PAI_STARTER_APPS = "off";
  process.env.PAI_DB = join(dir, "old.db");
  const b = createOrchestrator();
  check(
    "an install without the mark is given nothing",
    b.entities.shellSettings()?.data?.starter === undefined && (await b.starterApps()).length === 0,
  );
  b.db._db?.close?.();
  process.env.PAI_DB = prevDb;
}

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
