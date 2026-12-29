// Deleting a skin (issue #95). Every redesign leaves a skin behind and nothing removed one, so the list of
// looks only grew. Now a stored skin is deleted against a paired device's signature over "delete-skin:<id>",
// for every device, and never the skin in use.
// Run: node orchestrator/tests/skin-delete-test.mjs
import { TEST_REGISTRY } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.env.PAI_DEVICE_PUB = join(TEST_REGISTRY, "device.pub"); // before the modules read it
process.env.PAI_SKIN_STATE = join(TEST_REGISTRY, "skin-state");
mkdirSync(process.env.PAI_SKIN_STATE, { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(process.env.PAI_DEVICE_PUB, publicKey.export({ type: "spki", format: "pem" }));
let tick = 0;
const signMsg = (msg, key = privateKey) => {
  const ts = Date.now() + tick++; // each signature is accepted once: never the same time twice
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), key).toString("base64")}`;
};

const { createSkins } = await import("../skins/skins.ts");
const { buildSkinMock } = await import("../build/skin-builder.mjs");
const { isBundledSkin } = await import("../skins/bundled.ts");

let pass = 0,
  fail = 0;
const ok = (c, m, detail = "") => {
  console.log((c ? "ok    " : "FAIL  ") + m + (c || !detail ? "" : `\n        ${detail}`));
  c ? pass++ : fail++;
};

const PRES = join(TEST_REGISTRY, "presentations");
const STATE = join(process.env.PAI_SKIN_STATE, "active-skin.json");
const OFFERS = join(process.env.PAI_SKIN_STATE, "pending-skins.json");
const said = [],
  logged = [];
const skins = createSkins({
  broadcast: (m) => said.push(m),
  logActivity: (kind, text) => logged.push(`${kind}:${text}`),
  sayDone: () => {},
  tx: (k, vars) => (vars ? `${k} ${JSON.stringify(vars)}` : k), // the key, and what it was given
  useAgent: false,
});
// The skins built here: the ones that come with the code are always listed too (bundled-skins-test.mjs).
const builtHere = () => {
  const all = skins.storedSkins();
  return all && all.filter((id) => !isBundledSkin(id));
};
const file = (id) => join(PRES, id, "skin.js");
const del = (id, signature) => skins.handleSkinDelete({ id, signature });
const deleted = () => said.filter((m) => m.type === "skin-deleted");
const offered = (id) => skins.pendingSkins.some((p) => p.id === id && !p.deleted);

// ── nothing was ever built ──────────────────────────────────────────────────────────────────────────────
const before = builtHere();
ok(Array.isArray(before) && before.length === 0, "with no skin built, the stored list is empty (not unknown)", JSON.stringify(before));
// A store that cannot be read says nothing about what is stored: a device that took it for "empty" would hide every skin.
writeFileSync(PRES, "not a folder");
ok(builtHere() === null, "a store that cannot be read is unknown (null), not empty", JSON.stringify(builtHere()));
rmSync(PRES);

// Three skins, built the way the owner gets them (an offer each), and one more that was never offered.
const build = async (text) => {
  const n = skins.pendingSkins.length;
  skins.startRedesign({ text, name: text });
  for (let i = 0; i < 200 && skins.pendingSkins.length === n; i++) await new Promise((r) => setTimeout(r, 10));
  return skins.pendingSkins[skins.pendingSkins.length - 1]?.id;
};
const A = await build("first");
const B = await build("second");
const C = await build("third");
const D = buildSkinMock({ text: "fourth" }).id;
ok(
  [A, B, C, D].every((id) => /^skin-[0-9a-f]{8}$/.test(String(id))) && new Set([A, B, C, D]).size === 4,
  "four skins are built",
  [A, B, C, D].join(" "),
);
ok(
  [A, B, C, D].every((id) => builtHere().includes(id)) && builtHere().length === 4,
  "the stored list names each skin whose source is there",
  JSON.stringify(builtHere()),
);
// What is not a skin is not listed: a folder with another name, a skin folder with no source, a source that is a link.
mkdirSync(join(PRES, "notes"), { recursive: true });
writeFileSync(join(PRES, "notes", "skin.js"), "//");
mkdirSync(join(PRES, "skin-00000001"), { recursive: true });
const LINK = "skin-abcdef01";
mkdirSync(join(PRES, LINK), { recursive: true });
symlinkSync(process.env.PAI_DEVICE_PUB, file(LINK));
ok(builtHere().length === 4, "a folder that holds no skin source is not listed", JSON.stringify(builtHere()));

// ── only a paired device's signature over this deletion deletes ─────────────────────────────────────────
said.length = 0;
ok(!del(A, "").ok && !del(A, undefined).ok && !skins.handleSkinDelete(null).ok, "without a signature nothing is deleted");
ok(!del(A, signMsg(`delete-skin:${B}`)).ok, "the signature for one skin does not delete another");
ok(!del(A, signMsg(`apply-skin:${A}`)).ok, "the signature that applies a skin does not delete it");
ok(!del(A, signMsg(`delete:${A}`)).ok, "the signature that deletes an app or a file does not delete a skin");
ok(!del(A, signMsg(`delete-skin:${A}`, generateKeyPairSync("ed25519").privateKey)).ok, "another key's signature is refused");
ok(
  existsSync(file(A)) && offered(A) && !deleted().length && !logged.some((l) => l.startsWith("delete:")),
  "after the refusals the skin is there, still offered, and no device is told",
);

// ── the skin in use stays ───────────────────────────────────────────────────────────────────────────────
ok(skins.applySkin({ id: A, signature: signMsg(`apply-skin:${A}`) }).ok, "(a skin is applied)");
const inUse = del(A, signMsg(`delete-skin:${A}`));
ok(
  !inUse.ok && inUse.error === "skin.delete.inuse" && existsSync(file(A)),
  "the applied skin is not deleted, even with a signature",
  JSON.stringify(inUse),
);
writeFileSync(STATE, JSON.stringify({ id: B, ts: "2026-01-01T00:00:00.000Z" })); // stored before skins were shared: no signature mark
ok(
  !del(B, signMsg(`delete-skin:${B}`)).ok && existsSync(file(B)),
  "nor the skin last reported while none is signed for (a redesign builds on it)",
);
// A stored choice that is there but cannot be read: which skin is in use is not known, so none is deleted.
writeFileSync(STATE, "{");
ok(
  !del(C, signMsg(`delete-skin:${C}`)).ok && existsSync(file(C)) && !deleted().length,
  "while the stored choice cannot be read, no skin is deleted",
);
ok(skins.applySkin({ id: A, signature: signMsg(`apply-skin:${A}`) }).ok, "(the first skin is applied again)");

// ── a deletion ──────────────────────────────────────────────────────────────────────────────────────────
said.length = 0;
const sig = signMsg(`delete-skin:${B}`);
const done = del(B, sig);
ok(done.ok && done.id === B, "with the device's signature a skin that is not in use is deleted", JSON.stringify(done));
ok(!existsSync(join(PRES, B)), "its source and its folder are gone");
ok(!builtHere().includes(B) && builtHere().length === 3, "the stored list no longer names it", JSON.stringify(builtHere()));
ok(
  !offered(B) &&
    offered(A) &&
    offered(C) &&
    JSON.parse(readFileSync(OFFERS, "utf8"))
      .filter((p) => !p.deleted)
      .map((p) => p.id)
      .join() === [A, C].join(),
  "it is no longer among the offers, in memory or on disk; the others are",
);
ok(deleted().length === 1 && deleted()[0].id === B, "every open device is told which skin", JSON.stringify(said));
ok(
  logged.includes(`delete:skin.deleted.log ${JSON.stringify({ name: "second" })}`),
  "the deletion is in the activity log, under the name the owner knows",
  JSON.stringify(logged),
);
ok(!del(B, sig).ok, "a signature is taken once");
ok(!skins.applySkin({ id: B, signature: signMsg(`apply-skin:${B}`) }).ok, "a deleted skin can no longer be applied");
ok(skins.appliedSkin()?.id === A && existsSync(file(A)), "the applied skin is untouched");
// The list on a device may still name a skin whose source is already gone: deleting it again is not an error.
ok(del(B, signMsg(`delete-skin:${B}`)).ok && existsSync(file(A)) && existsSync(file(C)), "deleting it again changes nothing else");
ok(del(D, signMsg(`delete-skin:${D}`)).ok && !existsSync(join(PRES, D)), "a skin that was never offered is deleted the same way");

// ── what can be named ───────────────────────────────────────────────────────────────────────────────────
ok(!del("baseline", signMsg("delete-skin:baseline")).ok, "the built-in skin cannot be deleted");
for (const bad of ["../../etc", "..", "", "notes", "skin-ABCDEF01", `${C}/..`])
  ok(!del(bad, signMsg(`delete-skin:${bad}`)).ok, `an id that is not a skin id is refused: ${JSON.stringify(bad)}`);
ok(existsSync(join(PRES, "notes", "skin.js")) && existsSync(file(C)), "…and nothing was removed for them");
// A link where a skin's folder should be: the link goes, what it points at stays.
const OUT = join(TEST_REGISTRY, "elsewhere");
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "skin.js"), "// not a skin of this store");
const LINKED = "skin-abcdef02";
symlinkSync(OUT, join(PRES, LINKED));
ok(
  del(LINKED, signMsg(`delete-skin:${LINKED}`)).ok && !existsSync(join(PRES, LINKED)) && existsSync(join(OUT, "skin.js")),
  "a link in a skin folder's place is removed, not followed",
);
ok(del(LINK, signMsg(`delete-skin:${LINK}`)).ok && existsSync(process.env.PAI_DEVICE_PUB), "…nor is a source that is a link");

// ── the last build stays the last build ─────────────────────────────────────────────────────────────────
// A device offers the newest build as "new". Were a deleted offer removed, the build before it would become
// the newest and be offered again on every device.
ok(skins.pendingSkins.at(-1)?.id === C, "(the third skin is the last one built)");
ok(del(C, signMsg(`delete-skin:${C}`)).ok && !existsSync(join(PRES, C)), "the last build is deleted like any other");
ok(skins.pendingSkins.at(-1)?.id === C && !offered(C) && offered(A), "…and it is still the last build, no longer offered");
const again = await build("third"); // the same source gives the same id
ok(again === C && offered(C) && builtHere().includes(C), "a skin built again after it was deleted is offered again");

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
