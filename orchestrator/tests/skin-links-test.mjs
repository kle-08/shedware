// The skin builder reads what the skin agent wrote from outside the agent's cage. A skin.js left as a link (to
// the vault, to a key) was read with the orchestrator's access: its text went into the next round's prompt and
// a line was appended through the link. This runs the real buildSkinAgent with the agent and the browser
// checks replaced, and checks that a link is never read or written through, and that an honest skin is checked
// and stored from a copy the agent never saw.   node tests/skin-links-test.mjs
import "./test-env.mjs";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const { buildSkinAgent } = await import("../build/skin-builder.mjs");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const box = mkdtempSync(join(tmpdir(), "pai-skin-links-"));
const secret = join(box, "secrets.json");
const SECRET_TEXT = '{"OPENAI_API_KEY":"sk-test-not-a-real-key-0123456789"}';
writeFileSync(secret, SECRET_TEXT);

// 1. An agent that leaves skin.js as a link to a secret, in every round.
{
  const prompts = [];
  let gated = 0;
  const r = await buildSkinAgent(
    { text: "a new look", rounds: 2 },
    {
      runAgent: async (dir, prompt) => {
        prompts.push(String(prompt));
        rmSync(join(dir, "skin.js"), { force: true });
        symlinkSync(secret, join(dir, "skin.js"));
      },
      gate: async () => (gated++, { ok: true, shot: "" }),
      board: async () => ({ ok: true, checked: true }),
      critique: async () => ({ good: true, issues: [], note: "" }),
    },
  );
  ok(r.ok === false, "a skin.js that is a link is not accepted as a skin", JSON.stringify(r));
  ok(readFileSync(secret, "utf8") === SECRET_TEXT, "the file the link points to is unchanged", readFileSync(secret, "utf8").slice(0, 80));
  ok(prompts.length === 2 && !prompts.some((p) => p.includes("sk-test-not-a-real-key")), "no round's prompt holds the text of that file");
  ok(/plain file/.test(prompts[1] || ""), "the next round is told that skin.js must be a plain file", (prompts[1] || "").slice(0, 200));
  ok(gated === 0, "nothing was handed to the browser checks");
}

// 2. An honest agent: the skin is checked and stored from a copy the agent never saw.
{
  let agentDir = "",
    gatedFile = "",
    boardFile = "";
  const SKIN = "export const initSkin = () => ({ applyChrome() {}, renderRail() {}, renderStage() {} });\n";
  const r = await buildSkinAgent(
    { text: "a new look", rounds: 1 },
    {
      runAgent: async (dir) => {
        agentDir = dir;
        writeFileSync(join(dir, "skin.js"), SKIN);
        globalThis.__agentCopy = () => readFileSync(join(dir, "skin.js"), "utf8");
      },
      gate: async (f) => {
        gatedFile = f;
        globalThis.__afterAgent = globalThis.__agentCopy();
        return { ok: true, shot: "" };
      },
      board: async (f) => ((boardFile = f), { ok: true, checked: true }),
      critique: async () => ({ good: true, issues: [], note: "" }),
    },
  );
  ok(r.ok === true && /^skin-[0-9a-f]{8}$/.test(r.id || ""), "an honest skin is built and stored", JSON.stringify(r));
  ok(
    gatedFile && dirname(gatedFile) !== agentDir && gatedFile === boardFile,
    "the checks get a copy in a folder that is not the agent's",
    `${gatedFile} vs ${agentDir}`,
  );
  ok(globalThis.__afterAgent === SKIN, "nothing was written back into the agent's folder after it ran");
  const stored = join(process.env.PAI_REGISTRY_DIR, "presentations", r.id || "x", "skin.js");
  ok(
    existsSync(stored) && lstatSync(stored).isFile() && readFileSync(stored, "utf8").endsWith("globalThis.__PAI_SKIN = initSkin;\n"),
    "what is stored is the checked copy, with the registration line",
  );
  ok(!existsSync(agentDir) && !existsSync(dirname(gatedFile)), "both work folders are removed");
}

