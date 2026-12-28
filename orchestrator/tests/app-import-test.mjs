// Import an app from a folder (build/import.ts): the folder goes through the same gates as a build and ends
// on the owner's approval; no model is called at any point, and a folder that does not pass is refused.
import { TEST_REGISTRY, TEST_WEB_APPS } from "./test-env.mjs"; // FIRST: redirect build outputs to temp
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromReport, specFromRequest } from "../build/builder.mjs";
import { deleteApp, finalizeApproval, heal, process_, restoreApp, revertApp } from "../build/pipeline.mjs";
import { createBuildFlow } from "../build/flow.ts";
import { createBuildControl } from "../build/build-control.mjs";
import { readImport } from "../build/import.ts";
import { issueLocalToken, localTokenFile, localTokenValid } from "../security/local-token.ts";
import { generateKeyPairSync, createPrivateKey, sign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

let pass = 0,
  fail = 0;
const check = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra && !cond ? "  — " + extra : ""}`);
};

ensureKeys();
const device = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const deviceSign = (msg) => {
  const ts = Date.now();
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), createPrivateKey(device.privateKey)).toString("base64")}`;
};

// The folders to import: the shell's JavaScript fixture app under another id, and broken copies of it.
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "..", "host-web", "e2e", "fixtures", "apps", "gate-js");
const base = join(tmpdir(), `pai-import-${process.pid}`);
const SOURCE = readFileSync(join(FIXTURE, "src", "app.js"), "utf8");
const manifest = (id, extra = "") =>
  [
    `id = "${id}"`,
    `name = { en = "Brought In", vi = "Mang Vào" }`,
    `version = "0.3.2"`,
    `tier = "view"`,
    `lang = "js"`,
    extra,
    ``,
    `[capabilities]`,
    `storage = "own"`,
    ``,
  ].join("\n");
const folder = (name, { id = name, toml, source = SOURCE } = {}) => {
  const dir = join(base, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "manifest.toml"), toml ?? manifest(id));
  if (source !== null) writeFileSync(join(dir, "src", "app.js"), source);
  return dir;
};

// ── what a folder must be ──
const good = folder("brought-in");
writeFileSync(join(good, "secret.txt"), "not part of an app"); // anything else in the folder is not read
const info = readImport(good);
check(
  "a folder with manifest.toml and src/app.js is read: id, version, names",
  info.ok && info.id === "brought-in" && info.version === "0.3.2" && info.names.en === "Brought In" && info.names.vi === "Mang Vào",
  JSON.stringify(info),
);
const refused = (name, r, rx) => check(`refused: ${name}`, r.ok === false && rx.test(r.error), JSON.stringify(r));
refused("a relative path", readImport("brought-in"), /absolute/);
refused("a folder without manifest.toml", readImport(base), /manifest\.toml/);
refused("a folder without src/app.js", readImport(folder("no-source", { source: null })), /src\/app\.js/);
refused("a Rust app", readImport(folder("rusty", { toml: manifest("rusty").replace('lang = "js"', "") })), /JavaScript/);
refused("an id that is not an app id", readImport(folder("bad-id", { id: "../etc" })), /not an app id/);
{
  const dir = folder("linked", { source: null });
  symlinkSync(join(good, "secret.txt"), join(dir, "src", "app.js"));
  refused("a source file that is a link", readImport(dir), /link|plain|regular/i);
}

// ── the import is a build: gates, then the owner's approval; the model is never called ──
const db = openDb(join(base, "import.db"));
const ctx = { db, specFromRequest, pending: new Map(), lang: () => "en" };
let modelCalls = 0;
const said = [];
const jobs = [];
const makeFlow = (extra = {}) =>
  createBuildFlow({
    db,
    ctx,
    builder: async () => {
      modelCalls++;
      throw new Error("the build agent was called for an import");
    },
    useAgent: true,
    inflight: new Set(),
    builds: createBuildControl(),
    entities: { workspaces: () => [] },
    broadcast: (m) => (m.type === "job-result" ? jobs.push(m.result) : m.type === "reply" ? said.push(m.text) : 0),
    logActivity: () => {},
    sayDone: (t) => said.push(t),
    statusText: (s) => s,
    notifyOwner: () => {},
    pinAppWidget: () => {},
    tx: (k) => k,
    ...extra,
  });
const flow = makeFlow();
const waitFor = async (cond, ms = 120000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return cond();
};

