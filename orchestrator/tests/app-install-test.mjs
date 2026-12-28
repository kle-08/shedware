// What an app keeps (private files, key/value storage, context pack) belongs to one INSTALL of it, not to its id
// (lib/app-storage.ts): a deleted app that is restored finds it again, another app made under the same id does not,
// and it goes when the deleted app's 30 days in the trash are over (apps/lifecycle.ts pruneTrash). Runs on the
// throwaway local store.   node orchestrator/tests/app-install-test.mjs
import { cleanupTestDirs, TEST_REGISTRY, TEST_WEB_APPS } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAppAdmin } from "../apps/admin.ts";
import { createBuildControl } from "../build/build-control.mjs";
import { finalizeApproval, listTrash, process_, pruneTrash, purgeTrashed, restoreApp } from "../build/pipeline.mjs";
import { dropSnapshot, installToWeb, restoreInstall, snapshotInstall } from "../build/publish.ts";
import { whileBuilding } from "../build/running.ts";
import { paths } from "../config/paths.ts";
import { createAppData } from "../data/app-data.ts";
import { createAppMedia } from "../files/app-media.ts";
import { createUploads } from "../files/uploads.ts";
import { storageFor, storageName } from "../lib/app-storage.ts";
import { createContextStore } from "../master/context-store.mjs";
import { createCapHandlers } from "../runtime/cap-handlers.ts";
import { openDb } from "../storage/db.mjs";
import { makeEntities } from "../storage/entities.mjs";
import { ensureKeys } from "../security/keys.mjs";
import { nukeApp } from "../storage/file.mjs";
import { wipeBlobs } from "../storage/purge.mjs";
import { del as storeDel, getBytes, list as storeList, loadR2, put as storePut } from "../storage/r2.mjs";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
};
const cfg = loadR2();
if (!cfg?.local || !String(cfg.dir).startsWith(tmpdir())) {
  console.log("FAIL  this test only runs on a throwaway local store");
  process.exit(1);
}

