// Feedback loop (Phase 2): build a canvas game, run it, screenshot it, let the
// agent SEE the screenshot and improve it, repeat. Screenshots land in
// ~/Pictures/Screenshots/<id>-round-N.png so the evolution is visible.
// Usage: node feedback-loop.mjs "<request>" [rounds]
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromRequest, specFromReport, agentBuilder, runAgentPrompt } from "../build/builder.mjs";
import { createWorktree, buildWorktree, verifyImports, transpile, regenWebRegistry, REPO } from "../build/pipeline.mjs";
import { cpSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { runClaudeOnce } from "../llm/claude-once.ts";

const REQUEST = process.argv[2] || "Game";
const ROUNDS = Number(process.argv[3] || 3);
const NOTE = process.argv[4] || ""; // human checkpoint feedback, steered each round
const SHOTS = join(homedir(), "Pictures", "Screenshots");
const WEB_APPS = paths.webApps();
const TARGET = join(REPO, "orchestrator", ".cargo-targets", "slot-0");

ensureKeys();
rmSync("/tmp/pai-loop.db", { force: true });
const db = openDb("/tmp/pai-loop.db");
const ctx = { db, specFromRequest, specFromReport, pending: new Map() };
const spec = specFromRequest({ kind: "create_app", text: REQUEST }, undefined);
console.log(`app ${spec.id} | template ${spec.template} | canvas ${spec.capabilities.canvas}`);
mkdirSync(SHOTS, { recursive: true });

const worktree = createWorktree(spec);

const buildInstall = async () => {
  const built = await buildWorktree(worktree, TARGET);
  if (!built.ok) return { ok: false, error: built.log.slice(-300) };
  const imp = await verifyImports(built.wasm, spec.capabilities);
  if (!imp.ok) return { ok: false, error: "imports: " + imp.violations.join(",") };
  const web = join(worktree, "web");
  const tr = await transpile(built.wasm, web);
  if (!tr.ok) return { ok: false, error: "transpile: " + tr.log };
  const dest = join(WEB_APPS, spec.id);
  rmSync(dest, { recursive: true, force: true });
  cpSync(web, dest, { recursive: true });
  writeFileSync(
    join(dest, "manifest.json"),
    JSON.stringify({
      id: spec.id,
      name: { en: spec.nameEn, vi: spec.nameVi },
      version: spec.version,
      tier: "cards",
      capabilities: { storage: spec.capabilities.storage, notify: false, canvas: true },
    }),
  );
  spawnSync("node", [join(REPO, "orchestrator", "sign-web-app.mjs"), WEB_APPS, spec.id], { encoding: "utf8" });
  regenWebRegistry();
  return { ok: true };
};

const screenshot = (out) =>
  spawnSync("node", [join(REPO, "host-web", "e2e", "shot.mjs"), spec.id, out, "8784"], { encoding: "utf8" }).status === 0;

// Sharp critic: a read-only vision pass that names concrete defects and votes.
const critique = async (imgPath) => {
  const prompt =
    `Read the image file "${imgPath.split("/").pop()}" in this directory — it is a ` +
    `screenshot of a game built for: "${REQUEST}". Judge it as a player. Respond ` +
    `with ONLY a JSON object, no prose: {"good": true|false, "issues": ["..."]}. ` +
    `good=true only if it clearly looks like the request and is visually finished. ` +
    `List concrete, fixable issues (wrong positions, missing elements, ` +
    `unrecognizable sprites, overlaps, empty/placeholder areas).`;
  const r = await runClaudeOnce({
    tag: "critic",
    prompt,
    model: settings.str("PAI_AGENT_MODEL"),
    tools: ["Read"],
    cwd: SHOTS,
    timeoutMs: 120000,
  });
  try {
    const m = (r.ok ? r.text : "").match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : { good: false, issues: [] };
  } catch {
    return { good: false, issues: [] };
  }
};

console.log("round 0: initial build (agent)…");
await agentBuilder(spec, worktree, REPO);

const shots = [];
for (let r = 0; r <= ROUNDS; r++) {
  let bi = await buildInstall();
  let tries = 0;
  while (!bi.ok && tries < 2) {
    console.log(`  build failed → agent fix: ${bi.error.slice(0, 120)}`);
    await runAgentPrompt(
      worktree,
      `cargo component build --release failed:\n${bi.error}\nFix src/lib.rs so it compiles cleanly. Keep the no_std scaffolding; import only canvas/storage/log.`,
    );
    bi = await buildInstall();
    tries++;
  }
  if (!bi.ok) {
    console.log(`GIVE UP at round ${r}: ${bi.error}`);
    break;
  }
  const shot = join(SHOTS, `${spec.id}-round-${r}.png`);
  screenshot(shot);
  shots.push(shot);
  const verdict = await critique(shot);
  console.log(`round ${r}: built + shot → ${shot} | critic good=${verdict.good} issues=${JSON.stringify(verdict.issues)}`);
  if (r === ROUNDS || verdict.good) break; // early-stop when the critic is satisfied

  const issues = (verdict.issues || []).map((i) => `- ${i}`).join("\n");
  console.log(`round ${r}→${r + 1}: agent fixing the critic's issues…`);
  try {
    await runAgentPrompt(
      worktree,
      `Here is a screenshot of your game running right now: ${shot}\n` +
        `Read that image file to SEE how it currently looks. The request was: "${REQUEST}".\n` +
        `A reviewer found these specific issues — fix them concretely:\n${issues}\n` +
        (NOTE ? `Also, the player says: "${NOTE}" — address this too.\n` : "") +
        `Make the character and elements recognizable (compose many small rects into real ` +
        `sprites, not plain boxes). Keep it building (cargo component build --release), ` +
        `no_std, only canvas/storage/log.`,
    );
  } catch (e) {
    console.log(`  improve round flaked (${String(e).split("\n")[0]}); keeping last good build`);
  }
}

console.log("DONE");
shots.forEach((s) => console.log("SHOT " + s));
db._db.close();
rmSync(worktree, { recursive: true, force: true });
