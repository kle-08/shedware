// The skins that come with the code (skins/bundled.ts): each listed one is a file of the repository under the
// id its source hashes to, it is offered with nothing built, applied only against a device's signature, and
// never deleted.
// Run: node orchestrator/tests/bundled-skins-test.mjs
import { TEST_REGISTRY } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.env.PAI_DEVICE_PUB = join(TEST_REGISTRY, "device.pub"); // before the modules read it
process.env.PAI_SKIN_STATE = join(TEST_REGISTRY, "skin-state");
mkdirSync(process.env.PAI_SKIN_STATE, { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(process.env.PAI_DEVICE_PUB, publicKey.export({ type: "spki", format: "pem" }));
let tick = 0;
const signMsg = (msg) => {
  const ts = Date.now() + tick++; // each signature is accepted once: never the same time twice
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), privateKey).toString("base64")}`;
};

const { createSkins } = await import("../skins/skins.ts");
const { BUNDLED_SKINS, isBundledSkin, skinFile } = await import("../skins/bundled.ts");
const { buildSkinMock, buildSkinRepair, SKIN_PREVIEW } = await import("../build/skin-builder.mjs");
const { paths } = await import("../config/paths.ts");

let pass = 0,
  fail = 0;
const ok = (c, m, detail = "") => {
  console.log((c ? "ok    " : "FAIL  ") + m + (c || !detail ? "" : `\n        ${detail}`));
  c ? pass++ : fail++;
};

const skins = createSkins({
  broadcast: () => {},
  logActivity: () => {},
  sayDone: () => {},
  tx: (k) => k,
  useAgent: false,
});

// ── the files ───────────────────────────────────────────────────────────────────────────────────────────
ok(BUNDLED_SKINS.length > 0, "some skins come with the code");
for (const { id, name } of BUNDLED_SKINS) {
  const file = paths.bundledSkins(id, "skin.js");
  const src = existsSync(file) ? readFileSync(file) : null;
  ok(src !== null, `${id}: its source is in the repository`, file);
  if (src === null) continue;
  const hashed = "skin-" + createHash("sha256").update(src).digest("hex").slice(0, 8);
  ok(hashed === id, `${id}: the id is what its source hashes to (a changed file is listed under its new id)`, hashed);
  ok(src.toString("utf8").endsWith("globalThis.__PAI_SKIN = initSkin;\n"), `${id}: it ends with the line the shell loads it by`);
  const picture = paths.bundledSkins(id, SKIN_PREVIEW);
  ok(existsSync(picture) && statSync(picture).size < 300_000, `${id}: it has a small picture of itself`);
  ok(Boolean(name && name.en && name.vi), `${id}: it is named in both languages`);
  ok(skinFile(id, "skin.js") === file, `${id}: its files are looked for in the repository, not in the registry`);
}
ok(
  !isBundledSkin("skin-00000000") && skinFile("skin-00000000", "skin.js").startsWith(TEST_REGISTRY),
  "any other skin is looked for in the registry",
);

// ── offered with nothing built ──────────────────────────────────────────────────────────────────────────
const ids = BUNDLED_SKINS.map((s) => s.id);
ok(
  JSON.stringify(skins.storedSkins()) === JSON.stringify(ids),
  "an install that built nothing has the bundled skins",
  JSON.stringify(skins.storedSkins()),
);
ok(JSON.stringify(skins.skinPreviews()) === JSON.stringify(ids), "…each with its picture");
ok(JSON.stringify(skins.bundledSkins()) === JSON.stringify(BUNDLED_SKINS), "…and they are listed with their names");
const built = buildSkinMock({ text: "one built here" });
ok(
  built.ok && skins.storedSkins().includes(built.id) && skins.storedSkins().length === ids.length + 1,
  "a skin built here is listed beside them",
);

// ── applied only against a signature, never deleted ─────────────────────────────────────────────────────
const id = ids[0];
const unsigned = skins.applySkin({ id, signature: "1.bad" });
ok(
  unsigned.ok === false && skins.appliedSkin() === null,
  "a bundled skin is not applied without a device's signature",
  JSON.stringify(unsigned),
);
const applied = skins.applySkin({ id, signature: signMsg(`apply-skin:${id}`) });
ok(applied.ok === true && skins.appliedSkin()?.id === id, "…and is applied with one", JSON.stringify(applied));
// Its id is the hash of its file: a later version of the code that changes it no longer has that id.
const kept = join(TEST_REGISTRY, "presentations", id, "skin.js");
ok(
  existsSync(kept) &&
    readFileSync(kept).equals(readFileSync(paths.bundledSkins(id, "skin.js"))) &&
    existsSync(join(TEST_REGISTRY, "presentations", id, SKIN_PREVIEW)),
  "an applied bundled skin is copied to the registry, so it outlives a version of the code that drops it",
);
ok(!existsSync(join(TEST_REGISTRY, "presentations", ids[1] || "x")), "…one that was not applied is not copied");
// An id from a request is never joined into a path as it is.
const odd = await buildSkinRepair({ id: "../../../host-web/js", onProgress: () => {} });
ok(odd.ok === false, "a repair asked for something that is not a skin id reads no file", JSON.stringify(odd));
const other = ids[1] || id;
const gone = skins.handleSkinDelete({ id: other, signature: signMsg(`delete-skin:${other}`) });
ok(
  gone.ok === false && gone.error === "skin.delete.bundled" && existsSync(paths.bundledSkins(other, "skin.js")),
  "a bundled skin is not deleted, signature or not",
  JSON.stringify(gone),
);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