ensureKeys(); // a restore may sign (an app in the old JavaScript form)
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pem = publicKey.export({ type: "spki", format: "pem" });
writeFileSync(paths.state("PAI_DEVICE_PUB", "device.pub"), pem);
let ts = Date.now() - 100000; // never the same twice: a signature is accepted once
const signMsg = (msg) => {
  ts++;
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), privateKey).toString("base64")}`;
};

const db = openDb(":memory:");
const entities = makeEntities(db._db);
const pending = new Map();
const ctx = { db, pending };
const builds = createBuildControl();
const settled = [];
const sent = []; // what the admin broadcast
const { handleDelete, handlePurge, handleRestore, handlePurgeApp, handleTrashList } = createAppAdmin({
  db,
  entities,
  storedLang: () => "en",
  broadcast: (e) => sent.push(e),
  logActivity: () => {},
  orphanedTypes: () => [],
  patchShell: () => {},
  removeWidgetsForApp: () => 0,
  restoreWidgetsForApp: () => 0,
  forget: (name) => packs.remove(name),
  pending,
  builds,
  settleNotifs: (tag) => settled.push(tag),
  sayDone: () => {},
  tx: (k) => k,
});
const { handleAppKvGet, handleAppKvSet } = createAppData({ db, entities, tx: (k) => k });
const { handleFileOp } = createCapHandlers({ db, tx: (k) => k });
const packs = createContextStore(paths.state("PAI_CONTEXT_FILE", "context-packs.json"));

/** An installed app, as a publish leaves it. `code`: "" is an app from before installs had codes. */
const install = (id, code) => {
  const bundleDir = paths.registry(id, "0.1.0");
  mkdirSync(join(bundleDir, "web"), { recursive: true });
  writeFileSync(join(bundleDir, "web", "app.js"), "// the app");
  db.addVersion({
    appId: id,
    version: "0.1.0",
    caps: { files: {}, storage: "own" },
    signedBy: "owner",
    bundleDir,
    name: id,
    install: code,
  });
  const spec = { id, version: "0.1.0", nameEn: id, nameVi: id, capabilities: {} };
  installToWeb(spec, bundleDir, "", {}, db.latestVersion(id).install);
  return spec;
};
const manifest = (id) => JSON.parse(readFileSync(join(TEST_WEB_APPS, id, "manifest.json"), "utf8"));
const save = async (id, text) => {
  await handleFileOp("put", { app_id: id, key: "cover.txt", content: text });
  handleAppKvSet({ app_id: id, key: "state", value: Buffer.from(text).toString("base64") });
  packs.set(storageFor(db, { app_id: id }), text);
};
/** What the installed app finds of its own: file, stored key, context pack. */
const kept = async (id) => {
  const kv = handleAppKvGet({ app_id: id }).kv?.state;
  return [
    (await handleFileOp("get", { app_id: id, key: "cover.txt" })).content ?? "-",
    kv ? Buffer.from(kv, "base64").toString() : "-",
    packs.get(storageFor(db, { app_id: id })) || "-",
  ].join(" ");
};
const del = async (id) => {
  await new Promise((res) => setTimeout(res, 2)); // a trash entry is named by its millisecond
  return handleDelete({ app_id: id, signature: signMsg(`delete:${id}`) });
};
const DAY = 86400000;
const newest = (id) =>
  readdirSync(paths.trash())
    .filter((n) => n.startsWith(id + "@"))
    .sort()
    .at(-1);
const ageEntry = (entry, days) => utimesSync(paths.trash(entry), new Date(Date.now() - days * DAY), new Date(Date.now() - days * DAY));
const forget = packs.remove;
const stored = async (folder) => (await getBytes(cfg, `apps/${folder}/cover.txt`)).ok;

// ── one install, many versions ──
install("notes");
const first = db.latestVersion("notes");
ok(/^[0-9a-f]{16}$/.test(first.install), "a new app gets a code of its own", first.install);
ok(manifest("notes").install === first.install, "the shell is told it, in the app's manifest");
db.addVersion({ appId: "notes", version: "0.1.1", caps: { files: {}, storage: "own" }, signedBy: "agent", bundleDir: "/x", name: "notes" });
ok(db.latestVersion("notes").install === first.install, "its next version keeps the code");
db._db.exec("DELETE FROM registry WHERE version = '0.1.1'");

// ── delete, then restore ──
await save("notes", "old");
ok((await kept("notes")) === "old old old", "it finds what it kept", await kept("notes"));
{
  // A refused signature says so by its code, beside the words a shell from before codes knows (issue #140).
  const refused = await handleDelete({ app_id: "notes", signature: "1.bad" });
  ok(
    refused.code === "bad_signature" && /device signature/.test(refused.error) && db.latestVersion("notes"),
    "a bad signature is refused with its code",
    JSON.stringify(refused),
  );
}
ok((await del("notes")).ok && !db.latestVersion("notes"), "the app is deleted");
ok((await kept("notes")) === "- - -", "nothing is read or written under its id then");
ok(!handleAppKvSet({ app_id: "notes", key: "state", value: "eA==" }).ok, "nor kept");
const back = restoreApp(db, "notes");
ok(back.ok && (await kept("notes")) === "old old old", "restored, it finds all of it again", back.error || (await kept("notes")));

// ── another app under the same id ──
await del("notes");
install("notes");
ok(db.latestVersion("notes").install !== first.install, "an app made again under the id is another install");
ok((await kept("notes")) === "- - -", "it finds nothing of the deleted one", await kept("notes"));
await save("notes", "new");
ok(!restoreApp(db, "notes").ok, "the deleted one is not restored over it");
const stale = { app_id: "notes", install: first.install };
ok(
  !handleAppKvGet(stale).ok &&
    !handleAppKvSet({ ...stale, key: "state", value: "eA==" }).ok &&
    !(await handleFileOp("get", { ...stale, key: "cover.txt" })).ok,
  "a window still open on the deleted one reads and writes nothing of the new one",
);
await del("notes");
ok(restoreApp(db, "notes").ok && (await kept("notes")) === "new new new", "of two in the trash, the last deleted comes back with its own");
await del("notes");

// ── the time in the trash: each with its own things ──
const [older, newer] = readdirSync(paths.trash()).sort();
const nameOf = (entry) => storageName(JSON.parse(readFileSync(paths.trash(entry, "meta.json"), "utf8")).row);
const [oldName, newName] = [nameOf(older), nameOf(newer)];
ageEntry(older, 29);
await pruneTrash(db, { forget });
ok(readdirSync(paths.trash()).length === 2 && (await stored(oldName)), "after 29 days an app and what it kept are there");
ageEntry(older, 31);
ok(listTrash().length === 1, "after 30 it can no longer be restored");
const r = await pruneTrash(db, { forget });
ok(r.apps === 1 && r.files === 1, "and it is removed, with its file", JSON.stringify(r));
ok(!(await stored(oldName)) && !db.appKvAll(oldName).length && !packs.has(oldName), "its storage and its context pack too");
ok(
  (await stored(newName)) && restoreApp(db, "notes").ok && (await kept("notes")) === "new new new",
  "the other one of the id loses nothing",
);

// ── restore and delete for good, each signed by the owner's device over its own message (issue #160) ──
install("diary");
await save("diary", "dear");
const diaryName = storageFor(db, { app_id: "diary" });
await del("diary");
let diaryEntry = newest("diary");
ok(
  handleTrashList().apps.some((a) => a.entry === diaryEntry && a.id === "diary"),
  "the trash lists it by its entry, for the owner's list in Settings",
  JSON.stringify(handleTrashList()),
);
ok(
  !handleRestore({ entry: diaryEntry, signature: signMsg("delete:diary") }).ok &&
    !handleRestore({ entry: diaryEntry, signature: signMsg("restore:diary") }).ok,
  "a restore needs a signature over restore:<entry>, not another one",
);
ok(!handleRestore({ entry: "../registry", signature: signMsg("restore:../registry") }).ok, "an entry is never a path");
ok(!db.latestVersion("diary"), "…and without it nothing comes back");
ok(
  handleRestore({ entry: diaryEntry, signature: signMsg(`restore:${diaryEntry}`) }).ok && (await kept("diary")) === "dear dear dear",
  "a signed restore brings it back whole",
  await kept("diary"),
);
await del("diary");
diaryEntry = newest("diary");
ok(
  !(await handlePurgeApp({ entry: diaryEntry, signature: signMsg("delete:diary") })).ok && newest("diary"),
  "deleting for good needs its own signature (not the one of the ordinary delete)",
);
const refusedPurge = await purgeTrashed(db, diaryEntry, { removeFiles: async () => ({ ok: false, error: "refused" }), forget });
ok(
  !refusedPurge.ok && newest("diary") && (await stored(diaryName)) && db.appKvAll(diaryName).length,
  "a store that refuses leaves the entry and what it kept, for another try",
  JSON.stringify(refusedPurge),
);
// A second deleted app of the same id (made again, deleted again): deleting one for good leaves the other.
install("diary");
await save("diary", "second");
const secondName = storageFor(db, { app_id: "diary" });
await del("diary");
const secondEntry = newest("diary");
const gone = await handlePurgeApp({ entry: diaryEntry, signature: signMsg(`delete-for-good:${diaryEntry}`) });
ok(
  gone.ok &&
    !readdirSync(paths.trash()).includes(diaryEntry) &&
    !(await stored(diaryName)) &&
    !db.appKvAll(diaryName).length &&
    !packs.has(diaryName),
  "deleted for good: the entry, its files, its storage and its context pack, at once",
  JSON.stringify(gone),
);
ok(
  newest("diary") === secondEntry && (await stored(secondName)) && db.appKvAll(secondName).length,
  "…and the other deleted app of its id keeps all of it",
);
ok(
  !handleRestore({ entry: diaryEntry, signature: signMsg(`restore:${diaryEntry}`) }).ok,
  "the one deleted for good can no longer be restored",
);
ok(
  sent.some((e) => e.type === "storage-gone" && e.name === diaryName),
  "the devices are told to drop their copy of its storage",
  JSON.stringify(sent.filter((e) => e.type === "storage-gone")),
);
// A restore while its things are being removed is refused: the app would come back empty.
{
  install("slow");
  await save("slow", "kept");
  const slowName = storageFor(db, { app_id: "slow" });
  await del("slow");
  const entry = newest("slow");
  let release;
  const holding = new Promise((res) => (release = res));
  const purging = purgeTrashed(db, entry, {
    removeFiles: async () => {
      await holding;
      return { ok: true, deleted: 1 };
    },
    forget,
  });
  const during = handleRestore({ entry, signature: signMsg(`restore:${entry}`) });
  release();
  const after = await purging;
  ok(!during.ok && !db.latestVersion("slow"), "a restore while it is being deleted for good is refused", JSON.stringify(during));
  ok(after.ok && !db.appKvAll(slowName).length, "…and the delete goes through", JSON.stringify(after));
}
// The storage an app the shell serves with no row uses is never removed with an older deleted app of its id.
{
  const web = join(TEST_WEB_APPS, "plain");
  const serve = () => {
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, "manifest.json"), JSON.stringify({ id: "plain" }));
  };
  serve();
  await del("plain");
  const older = newest("plain");
  serve();
  db.appKvSet("plain", "state", Buffer.from("in use"));
  const logged = [];
  const quiet = createAppAdmin({
    db,
    entities,
    storedLang: () => "en",
    broadcast: () => {},
    logActivity: (_k, text) => logged.push(text),
    orphanedTypes: () => [],
    patchShell: () => {},
    removeWidgetsForApp: () => 0,
    restoreWidgetsForApp: () => 0,
    forget,
    pending,
    builds,
    settleNotifs: () => {},
    sayDone: () => {},
    tx: (k) => k,
  });
  const r = await quiet.handlePurgeApp({ entry: older, signature: signMsg(`delete-for-good:${older}`) });
  ok(db.appKvAll("plain").length === 1, "an older deleted app does not take the storage of the row-less app in use", JSON.stringify(r));
  ok(
    r.ok && logged.join() === "trash.purgedShared",
    "…and the feed says it was deleted, its storage staying with the other",
    logged.join(),
  );
  rmSync(web, { recursive: true, force: true });
}
await handlePurgeApp({ entry: secondEntry, signature: signMsg(`delete-for-good:${secondEntry}`) });
// An app the shell served with no registry row: its storage is found by the install its manifest names.
{
  const web = join(TEST_WEB_APPS, "loose");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "manifest.json"), JSON.stringify({ id: "loose", install: "ffffffffffffffff" }));
  db.appKvSet("loose@ffffffffffffffff", "state", Buffer.from("kept"));
  await del("loose");
  const entry = newest("loose");
  const r = await handlePurgeApp({ entry, signature: signMsg(`delete-for-good:${entry}`) });
  ok(
    r.ok && !db.appKvAll("loose@ffffffffffffffff").length && !newest("loose"),
    "a row-less app deleted for good loses its storage too",
    JSON.stringify(r),
  );
}

// ── apps from before installs had codes ──
install("legacy", "");
ok(manifest("legacy").install === undefined && storageFor(db, { app_id: "legacy" }) === "legacy", "they stay under the plain id");
await save("legacy", "old");
ok(handleAppKvGet({ app_id: "legacy", install: "" }).ok, "the shell says it has no code");
await del("legacy");
install("legacy");
ok((await kept("legacy")) === "- - -", "a new app of the id does not find it", await kept("legacy"));
await del("legacy");
rmSync(paths.trash(newest("legacy")), { recursive: true });
{
  // As the version before this one wrote it: no code in the row.
  const note = paths.trash(newest("legacy"), "meta.json");
  const was = JSON.parse(readFileSync(note, "utf8"));
  delete was.row.install;
  writeFileSync(note, JSON.stringify(was));
}
ok(restoreApp(db, "legacy").ok && (await kept("legacy")) === "old old old", "a restore does", await kept("legacy"));
// Deleted once by the version before this one, installed again without a code: both have the plain id.
await del("legacy");
const shared = newest("legacy");
install("legacy", "");
ageEntry(shared, 31);
await pruneTrash(db, { forget });
ok(
  !existsSync(paths.trash(shared)) && (await kept("legacy")) === "old old old",
  "an old entry does not take what an installed app has too",
);
{
  const file = join(tmpdir(), `pai-install-${process.pid}.db`);
  const old = new DatabaseSync(file);
  old.exec(
    "CREATE TABLE registry (app_id TEXT NOT NULL, version TEXT NOT NULL, caps TEXT NOT NULL, signed_by TEXT NOT NULL, bundle_dir TEXT NOT NULL, name TEXT, created_at TEXT NOT NULL, PRIMARY KEY (app_id, version)); INSERT INTO registry VALUES ('a', '1', '{}', 'owner', '/x', 'a', '2026')",
  );
  old.close();
  const now = openDb(file);
  now.addVersion({ appId: "a", version: "2", caps: {}, signedBy: "owner", bundleDir: "/x", name: "a" });
  ok(
    now.latestVersion("a").version === "2" && now.latestVersion("a").install === "",
    "a database from before is taken over, and its apps get no code",
  );
  now._db.close();
  rmSync(file);
}

// ── an app the shell serves that has no row in the registry: it kept its storage by id, and keeps it ──
{
  const web = join(TEST_WEB_APPS, "drifted");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "manifest.json"), JSON.stringify({ id: "drifted" }));
  db.appKvSet("drifted", "state", Buffer.from("before"));
  const read = () => Buffer.from(handleAppKvGet({ app_id: "drifted", install: "" }).kv?.state || "", "base64").toString();
  ok(read() === "before", "it finds what it kept before installs had codes", read());
  ok(
    handleAppKvSet({ app_id: "drifted", install: "", key: "state", value: Buffer.from("after").toString("base64") }).ok &&
      read() === "after",
    "and keeps more",
  );
  ok(!handleAppKvGet({ app_id: "drifted", install: "0000000000000000" }).ok, "not for a window that says it is an install with a code");
  ok(!handleAppKvGet({ app_id: "../drifted" }).ok && !storageFor(db, { app_id: "../apps/drifted" }), "an id is not a path");
  // Its manifest names an install (the database was replaced by a backup made before the app was): that is the one.
  writeFileSync(join(web, "manifest.json"), JSON.stringify({ id: "drifted", install: "cccccccccccccccc" }));
  ok(
    storageFor(db, { app_id: "drifted", install: "cccccccccccccccc" }) === "drifted@cccccccccccccccc" &&
      !storageFor(db, { app_id: "drifted", install: "" }),
    "with a code in its manifest, it is that install",
  );
  await del("drifted");
  ok(!handleAppKvGet({ app_id: "drifted" }).ok, "deleted, nothing is read under its id");
  ok(
    restoreApp(db, "drifted").ok && handleAppKvGet({ app_id: "drifted", install: "cccccccccccccccc" }).ok,
    "restored without a row, it is the same install",
  );
  await del("drifted");
  // The preview of a new app that is still being built is not such an app: "legacy" was one, and is in the trash.
  await del("legacy");
  const preview = snapshotInstall("legacy");
  installToWeb({ id: "legacy", version: "0.1.0", nameEn: "x", nameVi: "x", capabilities: {} }, paths.registry("notes", "0.1.0"), "", {});
  ok(
    existsSync(join(TEST_WEB_APPS, "legacy", "manifest.json")) && !handleAppKvGet({ app_id: "legacy" }).ok,
    "a preview reads nothing under the id of a deleted app",
  );
  restoreInstall(preview);
  dropSnapshot(preview);
  restoreApp(db, "legacy");
}

// ── the database was replaced by a backup: it names another install than the shell's manifest ──
{
  install("rewound");
  await save("rewound", "kept");
  const code = db.latestVersion("rewound").install;
  const file = join(TEST_WEB_APPS, "rewound", "manifest.json");
  const lists = () => readFileSync(join(TEST_WEB_APPS, "registry.json"), "utf8");
  writeFileSync(file, JSON.stringify({ ...manifest("rewound"), install: "dddddddddddddddd" }));
  ok(!handleAppKvGet({ app_id: "rewound", install: manifest("rewound").install }).ok, "the shell is refused as long as they differ");
  const { syncInstallCodes } = await import("../build/pipeline.mjs");
  ok(
    syncInstallCodes(db).join() === "rewound" && manifest("rewound").install === code && lists().includes(code),
    "at start the manifest is made to follow the registry",
  );
  ok(
    handleAppKvGet({ app_id: "rewound", install: manifest("rewound").install }).ok && (await kept("rewound")) === "kept kept kept",
    "and the app has its things",
  );
  writeFileSync(join(TEST_WEB_APPS, "legacy", "manifest.json"), JSON.stringify({ ...manifest("legacy"), install: "dddddddddddddddd" }));
  ok(syncInstallCodes(db).join() === "legacy" && !("install" in manifest("legacy")), "an app from before installs had codes gets none");
  ok(!syncInstallCodes(db).length, "nothing is rewritten when they agree");
}

// ── addresses and uploads made before the delete ──
const media = createAppMedia({ db, tx: (k) => k });
install("album");
await save("album", "a photo");
const addr = new URL(media.handleAppMediaUrl({ app_id: "album", key: "cover.txt" }).url, "http://x");
const open = async () => (await media.handleAppMedia("album", "cover.txt", addr.searchParams, null)).status;
ok((await open()) === 200, "a media address opens the file of an installed app");
const uploads = createUploads({ db, entities, broadcast: () => {}, logActivity: () => {}, tx: (k) => k });
const up = await uploads.handleUploadInit({
  app_id: "album",
  name: "v",
  mime: "video/mp4",
  size: 1,
  sig: signMsg("upload-init:album:v:video/mp4:1"),
});
{
  // From a window still open on an app that was deleted and made again.
  const { createHash } = await import("node:crypto");
  const bytes = Buffer.from("x");
  const one = (install) =>
    uploads.handleUploadToApp(
      bytes,
      new URLSearchParams({
        app_id: "album",
        ...install,
        sig: signMsg(`upload-app:album:${createHash("sha256").update(bytes).digest("hex")}`),
      }),
    );
  const many = (install) =>
    uploads.handleUploadInit({
      app_id: "album",
      ...install,
      name: "v",
      mime: "video/mp4",
      size: 1,
      sig: signMsg("upload-init:album:v:video/mp4:1"),
    });
  const now = { install: db.latestVersion("album").install };
  ok((await one(now)).ok && (await many(now)).ok, "an upload says which install it is for");
  const gone = { install: "0000000000000000" };
  ok(!(await one(gone)).ok && !(await many(gone)).ok, "and one for an install that is gone is refused");
}
const part = async (n) => {
  const { createHash } = await import("node:crypto");
  const bytes = Buffer.from("x");
  const sig = signMsg(`upload-part:album:${up.upload_id}:${n}:${createHash("sha256").update(bytes).digest("hex")}`);
  return uploads.handleUploadPart(bytes, new URLSearchParams({ upload_id: up.upload_id, part: String(n), sig }));
};
ok(up.ok && (await part(1)).ok, "an upload in parts is under way", up.error);
await del("album");
ok((await open()) === 403, "the address opens nothing once the app is deleted");
install("album");
await save("album", "another photo");
ok((await open()) === 403, "nor the file of the same name of the next app of the id");
ok(!(await part(2)).ok, "and the upload does not go on");
await del("album");
rmSync(paths.trash(newest("album")), { recursive: true });
restoreApp(db, "album");
ok((await open()) === 200, "restored, its address works again");

// ── a preview was over the app when it was deleted ──
{
  const spec = install("painted");
  const snap = snapshotInstall("painted");
  const web = join(TEST_WEB_APPS, "painted");
  writeFileSync(join(web, "app.js"), "// a preview nobody approved");
  await del("painted");
  restoreInstall(snap); // the build ends, and takes its preview back
  dropSnapshot(snap);
  ok(!existsSync(web), "the end of the build does not bring the app back");
  restoreApp(db, "painted");
  ok(readFileSync(join(web, "app.js"), "utf8") === "// the app", "what went to the trash is the app, not the preview");
  const lost = snapshotInstall("painted");
  rmSync(lost.dir, { recursive: true });
  await del("painted");
  restoreApp(db, "painted");
  ok(existsSync(join(web, "app.js")), "nothing is taken off when the copy made before the preview is gone");
  const fresh = snapshotInstall("fresh");
  installToWeb({ ...spec, id: "fresh" }, paths.registry("painted", "0.1.0"), "", {});
  ok(!(await del("fresh")).ok && !newest("fresh"), "a new app's preview is not an app: nothing goes to the trash");
  const making = builds.begin({ id: "fresh", kind: "app" });
  ok((await del("fresh")).ok && making.cancelled, "deleting it stops the build");
  ok(existsSync(fresh.marker), "which still knows to take the preview back, also after a crash");
  builds.end(making);
  restoreInstall(fresh);
  dropSnapshot(fresh);
  ok(!existsSync(join(TEST_WEB_APPS, "fresh")), "and does");
}

// ── a build, a card and a check of the app are under way ──
{
  const run = (body, builder) =>
    process_({ ...ctx, specFromRequest: () => ({ id: body.app_id, version: "0.1.1", isModify: true, capabilities: {} }) }, body, builder);
  const none = await run({ kind: "modify_app", app_id: "nobody", text: "x" }, () => {
    throw new Error("the builder ran");
  });
  ok(none.status === "failed", "a change to an app that is not there any more is not built as a new one", JSON.stringify(none));

  install("busy");
  await save("busy", "mine");
  const record = builds.begin({ id: "busy", kind: "app" });
  pending.set(7, { spec: { id: "busy" }, bundleHash: "h", bundleDir: "/x", prevCaps: {}, install: db.latestVersion("busy").install });
  pending.set(8, { spec: { id: "other" }, bundleHash: "h", bundleDir: "/x" });
  await del("busy");
  ok(record.cancelled, "deleting an app stops its build");
  ok(!pending.has(7) && pending.has(8) && settled.includes("approval-busy"), "and takes its approval card away, no other");
  builds.end(record);

  let during;
  await whileBuilding("busy", async () => (during = restoreApp(db, "busy", pending)));
  // From its first step on, before the build has written anything: here while the request is still being read.
  for (const start of [
    { kind: "create_app", name: "Busy", text: "x" },
    { kind: "create_app", app_id: "busy", text: "x" },
  ]) {
    let early;
    const specFromRequest = () => {
      early = restoreApp(db, "busy", pending);
      throw new Error("far enough");
    };
    await process_({ ...ctx, specFromRequest }, start, () => {}).catch(() => {});
    ok(early && !early.ok && !db.latestVersion("busy"), "nor from the first step of a new app's build", JSON.stringify(early));
  }
  ok(!during.ok && /being built|đang được build/.test(during.error), "it is not restored while a build of the id runs", during.error);
  pending.set(9, { spec: { id: "busy" }, bundleHash: "h", bundleDir: "/x", prevCaps: null, install: null });
  const wait = restoreApp(db, "busy", pending);
  ok(!wait.ok && /being built|đang được build/.test(wait.error), "nor while a new app of the id waits for approval", wait.error);
  pending.delete(9);
  // A check of the app that was still running wrote its picture where the app's bundles are kept.
  mkdirSync(join(TEST_REGISTRY, "busy"), { recursive: true });
  writeFileSync(join(TEST_REGISTRY, "busy", ".probe.png"), "x");
  ok(restoreApp(db, "busy", pending).ok && existsSync(paths.registry("busy", "0.1.0")), "a leftover folder does not stop a restore");
  ok((await kept("busy")) === "mine mine mine", "and nothing is lost");

  // A card that outlived its app (a crash between the two): the next app of the id must not get its permissions.
  const card = (id, extra) => pending.set(id, { spec: { id: "busy", version: "9" }, bundleHash: "h", bundleDir: "/nowhere", ...extra });
  const approve = (id) => finalizeApproval(ctx, id, { decision: "approve", signature: signMsg(`${id}:h:approve`) }, pem);
  const caps = db.latestVersion("busy").caps;
  for (const [what, extra] of [
    ["of another install", { prevCaps: {}, install: "0000000000000000" }],
    ["of a new app, when one is installed", { prevCaps: null, install: null }],
    ["from before installs had codes", { prevCaps: {} }],
  ]) {
    card(20, extra);
    const res = approve(20);
    ok(!res.ok && /deleted|đã bị xoá/.test(res.error) && !pending.has(20), `a card ${what} installs nothing and is gone`, res.error);
  }
  ok(db.latestVersion("busy").caps === caps, "the installed app keeps its own permissions");
}

// ── nothing is called removed that is still there ──
const put = (folder, key) => storePut(cfg, `apps/${folder}/${key}`, "x");
// Names the list must carry unchanged: text that looks like an entity, a file named like a content-type note.
for (const k of ["1", "2", "3", "4", "a&b.txt", "a&lt;b.txt", "a<b>.txt", "x.ctype"]) await put("many", k);
/** A store that lists two keys at a time, as a bucket lists a thousand. */
const paged = async (c, prefix) => {
  const res = await storeList(c, prefix);
  return { ...res, body: (res.body.match(/<Contents>.*?<\/Contents>/g) || []).slice(0, 2).join("") };
};
const down = { list: storeList, del: async () => ({ ok: false, status: 503 }) };
const refused = await nukeApp("many", down);
ok(!refused.ok && /503/.test(refused.error), "a delete the store refuses is not a success", JSON.stringify(refused));
const all = await nukeApp("many", { list: paged, del: storeDel });
ok(
  all.ok && all.deleted === 8 && !(await getBytes(cfg, "apps/many/x.ctype")).ok,
  "every page of a long list is removed",
  JSON.stringify(all),
);
await put("many", "1");
const stuck = await nukeApp("many", { list: storeList, del: async () => ({ ok: true, status: 204 }) });
ok(!stuck.ok, "a store that says deleted and still lists the file does not loop for ever", JSON.stringify(stuck));

install("photos");
await save("photos", "mine");
await del("photos");
const photos = newest("photos");
ageEntry(photos, 31);
ok(!restoreApp(db, "photos").ok, "an app whose time is up is not restored, also when it is still there");
await pruneTrash(db, { forget, removeFiles: async () => ({ ok: false, error: "down" }) });
ok(existsSync(paths.trash(photos)), "an entry stays when the store refuses, to be tried again");
await pruneTrash(db, { forget, store: "r2:another" });
ok(existsSync(paths.trash(photos)), "and when the store in use is not the one its files are in: its empty list says nothing");
// …for as long again as it could be restored. Then it goes, with what can be removed; the files are left.
const refusing = { forget, removeFiles: async () => ({ ok: false, error: "down" }) };
ageEntry(photos, 59);
await pruneTrash(db, refusing);
const photosName = nameOf(photos);
ok(existsSync(paths.trash(photos)) && db.appKvAll(photosName).length === 1, "at 59 days it is still tried");
ageEntry(photos, 61);
const gaveUp = await pruneTrash(db, refusing);
ok(
  gaveUp.apps === 1 && gaveUp.left === 1 && !existsSync(paths.trash(photos)) && !db.appKvAll(photosName).length && !packs.has(photosName),
  "after 60 the entry goes with the app's storage, and the files are counted as left",
  JSON.stringify(gaveUp),
);
ok(await stored(photosName), "they are where they were");
install("moved");
await save("moved", "x");
await del("moved");
const moved = newest("moved");
ageEntry(moved, 61);
const other = await pruneTrash(db, { forget, store: "r2:another" });
ok(other.left === 1 && !existsSync(paths.trash(moved)), "the same when the store was changed for good", JSON.stringify(other));
install("works");
await save("works", "x");
await del("works");
const works = newest("works");
ageEntry(works, 31);
await pruneTrash(db, { forget });
ok(!existsSync(paths.trash(works)), "a run that works removes an app at once");
{
  process.env.PAI_FORCE_R2 = "1"; // no store at all
  const nothing = await nukeApp("photos");
  install("storeless");
  await del("storeless");
  ageEntry(newest("storeless"), 31);
  await pruneTrash(db, { forget });
  delete process.env.PAI_FORCE_R2;
  ok(!nothing.ok, "no store is not a success", JSON.stringify(nothing));
  ok(!newest("storeless"), "but an app deleted without a store leaves the trash without one");
}

// ── an app trashed in the old JavaScript form is packaged again, with the permissions it had ──
{
  install("vintage");
  const dir = paths.registry("vintage", "0.1.0");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "app.js"), readFileSync(new URL("../../host-web/e2e/fixtures/apps/gate-js/src/app.js", import.meta.url)));
  writeFileSync(
    join(dir, "manifest.toml"),
    'id = "vintage"\ntier = "view"\nlang = "js"\n[capabilities]\nstorage = "own"\n\n[capabilities.net]\nhosts = ["api.example.com"]\n',
  );
  writeFileSync(join(dir, "app.wasm"), "old component");
  await del("vintage");
  const res = restoreApp(db, "vintage");
  const caps = JSON.parse(db.latestVersion("vintage").caps);
  ok(res.ok && existsSync(join(TEST_WEB_APPS, "vintage", "quickjs.wasm")), "it is installed in the form that loads", JSON.stringify(res));
  ok(
    !caps.net && !manifest("vintage").capabilities.net && caps.storage === "own" && !!caps.files,
    "not with what its folder asks for",
    JSON.stringify(caps),
  );
}

// ── a wipe ──
install("binned");
await save("binned", "x");
const binned = storageFor(db, { app_id: "binned" });
await del("binned");
const failed = await wipeBlobs(down);
ok(/503/.test(failed.error), "a wipe says it when the store keeps files", JSON.stringify(failed));
pending.clear();
pending.set(30, { spec: { id: "waits" }, bundleHash: "h", bundleDir: paths.registry("waits", "0.1.0") });
pending.set(31, { kind: "service", svc: { id: "s" }, bundleHash: "h" });
mkdirSync(paths.registry("waits", "0.1.0"), { recursive: true });
const wiped = await handlePurge({ signature: signMsg("purge:all") });
ok(
  !pending.has(30) && pending.has(31) && !existsSync(paths.registry("waits")),
  "a wipe takes the approval cards of apps, with what they would install",
);
ok(wiped.ok && !wiped.error && !(await stored(binned)), "a wipe removes the files of the apps in the trash", JSON.stringify(wiped));
ok(!db.allApps().length && !db.appKvAll(binned).length, "and every app's row and storage");
ok(!restoreApp(db, "binned").ok && !listTrash().length, "nothing wiped can be restored");

// ── by the clock: no other app has to be deleted ──
install("clock");
await save("clock", "x");
const clock = storageFor(db, { app_id: "clock" });
await del("clock");
ageEntry(newest("clock"), 31);
{
  // The orchestrator opens the database of the settings: an app there, which the shell's manifest names otherwise.
  const own = openDb(paths.db());
  own.addVersion({
    appId: "booted",
    version: "1",
    caps: {},
    signedBy: "owner",
    bundleDir: "/x",
    name: "booted",
    install: "eeeeeeeeeeeeeeee",
  });
  own._db.close();
  mkdirSync(join(TEST_WEB_APPS, "booted"), { recursive: true });
  writeFileSync(join(TEST_WEB_APPS, "booted", "manifest.json"), JSON.stringify({ id: "booted", install: "dddddddddddddddd" }));
}
const { createOrchestrator } = await import("../server.mjs");
createOrchestrator({ useAgent: false });
ok(
  manifest("booted").install === "eeeeeeeeeeeeeeee" &&
    readFileSync(join(TEST_WEB_APPS, "registry.json"), "utf8").includes("eeeeeeeeeeeeeeee"),
  "at start the shell is made to name the installs the registry names",
);
for (let i = 0; i < 100 && newest("clock"); i++) await new Promise((res) => setTimeout(res, 50));
ok(!newest("clock") && !(await stored(clock)) && !packs.has(clock), "the OS empties the trash by itself");

cleanupTestDirs();
console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
