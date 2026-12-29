// Builds a SKIN (the regenerable look — host-web/js/skin.js) for S5 Phase 3b. A skin is a
// self-contained module exporting initSkin(core) and registering globalThis.__PAI_SKIN; the
// core loads it by URL. Stored per-version under registry/presentations/{id}/skin.js and
// served by the orchestrator. See docs/design/shell-self-update.md.
//
// Two paths, like the app builder: buildSkinMock (deterministic, for tests + offline) derives
// a self-contained skin from the working baseline; the agent path (later) has the model write
// one from scratch against the core contract and gates it headless.
import { jsonObjectIn } from "../lib/json-file.ts";
import { paths } from "../config/paths.ts";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync, existsSync, lstatSync, rmSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { REPO } from "./pipeline.mjs";
import { log } from "../lib/log.ts";
import { runAgentPrompt } from "./builder.mjs";
import { askAboutFiles } from "../llm/ask-files.ts";
import { makeT } from "../i18n/i18n.mjs";
import { skinCriticPrompt, skinModifyPrompt, skinPrompt, skinRepairPrompt } from "../prompts/skin/prompts.ts";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { isPlainFile, readPlainFile } from "../lib/no-links.ts";
import { SKIN_ID, skinFile } from "../skins/bundled.ts";

const t = makeT(MESSAGES);

const PRES_DIR = paths.registry("presentations");
const BASELINE_SKIN = join(REPO, "host-web", "js", "skin.js");
const BASELINE_INDEX = join(REPO, "host-web", "index.html"); // the static chrome the skin styles

/** The small picture of a stored skin, beside its source: what the owner picks it by. Made by the gate. */
export const SKIN_PREVIEW = "preview.jpg";
const PREVIEW_MAX = 300_000;

const store = (id, files) => {
  const dir = join(PRES_DIR, id);
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
};

/**
 * Mock: the baseline skin has no imports, so it IS a valid self-contained skin — append the
 * global registration and a small visible tweak (the home greeting) so a preview differs.
 * No LLM; proves the store/serve/preview/apply flow end-to-end.
 * @returns {{ok:true, id:string}}
 */
export const buildSkinMock = ({ text }) => {
  const base = readFileSync(BASELINE_SKIN, "utf8");
  const tag =
    String(text || "")
      .slice(0, 24)
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .trim() || t("skin.newLook");
  const tweaked =
    base.replace("shell.greeting || (", `shell.greeting || ${JSON.stringify("✨ " + tag)} || (`) + "\nglobalThis.__PAI_SKIN = initSkin;\n";
  const id = "skin-" + createHash("sha256").update(tweaked).digest("hex").slice(0, 8);
  store(id, { "skin.js": tweaked });
  return { ok: true, id };
};

// Vision critique: read the gate's screenshot and judge the LAYOUT like a user — overlap,
// cut-off text, a sidebar over the top bar, overflow, unreadable. This is what the structural
// gate can't see; its issues feed the repair loop so the agent can actually SEE + fix them.
// `issues` are written FOR THE AGENT (precise, with positions); `note` is the same finding FOR THE OWNER, in
// the owner's language and plain words — the only part of a critique that may be shown in the chat.
export const visionCritique = async (shotPath, text) => {
  // No screenshot or no answer does not block the build (the owner's preview is the final check) — but it is
  // reported as "not looked at", never as "looks good" (AUDIT.md B17).
  if (!shotPath || !existsSync(shotPath)) return { good: true, unchecked: true, issues: [], note: "" };
  const dir = dirname(shotPath);
  const name = basename(shotPath);
  const prompt = skinCriticPrompt(name, text);
  const r = await askAboutFiles({
    tag: "skin-critic",
    prompt,
    work: "vision",
    files: [name],
    tools: ["Read"],
    cwd: dir,
    timeoutMs: 120000,
  });
  try {
    if (!r.ok) throw new Error(r.error);
    const v = jsonObjectIn(r.text);
    if (!v || typeof v.good !== "boolean") throw new Error("no verdict in the answer");
    return {
      good: !!v.good,
      issues: Array.isArray(v.issues) ? v.issues.slice(0, 8) : [],
      note: typeof v.owner_note === "string" ? v.owner_note.trim().slice(0, 400) : "",
    };
  } catch {
    return { good: true, unchecked: true, issues: [], note: "" }; // critique failed → don't block the build
  }
};