const queued = flow.importApp({ dir: good });
check(
  "the import is queued as a build of that app",
  queued.ok && queued.app_id === "brought-in" && queued.version === "0.3.2",
  JSON.stringify(queued),
);
await waitFor(() => jobs.length === 1);
const res = jobs[0] || {};
check(
  "it ends waiting for the owner's approval, like any new app",
  res.status === "awaiting_approval" && res.signer === "owner",
  `${res.status} ${res.error || ""}`,
);
check(
  "…under the folder's own version and names",
  res.spec?.version === "0.3.2" && res.spec?.nameEn === "Brought In" && res.spec?.nameVi === "Mang Vào",
);
check("…with the permissions its manifest asks for", res.caps?.storage === "own", JSON.stringify(res.caps));
check("nothing is installed before the approval", !existsSync(join(TEST_WEB_APPS, "brought-in")) && !db.latestVersion("brought-in"));
const bundle = join(TEST_REGISTRY, "brought-in", "0.3.2");
check("the code is the folder's, byte for byte", existsSync(bundle) && readFileSync(join(bundle, "src", "app.js"), "utf8") === SOURCE);
check("nothing of the starter template ships with it (its flows)", !existsSync(join(bundle, "web", "flows.json")));
check("a file the import does not name is not taken", !existsSync(join(bundle, "secret.txt")));

const twice = flow.importApp({ dir: good });
check(
  "while it waits for approval, the same app is not imported a second time",
  twice.ok === false && /waiting for approval/.test(twice.error),
  JSON.stringify(twice),
);

const requestId = [...ctx.pending.keys()][0];
const done = finalizeApproval(
  ctx,
  requestId,
  { decision: "approve", signature: deviceSign(`${requestId}:${res.bundleHash}:approve`) },
  device.publicKey,
);
const installed = existsSync(join(TEST_WEB_APPS, "brought-in", "manifest.json"))
  ? JSON.parse(readFileSync(join(TEST_WEB_APPS, "brought-in", "manifest.json"), "utf8"))
  : {};
check(
  "approved: installed, owner-signed, as a JavaScript app",
  done.ok && done.signer === "owner" && installed.version === "0.3.2" && installed.lang === "js" && installed.name?.en === "Brought In",
  JSON.stringify(done.error || installed),
);

check(
  "…and the shell is told which install it is",
  !!installed.install && installed.install === db.latestVersion("brought-in").install,
  installed.install,
);

const again = flow.importApp({ dir: good });
check("an id that is installed is not imported over", again.ok === false && /already installed/.test(again.error), JSON.stringify(again));

// ── an approval installs the bundle whose hash the owner signed, or nothing (issue #164) ──
{
  const id = "waiting-app";
  const waits = async () => {
    jobs.length = 0;
    flow.importApp({ dir: folder(id) });
    await waitFor(() => jobs.length === 1);
    return { requestId: [...ctx.pending.keys()][0], ...jobs[0] };
  };
  const approve = (card) =>
    finalizeApproval(
      ctx,
      card.requestId,
      { decision: "approve", signature: deviceSign(`${card.requestId}:${card.bundleHash}:approve`) },
      device.publicKey,
    );
  const nothing = () => !ctx.pending.size && !db.latestVersion(id) && !existsSync(join(TEST_WEB_APPS, id));
  let card = await waits();
  const source = join(card.bundleDir, "src", "app.js");
  // The same new app asked for again while its card waits: a new app always has the same first version.
  const { ok: _ok, ...importInfo } = readImport(folder("other-source", { id, source: SOURCE + "\n// another build\n" }));
  let built = false;
  const again = await process_(ctx, { id: 4242, kind: "create_app", app_id: id, text: "x", importInfo }, () => (built = true));
  check(
    "a new app that waits for approval is not built a second time",
    again.status === "failed" && /approval/.test(again.error) && !built && ctx.pending.size === 1,
    `${again.status} ${again.error || ""}`,
  );
  check("…so its bundle is as it was built", readFileSync(source, "utf8") === SOURCE);
  // Should the folder change all the same, the signature does not cover what is there.
  writeFileSync(source, SOURCE + "\n// not what was built\n");
  const changed = approve(card);
  check(
    "a bundle that changed after it was built is not installed",
    !changed.ok && /no longer/.test(changed.error),
    JSON.stringify(changed),
  );
  check("…and its card is gone", nothing());
  card = await waits();
  rmSync(card.bundleDir, { recursive: true });
  const gone = approve(card);
  check("nor one whose folder is gone", !gone.ok && /no longer/.test(gone.error) && nothing(), JSON.stringify(gone));
  card = await waits();
  check("an untouched one is", approve(card).ok && db.latestVersion(id)?.signed_by === "owner");
}