rmSync(box, { recursive: true, force: true });
// 3. A first round that runs but whose look the critic faults, and a second round that breaks the skin (seen
// on a real request: the mended skin no longer followed the dark/light setting). The first one is offered; it
// used to be thrown away and the request reported as failed.
{
  const FIRST = "export const initSkin = () => ({ applyChrome() {}, renderRail() {}, renderStage() {}, round: 1 });\n";
  const SECOND = "export const initSkin = () => ({ applyChrome() {}, renderRail() {}, renderStage() {}, round: 2 });\n";
  let round = 0;
  const run = (secondGate) =>
    buildSkinAgent(
      { text: "a new look", rounds: 2 },
      {
        runAgent: async (dir) => writeFileSync(join(dir, "skin.js"), ++round % 2 ? FIRST : SECOND),
        gate: async (f) => (readFileSync(f, "utf8").includes("round: 2") ? secondGate : { ok: true, shot: "" }),
        board: async () => ({ ok: true, checked: true }),
        critique: async () => ({ good: false, issues: ["the title overlaps the tabs"], note: "tabs" }),
      },
    );
  const { paths } = await import("../config/paths.ts");
  const stored = (id) => readFileSync(paths.registry("presentations", id, "skin.js"), "utf8");
  const kept = await run({ ok: false, reason: "the owner's dark/light setting changes nothing visible" });
  ok(kept.ok === true && !!kept.id, "a later round that breaks the skin does not fail the build", JSON.stringify(kept));
  ok(kept.ok && stored(kept.id).includes("round: 1"), "the earlier skin that passed the checks is the one offered");
  ok(
    kept.ok && kept.issues.join() === "the title overlaps the tabs",
    "…with what the critic said of its look",
    JSON.stringify(kept.issues),
  );
  // A second round that passes is still the one offered (the look it was asked to mend).
  const mended = await run({ ok: true, shot: "" });
  ok(mended.ok && stored(mended.id).includes("round: 2"), "a later round that passes the checks is the one offered");
  // With no round that ever passed the checks, the build fails as before, with the last reason.
  const never = await buildSkinAgent(
    { text: "a new look", rounds: 2 },
    {
      runAgent: async (dir) => writeFileSync(join(dir, "skin.js"), SECOND),
      gate: async () => ({ ok: false, reason: "the stage did not render" }),
      board: async () => ({ ok: true, checked: true }),
      critique: async () => ({ good: true, issues: [], note: "" }),
    },
  );
  ok(
    never.ok === false && /the stage did not render/.test(never.error || ""),
    "a build with no round that passed fails with the last reason",
    JSON.stringify(never),
  );
}

// 5. The small picture of a skin (the owner picks a look by it): the gate leaves one beside the copy it checked.
{
  const { paths } = await import("../config/paths.ts");
  const pictureOf = (id) => paths.registry("presentations", id, "preview.jpg");
  let n = 0;
  /** Build a skin whose gate leaves `leave(folder)` and names it; the critic may fault the first round's look. */
  const build = (leave, { faultFirst = false, rounds = 1 } = {}) =>
    buildSkinAgent(
      { text: "a look", rounds },
      {
        runAgent: async (dir) => writeFileSync(join(dir, "skin.js"), `export const initSkin = () => ({ n: ${++n} });\n`),
        gate: async (f) => ({ ok: !(faultFirst && /n: \d*[02468] /.test(readFileSync(f, "utf8"))), shot: "", preview: leave(dirname(f)) }),
        board: async () => ({ ok: true, checked: true }),
        critique: async () => (faultFirst ? { good: false, issues: ["x"], note: "x" } : { good: true, issues: [], note: "" }),
      },
    );
  const picture = (folder, bytes = "a picture") => {
    writeFileSync(join(folder, "_gate_preview.jpg"), bytes);
    return join(folder, "_gate_preview.jpg");
  };
  const kept = await build((d) => picture(d));
  ok(
    kept.ok && readFileSync(pictureOf(kept.id), "utf8") === "a picture",
    "a skin is stored with the picture the gate took of it",
    JSON.stringify(kept),
  );
  const none = await build(() => "");
  ok(none.ok && !existsSync(pictureOf(none.id)), "one whose gate took none is stored without");
  // A file of this test's own, outside the folder the skin is checked in (the one above may be gone by now).
  const outside = join(mkdtempSync(join(tmpdir(), "pai-skin-outside-")), "other.jpg");
  writeFileSync(outside, "not the gate's");
  const linked = await build((d) => {
    symlinkSync(outside, join(d, "_gate_preview.jpg"));
    return join(d, "_gate_preview.jpg");
  });
  ok(linked.ok && !existsSync(pictureOf(linked.id)), "a link in the picture's place is not read");
  const elsewhere = await build(() => outside);
  ok(elsewhere.ok && !existsSync(pictureOf(elsewhere.id)), "nor a file somewhere else that the gate's answer names");
  const huge = await build((d) => picture(d, Buffer.alloc(400_000)));
  ok(huge.ok && !existsSync(pictureOf(huge.id)), "nor one too large to be such a picture");
  // The first round runs but the critic faults it; the second is refused by the gate, which still wrote a picture.
  // The first round's skin is the one offered: with ITS picture.
  n = 0;
  let round = 0;
  const earlier = await build((d) => picture(d, `round ${++round}`), { faultFirst: true, rounds: 2 });
  ok(
    earlier.ok && readFileSync(pictureOf(earlier.id), "utf8") === "round 1",
    "a skin offered from an earlier round keeps the picture of that round",
    earlier.ok ? readFileSync(pictureOf(earlier.id), "utf8") : earlier.error,
  );
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