// Spawn the headless gate (host-web/e2e/skin-gate.mjs) → {ok, reason, shot}. A skin that fails
// the structural gate is NEVER offered; `shot` feeds the vision critique.
const runGate = (skinFile) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [join(REPO, "host-web", "e2e", "skin-gate.mjs"), skinFile], {
      cwd: REPO,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", () => {});
    const t = setTimeout(() => {
      try {
        p.kill("SIGKILL");
      } catch {
        /* best effort: nothing to do if it is already gone */
      }
      resolve({ ok: false, reason: "gate timeout" });
    }, 120000);
    p.on("error", (e) => {
      clearTimeout(t);
      resolve({ ok: false, reason: "gate spawn: " + e });
    });
    p.on("close", () => {
      clearTimeout(t);
      const line = out.trim().split("\n").filter(Boolean).pop();
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve({ ok: false, reason: "gate no output" });
      }
    });
  });

// The home widget board under this skin (host-web/e2e/widget-board.mjs --quick): tiles at their fixed sizes,
// none overlapping or off the board, a tile draggable to a free cell, no sideways scroll, on desktop and
// phone. CORE forces the board's layout, so what fails here is a skin that hides the row, gives it no room,
// does not use the row at all, or throws. `checked:false` = the check itself could not run (not the skin's fault).
const runBoardCheck = (skinFile) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [join(REPO, "host-web", "e2e", "widget-board.mjs"), skinFile, "--quick"], {
      cwd: REPO,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", () => {});
    const t = setTimeout(() => {
      try {
        p.kill("SIGKILL");
      } catch {
        /* best effort: nothing to do if it is already gone */
      }
      resolve({ ok: true, checked: false });
    }, 150000);
    p.on("error", () => {
      clearTimeout(t);
      resolve({ ok: true, checked: false });
    });
    p.on("close", () => {
      clearTimeout(t);
      try {
        const r = JSON.parse(out.trim().split("\n").filter(Boolean).pop());
        const why = [...(r.failures || []).map((f) => `${f.name}${f.detail ? " (" + f.detail + ")" : ""}`), r.error || ""].filter(Boolean);
        // An infrastructure error (throwaway orchestrator/web server did not start) says nothing about the skin.
        if (!r.ok && !(r.failures || []).length && r.code !== "no_board") return resolve({ ok: true, checked: false });
        resolve({ ok: !!r.ok, checked: true, reason: why.slice(0, 4).join("; ") });
      } catch {
        resolve({ ok: true, checked: false });
      }
    });
  });

/**
 * Real agent path: the model writes a self-contained skin from the contract; it must pass the
 * headless boot/render/CSP gate before it is stored + offered. On a gate failure the agent is
 * re-run with the reason (error-informed repair) up to `rounds` times. If `base` (the current
 * applied skin's source) is given, it EDITS that in place (a redesign builds on the live look).
 *
 * The agent's folder is read from outside its cage, so what it left there is not trusted to be a file: a
 * `skin.js` that is a link (to the vault, to a key) was read with the orchestrator's own access, its text put
 * into the next round's prompt, and a line appended through the link. So the agent's skin.js is read only as a
 * plain file, nothing is written back into the agent's folder after it ran, and what is checked is a copy in a
 * folder the agent never saw (the gate's screenshot is written beside that copy).
 * @param {{runAgent?: Function, gate?: Function, board?: Function, critique?: Function}} [deps] for a test
 * @returns {Promise<{ok:boolean, id?:string, error?:string}>}
 */