// ── an app that is deleted while a new version of it is built stays deleted ──
{
  const id = "brought-in";
  const there = () => !!db.latestVersion(id) || existsSync(join(TEST_WEB_APPS, id)) || existsSync(join(TEST_REGISTRY, id));
  let edits = 0; // every edit differs from the last: an unchanged source ends as "no change", before a bundle is made
  /** Writes a changed app, as an agent would, after `first`. Marked as an import: a failed gate ends it. */
  const editor = (first = () => {}, source = `${SOURCE}\n// edit ${++edits}\n`) =>
    Object.assign(
      async (_spec, worktree) => {
        first();
        writeFileSync(join(worktree, "src", "app.js"), source);
      },
      { imported: true },
    );
  const edit = (builder) => process_(ctx, { kind: "modify_app", app_id: id, text: "x" }, builder);
  const plain = await edit(editor());
  check("a change to an installed app is published", plain.status === "published", `${plain.status} ${plain.error || ""}`);
  // A revert grants what the old version was recorded with, not what a file in its folder asks for (issue #164).
  const newer = plain.spec.version;
  const capsNow = () => db.latestVersion(id).caps;
  const back = revertApp({ db, appId: id, toVersion: "0.3.2" });
  check("an earlier version is reverted to", back.ok && db.latestVersion(id).version === "0.3.2", JSON.stringify(back));
  const recorded = JSON.parse(db.getVersion(id, newer).caps);
  const kept = join(TEST_REGISTRY, id, newer, "manifest.toml");
  const asBuilt = readFileSync(kept, "utf8");
  writeFileSync(kept, asBuilt + '\n[capabilities.net]\nhosts = ["api.example.com"]\n\n[capabilities.data]\nread = ["expense"]\n');
  const wider = revertApp({ db, appId: id, toVersion: newer });
  const shown = JSON.parse(readFileSync(join(TEST_WEB_APPS, id, "manifest.json"), "utf8")).capabilities;
  check(
    "a version whose folder asks for more gets what it was recorded with",
    wider.ok && isDeepStrictEqual(JSON.parse(capsNow()), recorded) && isDeepStrictEqual(shown, { storage: "own" }),
    `${JSON.stringify(wider)} ${capsNow()} ${JSON.stringify(shown)}`,
  );
  writeFileSync(kept, asBuilt);
  // A row that a restore before 2026-12 encoded twice (capsObject).
  db._db.prepare("UPDATE registry SET caps = ? WHERE app_id = ? AND version = '0.3.2'").run(JSON.stringify(JSON.stringify(recorded)), id);
  const twiceEncoded = revertApp({ db, appId: id, toVersion: "0.3.2" });
  check("so does one whose row was encoded twice", twiceEncoded.ok && isDeepStrictEqual(JSON.parse(capsNow()), recorded), capsNow());
  revertApp({ db, appId: id, toVersion: newer });
  const remove = () => deleteApp(db, id);
  const late = await edit(editor(remove));
  check("not when the app was deleted meanwhile", late.status === "failed" && !there(), `${late.status} ${late.error || ""}`);
  check("and the app can be restored", restoreApp(db, id).ok && there());
  const broken = await edit(editor(remove, "export const init = () => {"));
  check("the same when that build fails", broken.status === "failed" && !there(), broken.status);
  restoreApp(db, id);
  const fixed = await heal({ ...ctx, specFromReport }, { app_id: id, error: "trap" }, editor(remove));
  check("and for a repair", fixed.status === "failed" && !there(), fixed.status);
  restoreApp(db, id);
  // Deleted and made again meanwhile: the build was of the one that is gone.
  const other = () => {
    remove();
    db.addVersion({ appId: id, version: "0.1.0", caps: {}, signedBy: "owner", bundleDir: "/x", name: id });
  };
  const crossed = await edit(editor(other));
  check(
    "nor over another app of its id",
    crossed.status === "failed" && db.latestVersion(id).version === "0.1.0",
    `${crossed.status} ${crossed.error || ""}`,
  );
  db.deleteApp(id);
  restoreApp(db, id);
}

// ── a folder that does not pass is refused; it is not sent to a model to be fixed ──
jobs.length = 0;
const broken = flow.importApp({ dir: folder("broken-app", { source: "export const init = () => {" }) });
await waitFor(() => jobs.length === 1);
check(
  "source that cannot be packaged: the import fails with the reason",
  broken.ok && jobs[0]?.status === "failed" && /build failed/.test(jobs[0]?.error || ""),
  JSON.stringify(jobs[0] || broken).slice(0, 300),
);
check("…and leaves nothing behind", !ctx.pending.size && !existsSync(join(TEST_WEB_APPS, "broken-app")) && !db.latestVersion("broken-app"));

