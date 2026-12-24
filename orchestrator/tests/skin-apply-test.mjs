// One applied skin for every device (issue #55). The skin in use was a pointer in each browser, so a phone
// asked again for a skin approved on the desktop, and a redesign asked for from that phone started over from
// the built-in skin. Now the orchestrator holds the applied skin, written only with a paired device's
// signature, and a redesign builds on it.
// Run: node orchestrator/tests/skin-apply-test.mjs
import { TEST_REGISTRY } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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

const { createSkins, redesignBase } = await import("../skins/skins.ts");
const { buildSkinMock } = await import("../build/skin-builder.mjs");

let pass = 0,
  fail = 0;
const ok = (c, m, detail = "") => {
  console.log((c ? "ok    " : "FAIL  ") + m + (c || !detail ? "" : `\n        ${detail}`));
  c ? pass++ : fail++;
};

const STATE = join(process.env.PAI_SKIN_STATE, "active-skin.json");
const said = [],
  logged = [];
const skins = createSkins({
  broadcast: (m) => said.push(m),
  logActivity: (kind, text) => logged.push(text),
  sayDone: () => {},
  tx: (k) => k,
  useAgent: false,
});
const A = buildSkinMock({ text: "first" }).id;
const B = buildSkinMock({ text: "second" }).id;
const apply = (id, signature) => skins.applySkin({ id, signature });

// ── nothing applied yet ─────────────────────────────────────────────────────────────────────────────────
ok(skins.appliedSkin() === null && skins.readActiveSkin() === null, "at first no skin is applied");

// ── only a paired device's signature over this skin applies it ──────────────────────────────────────────
ok(!apply(A, "").ok && !apply(A, undefined).ok, "without a signature nothing is applied");
ok(!apply(A, signMsg(`apply-skin:${B}`)).ok, "the signature of one skin does not apply another");
ok(!apply(A, signMsg(`apply-skin:${A}`, generateKeyPairSync("ed25519").privateKey)).ok, "another key's signature is refused");
ok(!existsSync(STATE) && !said.length, "after the refusals nothing is stored and no device is told");

const done = apply(A, signMsg(`apply-skin:${A}`));
ok(done.ok && done.id === A && typeof done.ts === "string", "with the device's signature the skin is applied", JSON.stringify(done));
ok(skins.appliedSkin()?.id === A && skins.appliedSkin()?.ts === done.ts, "it is what the orchestrator now holds as applied");
ok(JSON.parse(readFileSync(STATE, "utf8")).signed === true, "the stored choice is marked as signed for");
ok(
  said.length === 1 && said[0].type === "skin-applied" && said[0].id === A && said[0].ts === done.ts,
  "every open device is told, with the skin and the time",
  JSON.stringify(said),
);
ok(logged.includes("skin.applied.log"), "the change is in the activity log");
const once = signMsg(`apply-skin:${B}`);
ok(apply(B, once).ok && !apply(B, once).ok, "a signature is taken once");

// ── what can be applied ─────────────────────────────────────────────────────────────────────────────────
ok(!apply("skin-00000000", signMsg("apply-skin:skin-00000000")).ok, "a skin that was never built is refused");
ok(!apply("../../etc", signMsg("apply-skin:../../etc")).ok, "an id that is not a skin id is refused");
const LINK = "skin-abcdef01";
mkdirSync(join(TEST_REGISTRY, "presentations", LINK), { recursive: true });
symlinkSync(process.env.PAI_DEVICE_PUB, join(TEST_REGISTRY, "presentations", LINK, "skin.js"));
ok(!apply(LINK, signMsg(`apply-skin:${LINK}`)).ok, "a skin whose file is a link is refused");
ok(skins.appliedSkin()?.id === B, "after the refusals the applied skin is as it was");
const back = apply("baseline", signMsg("apply-skin:baseline"));
ok(
  back.ok && skins.appliedSkin()?.id === "baseline" && skins.readActiveSkin() === null,
  "going back to the built-in skin is signed for too",
);
ok(!apply("baseline", "").ok, "…and refused without a signature");

// ── a choice stored before skins were shared carries no signature ───────────────────────────────────────
writeFileSync(STATE, JSON.stringify({ id: A, ts: "2026-01-01T00:00:00.000Z" }));
ok(skins.appliedSkin() === null, "a stored choice with no signature mark is not one the devices follow");
ok(skins.readActiveSkin() === A, "it is still known as the skin last reported");
writeFileSync(STATE, JSON.stringify({ id: A, ts: "2026-01-01T00:00:00.000Z", signed: "yes" }));
ok(skins.appliedSkin() === null, "a mark that is not exactly true does not count");

// ── what a redesign builds on ───────────────────────────────────────────────────────────────────────────
ok(redesignBase({ id: A }, "baseline", null) === A, "a device still on the built-in skin builds on the applied skin, not from scratch");
ok(redesignBase({ id: A }, B, B) === A, "the applied skin wins over the asking device's own");
ok(redesignBase({ id: "baseline" }, B, B) === null, "when the built-in skin is the applied one, the redesign starts from it");
ok(redesignBase(null, B, A) === B, "with nothing signed for, the asking device's own skin is the base");
ok(redesignBase(null, "baseline", A) === A, "…and a device on the built-in skin does not hide the one last reported");
ok(redesignBase(null, undefined, null) === null, "with nothing known the redesign starts from the built-in skin");

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