export const buildSkinAgent = async ({ text, onProgress, rounds = 2, seed = null, reason = "", base = null }, deps = {}) => {
  const { runAgent = runAgentPrompt, gate: gateOf = runGate, board: boardOf = runBoardCheck, critique = visionCritique } = deps;
  const dir = mkdtempSync(join(tmpdir(), "pai-skin-"));
  const own = mkdtempSync(join(tmpdir(), "pai-skin-checked-"));
  const file = join(dir, "skin.js");
  const checked = join(own, "skin.js");
  /** The agent's skin.js when it is a plain file; "" when there is none; null when something else is there. */
  const agentSkin = () => {
    if (isPlainFile(file)) return readPlainFile(file, "utf8");
    try {
      lstatSync(file);
      return null; // a link, a folder, a special file
    } catch {
      return "";
    }
  };
  /**
   * The small picture the gate took of the skin it just passed, or null. It is read at once: the next round's gate
   * writes over it. Only a plain file in the orchestrator's own folder, and of a size a picture of that kind has.
   */
  const previewOf = (gate) => {
    try {
      if (!gate.preview || dirname(gate.preview) !== own || !isPlainFile(gate.preview)) return null;
      const bytes = readPlainFile(gate.preview);
      return bytes.length > 0 && bytes.length <= PREVIEW_MAX ? bytes : null;
    } catch {
      return null; // unreadable: the skin is offered without a picture
    }
  };
  /** Store a skin that passed the checks, with its picture, and report it with what the critic said of its look. */
  const offer = (content, vis, preview) => {
    const id = "skin-" + createHash("sha256").update(content).digest("hex").slice(0, 8);
    store(id, { "skin.js": content, ...(preview ? { [SKIN_PREVIEW]: preview } : {}) });
    return { ok: true, id, issues: vis.good ? [] : vis.issues, note: vis.good ? "" : vis.note, unchecked: !!vis.unchecked };
  };
  try {
    copyFileSync(BASELINE_SKIN, join(dir, "reference-skin.js"));
    copyFileSync(BASELINE_INDEX, join(dir, "reference-index.html")); // the real chrome DOM + classes to style
    if (base)
      writeFileSync(file, base); // modify mode: start from the CURRENT applied skin
    else if (seed) writeFileSync(file, seed); // repair mode: start from the broken skin
    let lastErr = reason || t("skin.noFile");
    // A skin that runs and follows every rule the checks hold, but whose look the critic still faulted. A later
    // round is asked to mend the look; when that round breaks the skin instead, this one is offered (the owner's
    // preview is the last word on a look). Before, it was thrown away and the build ended on the later round's
    // failure: a request that had produced a working skin in its first round was reported as impossible.
    let bootable = null;
    /** One line per round in the log: what was checked and why the round did not end the build. */
    const said = (round, what) => log.info("skin", `round ${round + 1}/${Math.max(1, rounds)}: ${String(what).slice(0, 600)}`);
    for (let round = 0; round < Math.max(1, rounds); round++) {
      const modifying = !!base && round === 0; // round 0 edits the current skin; later rounds repair
      const repairing = !modifying && (round > 0 || !!seed);
      if (onProgress) onProgress({ phase: t(modifying ? "skin.phase.modify" : repairing ? "skin.phase.repair" : "skin.phase.write") });
      const broken = repairing || modifying ? agentSkin() || "" : "";
      const prompt = modifying ? skinModifyPrompt(text) : repairing ? skinRepairPrompt(text, lastErr, broken) : skinPrompt(text);
      await runAgent(dir, prompt, onProgress);
      let content = agentSkin();
      if (content === null) {
        lastErr = "skin.js must be a plain file you write in this directory: a link or a folder in its place is not read";
        said(round, "no skin: " + lastErr);
        continue;
      }
      if (!content) {
        lastErr = t("skin.noFile");
        said(round, "no skin file was written");
        continue;
      }
      if (!content.includes("__PAI_SKIN")) content += "\nglobalThis.__PAI_SKIN = initSkin;\n";
      writeFileSync(checked, content); // the orchestrator's own copy: what is checked, and what is stored
      if (onProgress) onProgress({ phase: t("skin.phase.gate") });
      const gate = await gateOf(checked);
      if (!gate.ok) {
        lastErr = gate.reason || "fail";
        said(round, "the gate refused it: " + lastErr);
        continue;
      }
      if (onProgress) onProgress({ phase: t("skin.phase.board") });
      const board = await boardOf(checked);
      if (!board.ok) {
        lastErr = `the home WIDGET BOARD does not work under this skin: ${board.reason}. Keep ALL home widget tiles as direct children of ONE ".soft-row" element (each with data-pid), give that row real width, never hide it, and do not size, position or re-flow the tiles yourself — the core lays them out on its grid.`;
        said(round, "the widget board does not work under it: " + board.reason);
        continue;
      }
      // Structural pass → judge the LOOK (overlap/cutoff/overflow) the gate can't see, and
      // feed any issues back so the agent can actually fix them. On the last round we accept a
      // bootable skin anyway (the owner's preview is the final visual check).
      if (onProgress) onProgress({ phase: t("skin.phase.vision") });
      const preview = previewOf(gate);
      const vis = await critique(gate.shot, text);
      const lastRound = round === Math.max(1, rounds) - 1;
      if (vis.good || lastRound) {
        said(round, vis.good ? "passed every check" : "passed the checks; the critic's remarks go to the owner with the preview");
        return offer(content, vis, preview);
      }
      bootable = { content, vis, preview };
      lastErr = t("skin.layoutIssues", { issues: vis.issues.join("; ") });
      said(round, "it runs, but the critic faulted the look: " + vis.issues.join("; "));
    }
    if (bootable) {
      log.info("skin", "a later round broke the skin: offering the earlier one that passed the checks");
      return offer(bootable.content, bootable.vis, bootable.preview);
    }
    return { ok: false, error: t("skin.gateFailed", { rounds: Math.max(1, rounds), error: lastErr }) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(own, { recursive: true, force: true });
  }
};

/**
 * Repair a previously-built skin that broke (e.g. it reverted at runtime on real data): read
 * it and have the agent fix it in place, gated. Agent-only (the mock can't diagnose).
 * @returns {Promise<{ok:boolean, id?:string, error?:string}>}
 */
export const buildSkinRepair = async ({ id, reason, onProgress }) => {
  // The id comes from a request: anything but a skin's id would be joined into a path as it is.
  const brokenPath = SKIN_ID.test(String(id)) ? skinFile(id, "skin.js") : "";
  if (!brokenPath || !existsSync(brokenPath)) return { ok: false, error: t("skin.noOldSkin") };
  const seed = readFileSync(brokenPath, "utf8");
  return buildSkinAgent({
    text: "(keep the idea/aesthetic of the old version, only fix it so it runs)",
    seed,
    reason: reason || t("skin.revertedReason"),
    onProgress,
  });
};

/**
 * Build a skin version. The agent path when useAgent (the model writes a skin, gated
 * headless); otherwise the deterministic mock (tests + offline).
 * @returns {Promise<{ok:boolean, id?:string, error?:string}>}
 */
export const buildSkin = async ({ text, useAgent = false, baseId = null, onProgress } = {}) => {
  try {
    if (!useAgent) return buildSkinMock({ text });
    // Build ON the currently-applied skin (if any + on disk) so a redesign is incremental, not
    // a reset to baseline. baseId === "baseline"/absent → write fresh from the baseline contract.
    let base = null;
    if (baseId && SKIN_ID.test(String(baseId))) {
      const p = skinFile(baseId, "skin.js");
      if (existsSync(p)) base = readFileSync(p, "utf8");
    }
    return await buildSkinAgent({ text, base, onProgress });
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
};