jobs.length = 0;
const greedy = `import { get as fetchIt } from 'pai:os/net@0.1.0';\n` + SOURCE;
flow.importApp({ dir: folder("greedy-app", { source: greedy }) });
await waitFor(() => jobs.length === 1);
check(
  "code that uses what its manifest does not ask for: refused",
  jobs[0]?.status === "failed" && /net/.test(jobs[0]?.error || ""),
  JSON.stringify(jobs[0]).slice(0, 300),
);

// ── after the install: a check that fails is reported, and no repair build is started ──
said.length = 0;
const checking = makeFlow({
  flowCheck: async () => ({ bad: true, ran: 1, failures: [{ name: "opens a deck", reason: "nothing happened" }] }),
});
// (`canvas` skips the trial run in a real browser, which this test does not start.)
await checking.verifyAndReport({ ...done.spec, canvas: true }, "brought-in", "Brought In");
check("a failing flow of an imported app is reported as such", said.includes("import.flow"), said.join(" | "));
check("the build agent was never called", modelCalls === 0, String(modelCalls));

// ── the local token ──
check("no token is valid before one is issued", !localTokenValid("") && !localTokenValid("anything"));
issueLocalToken();
const token = readFileSync(localTokenFile(), "utf8");
check("the token is written for the owner of the process only", (statSync(localTokenFile()).mode & 0o777) === 0o600 && token.length >= 40);
check(
  "the issued token is accepted, another is not",
  localTokenValid(token) && !localTokenValid(token.slice(0, -1) + (token.endsWith("A") ? "E" : "A")) && !localTokenValid(null),
);
issueLocalToken();
check("a new start ends the old token", !localTokenValid(token));

// ── the pictures an app asks for are made once its build has passed (build/pictures.ts, docs/graphics.md) ──
{
  const { createPictureOrders } = await import("../build/pictures.ts");
  const { createAppPictures } = await import("../files/app-pictures.ts");
  const appPictures = createAppPictures({ mediaSecret: "s", tx: (k) => k });
  const asked = [];
  const png = (tag) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(tag)]);
  // The picture maker is a stand-in: the first picture is made, the second is refused by the provider.
  const maker = {
    make: async (ask) => {
      asked.push(ask.purpose);
      return asked.length === 1
        ? { ok: true, png: png(ask.purpose) }
        : { ok: false, reason: "blocked", error: "the provider refuses this account" };
    },
  };
  ctx.makePictures = createPictureOrders({ maker, appPictures }).fulfil;
  const dir = folder("with-pictures");
  writeFileSync(
    join(dir, "pictures.json"),
    JSON.stringify({
      style: "flat",
      pictures: [
        { name: "hero", shows: "a hero" },
        { name: "hero-walk", shows: "the hero walking", frames: 4, like: "hero" },
      ],
    }),
  );
  const before = jobs.length;
  said.length = 0;
  const q = flow.importApp({ dir });
  await waitFor(() => jobs.length === before + 1);
  const r = jobs[before] || {};
  check(
    "an app that lists pictures still ends on the owner's approval",
    q.ok && r.status === "awaiting_approval",
    `${r.status} ${r.error || ""}`,
  );
  check("the list travels with the bundle", existsSync(join(TEST_REGISTRY, "with-pictures", "0.3.2", "pictures.json")));
  check("the picture that could be made is kept for the app", appPictures.read("with-pictures", "hero")?.equals(png("hero")) === true);
  check(
    "the result says what was made and what was not",
    r.pictures?.made?.join() === "hero" && r.pictures?.failed?.[0]?.name === "hero-walk",
    JSON.stringify(r.pictures),
  );
  check("…and so does the chat", said.includes("pictures.made") && said.includes("pictures.notMade"), said.join(" | "));
  const badDir = folder("bad-pictures");
  writeFileSync(join(badDir, "pictures.json"), JSON.stringify({ pictures: [{ name: "x", shows: "x", frames: 3 }] }));
  const b2 = jobs.length;
  flow.importApp({ dir: badDir });
  await waitFor(() => jobs.length === b2 + 1);
  check(
    "a list that cannot be read fails the build, with the reason",
    jobs[b2]?.status === "failed" && /pictures\.json.*frames/.test(jobs[b2]?.error || ""),
    JSON.stringify(jobs[b2]?.error),
  );
  delete ctx.makePictures;
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
