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
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
