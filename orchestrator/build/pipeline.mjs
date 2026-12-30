// Build + verify + sign + publish pipeline. The builder step is injected so a
// mock (tests/offline) and the real `claude -p` agent share this path.
//
// Everything that shells out is async (spawn, not spawnSync) so one slow build
// never blocks the server, SSE, approvals, or other builds. Concurrent builds
// take separate target dirs from a pool, so they don't lock each other.
import { jsonObjectIn } from "../lib/json-file.ts";
import { isPlainFile } from "../lib/no-links.ts";
import { signedBy } from "../security/devices.ts";
import { probeToken } from "../security/sessions.ts";
import { log } from "../lib/log.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
  rmSync,
  existsSync,
  statSync,
  mkdtempSync,
} from "node:fs";
import { join } from "node:path";
import { askAboutFiles } from "../llm/ask-files.ts";
import { signAs, verifyWith, sha256sums, sha256hex } from "../security/keys.mjs";
import { hardBuildModel } from "./build-agents.mjs";
import { slugify, shortTitle, runAgentPrompt, mockBuilder, fixToolsFor, selfTestFor, resumableSession } from "./builder.mjs";
import { graphicsCapsFix, graphicsRunFix, graphicsSourceFix } from "../prompts/build/graphics.ts";
import { kindChange } from "./graphics-build.ts";
import { throwIfCancelled, commitPoint, openAmendWindow, isCancelled } from "./build-control.mjs";
import { widenedScopes, parseManifestCaps, connectorGrants, reservedDataTypesIn } from "../runtime/capabilities.mjs";
import { contractProblems, declFromSchema } from "../data/contracts.ts";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { recentMemory } from "./app-repo.mjs";
import { snapshotSource, checkDiffScope, hardViolations, summarizeViolations } from "./diff-scope.mjs";
// The repository root is defined once, in config/paths.ts; re-exported here because many modules import it from the pipeline.
import { REPO } from "../config/paths.ts";
import { t, SHOTS_DIR, WEB_APPS, acquireTarget, releaseTarget, run } from "./env.ts";
import { capsOf, requiredSigner, bundleFiles, assembleBundle, bundleIcon, sourceFileOf } from "./bundle.ts";
import { createWorktree, appRuntime, highestExistingVersion, latestSource } from "./worktree.ts";
import { buildWorktree, cargoErrorSummary, verifyImports, transpile, fuzz } from "./toolchain.ts";
import { publishBundle, installToWeb, probeInstall, snapshotInstall, restoreInstall, dropSnapshot } from "./publish.ts";
import {
  noChangeReason,
  exploreTranscript,
  probeRuntime,
  connectorFailure,
  functionalFailure,
  tickEnabledOf,
  probePlaytest,
} from "./probes.ts";
import {
  playtestFixInstruction,
  fetchApiDocs,
  functionalFixInstruction,
  connectorFixInstruction,
  exploreReviewInstruction,
  designFixInstruction,
  apiHostsIn,
  lookupApiDocs,
} from "./fix-prompts.ts";
import { keepLanguageNote } from "../prompts/build/prompts.ts";
import { connectorFix } from "../prompts/build/blocks.ts";
import { connectorsNotShown } from "./connector-check.ts";
import { shouldVisionReview } from "./decisions.ts";
import { roundFixPrompt } from "../prompts/build/rounds.ts";
import { removeLeftovers } from "../apps/lifecycle.ts";
import { whileBuilding } from "./running.ts";
import { importBuilder, isImport, markImported } from "./import.ts";
import { markStarter, offMachineCaps, starterBuilder } from "../apps/starter.ts";
import { readPictureList } from "./pictures.ts";
import { badSignature } from "../lib/fail.ts";
export { noChangeReason, exploreFindings, exploreTranscript, probeFunctional, probeFlows, probePlaytest } from "./probes.ts";
export {
  renameApp,
  deleteApp,
  listTrash,
  isTrashEntry,
  pruneTrash,
  purgeTrashed,
  capsObject,
  restoreApp,
  revertApp,
} from "../apps/lifecycle.ts";
export { publishBundle, regenWebRegistry, rollbackOrphanPreviews, syncInstallCodes } from "./publish.ts";
export { buildWorktree, cargoErrorSummary, verifyImports, transpile, fuzz } from "./toolchain.ts";
export { createWorktree, latestSource } from "./worktree.ts";
export { requiredSigner, manifestIcon, bundleIcon } from "./bundle.ts";
export { REPO } from "../config/paths.ts";

/** Did a modify REWRITE the app instead of editing it? Compare CONTENT overlap, not size — a
 *  rewrite can be a similar size (the resume went 52KB→33KB = 62%, so a size cap misses it). If the
 *  new source keeps fewer than `keep` of the seed's non-trivial lines, it was rewritten. Pure/tested. */
export const looksRewritten = (seedSrc, newSrc, keep = 0.4) => {
  const lines = (s) =>
    new Set(
      String(s || "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 12),
    );
  const seed = lines(seedSrc);
  if (seed.size < 20) return false; // too small to judge an edit-vs-rewrite
  let kept = 0;
  for (const l of lines(newSrc)) if (seed.has(l)) kept++;
  return kept / seed.size < keep;
};

/** After a modify, if the agent REWROTE instead of editing (see looksRewritten), restore the
 *  original source and re-prompt once for a minimal edit. Shared by buildVerify + buildWithFeedback. */
const maybeUndoRewrite = async (spec, worktree, targetDir, canFix, onProgress) => {
  // DISABLED (Dec 2 2026): this restored the original + forced a SECOND agent round whenever the new source
  // kept <40% of the seed's exact-trimmed lines — a dumb line-overlap heuristic that false-positives on a
  // legitimate feature-add (JS reformatting / renamed vars easily drop below 40% without being a rewrite),
  // doubling build time. It existed to catch the OLD "modify rewrites everything" bug, whose real cause was
  // that a JS modify never SEEDED the old code (agent started from a blank template). That is fixed now
  // (latestSource/createWorktree seed src/app.js + the modify-mode prompt). With the seed + prompt +
  // browser flow-gate as the real safeguards, trust the model's edit instead of a crude ratio.
  return;
};

/**
 * The two checks on what the agent's FIRST pass changed, shared by every build path (the standard one and the
 * game path, which used to skip both — AUDIT.md B6). Returns the result to stop the build with, or null.
 *
 * diff_scope — a deterministic gate on WHAT was changed (path scope / symlink / secret / deletion). bwrap
 * blocks writes OUTSIDE the worktree; this catches wrong edits INSIDE it (a cargo-dep injection, a build.rs,
 * a symlink, a hardcoded secret). Hard violations FAIL the build. Mechanical only: "edited the wrong function"
 * is a behaviour question. Off with PAI_DIFF_SCOPE=off. Only the first pass is checked; fix rounds are
 * tightly-scoped re-prompts.
 *
 * No-op guard — if the FUNCTIONAL source (app code + manifest) is byte-identical to the seed, nothing
 * changed. Publishing a new version and announcing "done" would be a lie. flows.json / DEV_LOG churn alone is
 * not a functional change. Reported with the agent's own reason (it may be "already there" or "could not do
 * it" — the OS must not guess which). It holds for a CREATE too: there the seed is the starter template, and
 * an agent that declined to build (it wrote its reason and touched nothing) used to get the untouched starter
 * — a Vietnamese notes list — built, approved and installed under the new app's name.
 */
const firstPassGate = (spec, worktree, scopeBaseline, { canFix, logBefore, readLog, onProgress }) => {
  if (canFix && settings.raw("PAI_DIFF_SCOPE") !== "off") {
    const scope = checkDiffScope(worktree, scopeBaseline, { isModify: spec.isModify });
    const hard = hardViolations(scope.violations);
    if (hard.length) {
      onProgress({ phase: t("build.scopeBlocked", { summary: summarizeViolations(hard).slice(0, 60) }) });
      return { ok: false, error: t("build.scopeError", { summary: summarizeViolations(hard) }) };
    }
    if (scope.violations.length) onProgress({ phase: "diff-scope (advisory): " + summarizeViolations(scope.violations).slice(0, 60) });
  }
  if (settings.raw("PAI_NOOP_GUARD") !== "off") {
    const now = snapshotSource(worktree);
    // The icon counts: a Rust modify that only redraws icon.svg IS the change that was asked for (it used to be
    // reported as "no change" — AUDIT.md B23). A JS app keeps its icon in manifest.toml.
    // Every file under src/ counts: a JavaScript app may keep its code in several.
    const watched = new Set(["manifest.toml", "icon.svg", "icon.png", "pictures.json"]);
    for (const f of [...scopeBaseline.keys(), ...now.keys()]) if (f.startsWith("src/")) watched.add(f);
    const changed = [...watched].some((f) => {
      const a = scopeBaseline.get(f),
        b = now.get(f);
      if (!a && !b) return false;
      return !a || !b || a.sha !== b.sha;
    });
    if (!changed) return { ok: false, noChange: true, reason: noChangeReason(logBefore, readLog()), error: t("build.noChange") };
  }
  // A list of pictures that cannot be read is said to the agent now, while it can still fix it (build/pictures.ts).
  const pictures = readPictureList(worktree);
  if (pictures && "error" in pictures) return { ok: false, error: "pictures.json: " + pictures.error };
  return null;
};

/** What the fuzz step found, in words: its faults, or — when the test host gave no report at all (it crashed
 *  or was stopped) — that, with the end of its output. It used to read "fuzz faults: undefined". */
const fuzzWhy = (fz) =>
  fz.faults
    ? `faults ${JSON.stringify(fz.faults)}`
    : `the test host gave no report (${fz.reason || "unknown"})${fz.log ? ": " + String(fz.log).replace(/\s+/g, " ").slice(-300) : ""}`;

/** The agent's own log in a worktree ("" when there is none). */
const devLogOf = (worktree) => {
  try {
    return readFileSync(join(worktree, "DEV_LOG.md"), "utf8");
  } catch {
    return "";
  }
};

/**
 * Build + verify a spec (no signing). Retries up to maxRounds. Each attempt
 * takes a target dir from the pool and cleans its worktree afterward, so builds
 * don't block each other and the workspace doesn't pile up.
 *
 * `probe` (e.g. {net:true}) turns on the functional runtime check: after the build passes
 * compile/import/fuzz, RUN it and re-prompt the agent with what it actually did until it works
 * for the user — or, if it can't, FAIL without publishing (and restore the previous install), so
 * a stuck repair never ships something worse than what's already there.
 * `design` (a new app only): once the build passes, its preview is installed, a reviewer looks at it and the
 * agent gets ONE round with the notes — all BEFORE the owner sees or approves anything. It used to run after
 * the owner had approved, and replaced the app they had just accepted. `reprompt` is the agent call of that
 * round (a test passes its own).
 * Returns { ok, bundleDir, sums, bundleHash } or { ok:false, error }.
 */
/**
 * Give a spec what the data-contract gate reads from the store: every declared type with its owner, how many
 * records each type holds, and the records of a type. As a property that is NOT part of the spec's data — a
 * spec is stored with its approval and sent to the shell; the owner's records must never ride on it.
 */
export const attachDataStore = (ctx, spec) => {
  if (!ctx?.db?._db || !spec) return spec;
  const E = makeEntities(ctx.db._db);
  const store = {
    declared: () =>
      (E.allTypes() || [])
        .map((t) => {
          const d = declFromSchema(t.json_schema, t.description);
          return d ? { name: t.name, ...d } : null;
        })
        .filter(Boolean),
    counts: () => Object.fromEntries((E.activeTypeCounts() || []).map((r) => [r.type, r.count])),
    records: (type) => (E.query({ filter: { type, limit: 500 }, grants: ALL_GRANTS }).items || []).map((e) => e.data),
  };
  Object.defineProperty(spec, "dataStore", { value: store, enumerable: false, configurable: true });
  return spec;
};

/**
 * May this build be installed as a preview and run for real before anyone has signed it?
 *
 * A preview is installed where the shell serves apps from, with the permissions the AGENT wrote, and run in a
 * browser against the running orchestrator: the app reads what it is already approved to read. A change or a
 * repair that asks for MORE (a new host, images from any host, …) used to be run that way before the signer
 * was decided, so the wider permission was in force with the owner's data on screen, and a host nobody
 * approved could be sent it. Such a build is not run live: it is refused (a repair, a nightly pass) or waits
 * for the owner's signature (a change), and is run after that.
 * A new app has no approved permissions and nothing stored yet: it is previewed as before.
 * @param {object} spec the build's spec, with the permissions its manifest asks for now
 * @param {object|null} approvedCaps the permissions of the installed version (null: a new app)
 */
/**
 * Give a spec the connectors its build is told about: the tools of those the request names or the app already
 * holds (in the agent's first prompt), and the lookup for one the manifest turns out to hold that was not among
 * them (build/connector-check.ts). The lookup is not part of the spec's data, like the data store above.
 * @param {string} text the request, or "" for a repair
 * @param {object|null} caps the installed version's capabilities
 */
export const attachConnectors = (ctx, spec, text, caps) => {
  spec.connectorTools = ctx?.connectorTools ? ctx.connectorTools(text, caps) : [];
  if (ctx?.connectorInfo) Object.defineProperty(spec, "connectorInfo", { value: ctx.connectorInfo, enumerable: false, configurable: true });
  return spec;
};

export const livePreviewAllowed = (spec, approvedCaps) =>
  !approvedCaps || requiredSigner(approvedCaps, capsOf(spec), { foreignTypes: foreignTypesOf(spec) }) === "agent";

export const buildVerify = async (
  spec,
  builder,
  {
    maxRounds = 3,
    onProgress = () => {},
    probe = null,
    design = null,
    pictures = null,
    reprompt: repromptOpt,
    approvedCaps = null,
    runLive = probeRuntime,
  } = {},
) => {
  const reprompt = repromptOpt || runAgentPrompt;
  // ONE worktree for the whole attempt: the agent writes once, then each failed
  // check RE-PROMPTS it IN PLACE with the specific error (compile log / bad import /
  // fuzz fault) instead of a blind rebuild from scratch — far better convergence,
  // and the cargo cache stays warm. The mock builder is deterministic (re-prompting
  // it is pointless), so for it a failure stops immediately.
  const worktree = createWorktree(spec);
  const scopeBaseline = snapshotSource(worktree); // for diff_scope: source state BEFORE the agent edits
  const targetDir = await acquireTarget();
  // An import (build/import.ts) has no agent behind it either: what fails a gate is refused, not sent to a model.
  const canFix = builder !== mockBuilder && !isImport(builder);
  const HARD_MODEL = hardBuildModel();
  // Functional repair needs a couple more passes than a compile fix — a parse bug is subtler.
  const rounds = probe ? Math.max(maxRounds, 4) : maxRounds;
  let snap = null; // the live install as it was before this build's first probe preview
  let reviewed = false,
    stash = null,
    stashGood = null; // one optional usage-review round; the pre-review bundle is kept
  let lastErr = "";
  // Why a round did not pass, in the orchestrator's log: the short reason, and under it what the check itself
  // said (a compiler's last lines, what a run in a browser saw). The log used to hold nothing between "repair
  // round 2" and the outcome, so a build that took four rounds could not be explained afterwards. Not what a
  // live probe read: that is the owner's data.
  const roundFailed = (round, detail = "") =>
    log.info(
      "build",
      `${spec.id} v${spec.version}: round ${round + 1} of ${rounds} did not pass: ${lastErr}` +
        (String(detail).trim() && !lastErr.includes(String(detail).trim())
          ? "\n" + String(detail).trim().slice(-2000).replace(/^/gm, "    ")
          : ""),
    );
  // A NEW app that holds a connector is run once on its preview, so that a call the OS would refuse (a tool that does
  // not exist, arguments that do not fit, an HTTP request to a tool server) goes back to the agent before the owner is
  // asked anything. Nothing is sent to the service: the owner has not approved the app yet (handleConnectorTry). Only
  // its connector calls are judged, everything else it asks for is refused at this point. At most twice, and never on
  // the last round: what is left is found again, and told, by the run after the approval.
  let connectorRuns = 0;
  // A bundle that passed everything else is kept before the agent is sent back for a connector call: should the round
  // break it, or nothing help, it is this one that is shipped.
  const keepGood = (good, bundleDir) => {
    stash = bundleDir + ".prereview";
    rmSync(stash, { recursive: true, force: true });
    cpSync(bundleDir, stash, { recursive: true });
    stashGood = good;
  };
  const connectorsWrong = async (good, bundleDir, sums, round) => {
    const wrong = await connectorPass(bundleDir, sums, round);
    if (!wrong) return null;
    keepGood(good, bundleDir);
    lastErr = "functional: " + wrong.reason;
    onProgress({ phase: t("phase.testRun", { reason: wrong.reason.slice(0, 50) }) });
    return connectorFixInstruction(wrong.v, spec.runtime);
  };
  const connectorPass = async (bundleDir, sums, round) => {
    if (approvedCaps || !canFix || connectorRuns >= 2 || round >= rounds - 1 || !connectorGrants(spec.capabilities).length) return null;
    connectorRuns++;
    let v = null;
    try {
      notDeleted(spec);
      if (!snap) snap = snapshotInstall(spec.id);
      probeInstall(spec, bundleDir, sums);
      v = await runLive(spec.id);
    } catch (e) {
      if (isCancelled(e)) throw e;
      log.warn("build/pipeline", "the connector calls of the new app were not tried", e);
    }
    throwIfCancelled();
    const reason = v && connectorFailure(v);
    return reason ? { v, reason } : null;
  };
  // The design round. Returns the bundle to finish with, or null when the agent was given notes and the loop
  // must build again. The good bundle is stashed first (as for the usage review): a design round that breaks
  // the build, or burns the round budget, falls back to it.
  let designed = false;
  const designPass = async (good, bundleDir, sums, round) => {
    if (!design || designed || !canFix || round >= rounds - 1 || !livePreviewAllowed(spec, approvedCaps)) return good;
    designed = true;
    let v = null;
    try {
      notDeleted(spec);
      if (!snap) snap = snapshotInstall(spec.id);
      probeInstall(spec, bundleDir, sums);
      onProgress({ phase: t("phase.design") });
      v = await design(spec.id);
    } catch (e) {
      if (isCancelled(e)) throw e;
      log.warn("build/pipeline", "the design review did not run", e);
    }
    throwIfCancelled();
    const issues = v && v.ok && !v.good ? (v.issues || []).filter(Boolean) : [];
    if (!issues.length) return good;
    stash = bundleDir + ".prereview";
    rmSync(stash, { recursive: true, force: true });
    cpSync(bundleDir, stash, { recursive: true });
    stashGood = good;
    onProgress({ phase: t("phase.designNotes", { finding: String(issues[0]).slice(0, 44) }) });
    await reprompt(
      worktree,
      designFixInstruction(issues, v.theme, spec.runtime) + keepLanguageNote(spec) + selfTestFor(spec),
      onProgress,
      undefined,
      fixToolsFor(spec),
      false,
      targetDir,
    ).catch(() => {});
    return null;
  };
  // Declaration-only caps (e.g. `schedule`) have NO wasm import, so verifyImports can't anchor them —
  // a modify that rewrites manifest.toml silently drops them (how so-tay lost `schedule`). Seeding the
  // real manifest (createWorktree) starts it right; this GUARANTEES survival even if the agent rewrites
  // the manifest, by re-injecting the previous declaration below. Mirrors the prevWidget/prevIcon/
  // prevExpand preservation done at install time.
  const connectorsAsked = new Set(); // connectors looked up for this build: each is corrected at most once
  let prevSchedule = "";
  try {
    const pm = spec.seedSrc ? join(spec.seedSrc, "..", "..", "manifest.toml") : null;
    if (pm && existsSync(pm)) {
      const mm = readFileSync(pm, "utf8").match(/\[capabilities\.schedule\][^[]*/);
      if (mm) prevSchedule = mm[0].trim();
    }
  } catch {
    /* missing or unreadable: keep the default */
  }
  try {
    // An owner amendment ("while you're at it…") can be folded into THIS pass while the agent works; the
    // spec's request text is kept in step so the no-op/rewrite checks and every fix round judge the build
    // against the amended request. Later rounds are narrow repairs — an amendment arriving then is queued.
    const closeAmend = openAmendWindow((t) => {
      const add = `\nAlso (added by the user while this was being built): ${t}`;
      spec.changeText = (spec.changeText || "") + add;
      spec.brief = (spec.brief || "") + add;
    });
    const readLog = () => devLogOf(worktree);
    const logBefore = readLog();
    try {
      await builder(spec, worktree, REPO, onProgress, targetDir);
    } finally {
      closeAmend();
    }
    throwIfCancelled();
    await maybeUndoRewrite(spec, worktree, targetDir, canFix, onProgress); // modify must EDIT, not rewrite
    const stop = firstPassGate(spec, worktree, scopeBaseline, { canFix, logBefore, readLog, onProgress });
    if (stop) return stop;
    for (let round = 0; round < rounds; round++) {
      throwIfCancelled(); // a cancelled agent round is swallowed below — stop here, before another gate pass
      // The orchestrator reads manifest.toml below and may WRITE to it (the schedule re-inject), outside the cage.
      // The first-pass check refuses a link, but it runs once: an agent's later round (a fix, a design note) could
      // replace the file with a link to anywhere, and the write followed it. Checked every round.
      if (!isPlainFile(join(worktree, "manifest.toml"))) return { ok: false, error: t("build.manifestNotPlain") };
      // The app's OWN manifest.toml is the source of truth for capabilities (it
      // matches the code the agent actually wrote). verifyImports enforces
      // imports ⊆ declared caps; sensitive gains still need owner approval.
      spec.capabilities = parseManifestCaps(readFileSync(join(worktree, "manifest.toml"), "utf8"));
      // Re-inject a dropped declaration-only cap so a manifest rewrite can't silently disable scheduling.
      if (prevSchedule && !spec.capabilities.schedule) {
        const mpath = join(worktree, "manifest.toml");
        writeFileSync(mpath, readFileSync(mpath, "utf8").trimEnd() + "\n\n" + prevSchedule + "\n");
        spec.capabilities = parseManifestCaps(readFileSync(mpath, "utf8"));
      }
      const srcFile = sourceFileOf(spec); // what a fix prompt names: src/app.js for a JS app (they used to be told src/lib.rs — AUDIT.md B22)
      // A data grant on a type that belongs to the OS is dropped (capabilities.mjs). Left at that, the app was
      // built with a data grant on nothing. Send it back once with the reason and what to use instead.
      const reserved = reservedDataTypesIn(readFileSync(join(worktree, "manifest.toml"), "utf8"));
      if (reserved.length && canFix && round < rounds - 1) {
        lastErr = "reserved data type: " + reserved.join(", ");
        roundFailed(round);
        onProgress({ phase: t("phase.fix", { round: round + 2, total: rounds, model: "" }) });
        await runAgentPrompt(
          worktree,
          `manifest.toml asks for [capabilities.data] on ${reserved.map((x) => `"${x}"`).join(", ")}. ` +
            `${reserved.length > 1 ? "Those types belong" : "That type belongs"} to the OS (the owner's memory, files, the chat) and an app is never granted ` +
            `${reserved.length > 1 ? "them" : "it"}: the grant is dropped and the app is left with nowhere to keep its records. Use a type name of this app's OWN ` +
            `for its records (for example "${String(spec.id).replace(/-/g, "_")}_item") — in manifest.toml (read, write, subscribe) AND in every ` +
            `query/commit/subscribe in ${srcFile}. Change nothing else.` +
            keepLanguageNote(spec) +
            selfTestFor(spec),
          onProgress,
          undefined,
          fixToolsFor(spec),
          false,
          targetDir,
        ).catch(() => {});
        continue;
      }
      // Data contracts (docs/data-contracts.md): every type the app writes has a declared shape, its own
      // declarations take no other app's type, and a change keeps the records already stored readable.
      const contract = contractProblems(
        readFileSync(join(worktree, "manifest.toml"), "utf8"),
        spec.id,
        spec.capabilities?.data?.write || [],
        spec.dataStore ? spec.dataStore.declared() : [],
        spec.dataStore ? spec.dataStore.counts() : {},
        spec.dataStore ? spec.dataStore.records : null,
      );
      spec.contractProblems = contract;
      if (contract.length && canFix && round < rounds - 1) {
        lastErr = "data contract: " + contract.join(" | ").slice(0, 300);
        roundFailed(round);
        onProgress({ phase: t("phase.fix", { round: round + 2, total: rounds, model: "" }) });
        await runAgentPrompt(
          worktree,
          `manifest.toml does not describe the app's data correctly:\n- ${contract.join("\n- ")}\n` +
            `Fix manifest.toml so every data type the app writes has a [data.types.<name>] table that matches what ` +
            `${srcFile} actually stores, and change ${srcFile} only where it must follow. Change nothing else.` +
            keepLanguageNote(spec) +
            selfTestFor(spec),
          onProgress,
          undefined,
          fixToolsFor(spec),
          false,
          targetDir,
        ).catch(() => {});
        continue;
      }
      // A connector the manifest holds that the agent was never shown: look it up and send the agent back with
      // what it is and the tools it has, before anything is built (build/connector-check.ts).
      const unseen =
        spec.connectorInfo && canFix && round < rounds - 1
          ? connectorsNotShown(spec.capabilities, spec.connectorTools, connectorsAsked)
          : [];
      if (unseen.length) {
        for (const name of unseen) connectorsAsked.add(name);
        // A connector the installed version already held is corrected only when there is a tool list to give:
        // a change to a working app is not sent round because a server did not answer just now.
        const held = new Set(connectorGrants(approvedCaps).map((g) => g.name));
        const info = (await spec.connectorInfo(unseen).catch(() => [])).filter(
          (c) => !held.has(c.id) || (c.kind === "mcp" && c.tools.length),
        );
        throwIfCancelled();
        const text = connectorFix(info, srcFile);
        if (text) {
          spec.connectorTools = [...(spec.connectorTools || []), ...info.filter((c) => c.kind === "mcp" && c.tools.length)];
          lastErr = "connector not shown to the agent: " + unseen.join(", ");
          roundFailed(round);
          onProgress({ phase: t("phase.fix", { round: round + 2, total: rounds, model: "" }) });
          await reprompt(
            worktree,
            text + keepLanguageNote(spec) + selfTestFor(spec),
            onProgress,
            undefined,
            fixToolsFor(spec),
            false,
            targetDir,
          ).catch(() => {});
          continue;
        }
      }
      // The kind of app (a graphics app or not) is the spec's; a manifest that says otherwise is not built.
      const kind = kindChange(spec, worktree);
      const built = kind ? { ok: false, wasm: "", log: kind } : await buildWorktree(worktree, targetDir);
      let fix = "";
      let detail = ""; // what the failed check said, for the log
      if (!built.ok) {
        lastErr = "build failed: " + cargoErrorSummary(built.log);
        detail = built.log;
        fix =
          spec.runtime === "graphics"
            ? graphicsSourceFix(built.log.slice(-2500))
            : spec.runtime === "js"
              ? `src/app.js cannot be packaged:\n${built.log.slice(-1500)}\nFix src/app.js so it loads: valid JavaScript (an ES module), the init + onEvent exports, and no import other than 'pai:os/<iface>@0.1.0' (the @0.1.0 suffix is required). Edit only src/app.js and manifest.toml.`
              : `cargo component build --release failed:\n${built.log.slice(-1500)}\nFix src/lib.rs so it compiles. Keep #![no_std]+alloc and the #[global_allocator]/#[panic_handler]/memcpy/memmove/memset/memcmp exactly. Edit only src/lib.rs and manifest.toml.`;
      } else {
        const imp = await verifyImports(built.wasm, spec.capabilities);
        if (!imp.ok) {
          lastErr = "import/capability mismatch: " + imp.violations.join(", ");
          fix =
            spec.runtime === "graphics"
              ? graphicsCapsFix(imp.violations)
              : `The app's code imports pai:os interfaces that manifest.toml does NOT declare: ${imp.violations.join(", ")}. The code USES them, so the fix is almost always to DECLARE them in manifest.toml — do NOT delete the code that uses them, and do NOT go exploring the repo. Exact syntax:\n  scratch -> under [capabilities]:  scratch = true\n  storage -> under [capabilities]:  storage = "own"\n  notify  -> under [capabilities]:  notify = true\n  canvas  -> under [capabilities]:  canvas = true\n  data -> [capabilities.data]\\nread = ["<type>"]\\nwrite = ["<type>"]\\nsubscribe = ["<type>"]\n  net  -> [capabilities.net]\\nhosts = ["<the host from the net::get URL, e.g. api.open-meteo.com>"]\\ndaily_cap = 200\n  ai   -> [capabilities.ai]\\ntier = "fast"\\ndaily_cap = 50\n  files-> [capabilities.files]\\ndaily_cap = 1000\n  context -> under its OWN section:  [capabilities.context]   (plain, no fields)\n  player  -> under its OWN section:  [capabilities.player]    (plain, no fields)\n  bucket  -> [capabilities.bucket]\\nname = "<registered bucket id>"\n  connector -> [capabilities.connector]\\nname = "<registered connector id>"\nALTERNATIVELY, if the app does not actually need an interface (e.g. you imported scratch/storage but never really use it), REMOVE that import from ${srcFile} instead. Edit ONLY ${srcFile} and manifest.toml; then build again.`;
        } else {
          const web = join(worktree, "web");
          const tr = await transpile(built.wasm, web);
          if (!tr.ok) {
            lastErr = "transpile failed: " + tr.log;
            fix = `jco transpile failed after a successful build:\n${tr.log}\nFix ${srcFile}. Edit only ${srcFile} and manifest.toml.`;
          } else {
            const bundleDir = assembleBundle(spec, built.wasm, worktree, web);
            const fz = await fuzz(bundleDir);
            if (!fz.ok) {
              // A graphics app's fault name says little ("instantiation_error"): the first line of what the
              // browser saw goes with it, in the log and in what the owner is told when the build fails.
              const seen =
                spec.runtime === "graphics"
                  ? String(fz.log || "")
                      .split("\n")
                      .slice(0, 2)
                      .join(" ")
                      .slice(0, 240)
                  : "";
              lastErr = "fuzz: " + fuzzWhy(fz) + (seen ? `: ${seen}` : "");
              detail = String(fz.log || "");
              fix =
                spec.runtime === "graphics"
                  ? graphicsRunFix(String(fz.log || fuzzWhy(fz)))
                  : `The app failed pre-install fuzz: ${fuzzWhy(fz)}. A "trap" means it panics on some input; "schema_error" means it emitted an invalid card/view. Handle ALL inputs without panicking and only emit valid output (per the schemas). Edit only ${srcFile}.`;
            } else {
              const sums = sha256sums(bundleFiles(bundleDir));
              const good = { ok: true, bundleDir, sums, bundleHash: sha256hex(sums) };
              // The pictures the app asks for (its pictures.json) are made HERE: the build compiles and passed
              // its static checks, and nothing has looked at the app in a browser yet. Made after the checks
              // (as at first), the trial run saw empty boxes, reported "4 pictures could not be loaded" and sent
              // the agent to repair an app that was fine (docs/graphics.md). A picture that cannot be made is
              // reported, never fatal.
              if (pictures) good.pictures = await pictures(bundleDir).catch(() => null);
              // A graphics app was run in a browser by the step above (toolchain.ts fuzz), which is all that can be
              // run of it: it has no view for the playtest to press and none for the design review to read.
              if (spec.runtime === "graphics") {
                if (fz.unchecked) log.warn("build/pipeline", `${spec.id}: the graphics app was not run in a browser — ${fz.unchecked}`);
                return good;
              }
              const isNetAi = !!(spec.capabilities.net || spec.capabilities.ai);
              // Leg 3 — deterministic headless playtest for interactive/time/canvas apps (NOT net/ai: headless
              // has no live net, so those keep the live probeRuntime path below). ADVISORY: a failure drives a
              // fix round, but if it can't go green within the round budget we still ship (never block a build).
              // SKIP the Node playtest for JS apps: a componentized-JS app embeds a JS engine that needs
              // WASI, and providing WASI in the Node worker would hand UNTRUSTED wasm real filesystem access
              // (preview2-shim's node fs). The browser flow-gate (verifyAndReport → probeFlows) runs them
              // instead — it has sandboxed WASI + sees the real UI. (Rust apps keep the fast Node playtest.)
              if (canFix && !isNetAi && spec.runtime !== "js") {
                const pt = await probePlaytest(bundleDir, spec.capabilities, { tickEnabled: tickEnabledOf(worktree) }).catch(() => ({
                  bad: false,
                  failures: [],
                }));
                if (pt.bad && round < rounds - 1) {
                  lastErr = "playtest: " + (pt.failures[0]?.reason || "flow fail");
                  fix = playtestFixInstruction(pt.failures, spec.runtime);
                  onProgress({ phase: t("phase.flowTry", { reason: String(pt.failures[0]?.reason || "").slice(0, 50) }) });
                } else {
                  if (pt.bad) onProgress({ phase: t("phase.flowAdvisory") });
                  const wrong = await connectorsWrong(good, bundleDir, sums, round);
                  if (!wrong) {
                    const done = await designPass(good, bundleDir, sums, round);
                    if (done) return done;
                    continue;
                  }
                  fix = wrong;
                }
              } else if (
                !probe ||
                !livePreviewAllowed(spec, approvedCaps) ||
                (!probe.net && !probe.ai && !probe.connector && (!canFix || spec.runtime !== "js"))
              ) {
                // …or a build that asks for more than the installed version was approved for: not run live
                // before the signer is decided (livePreviewAllowed).
                // No functional probe (new app → verifyAndReport probes it after publish; or the mock builder).
                // A local-only JS app DOES fall through to the browser probe below: it gets no Node playtest
                // (see above), so without this nothing ever ran it.
                const wrong = await connectorsWrong(good, bundleDir, sums, round);
                if (!wrong) {
                  const done = await designPass(good, bundleDir, sums, round);
                  if (done) return done;
                  continue;
                }
                fix = wrong;
              } else {
                // Closed loop (net/ai): install a preview, RUN it, observe what the user actually sees.
                notDeleted(spec);
                if (!snap) snap = snapshotInstall(spec.id);
                probeInstall(spec, bundleDir, sums);
                let v = null;
                try {
                  v = await runLive(spec.id);
                } catch {
                  /* the probe could not run: treated as no verdict */
                }
                if (!v) return good; // probe infra hiccup → don't block the build on it
                const ff = functionalFailure(v, probe);
                if (!ff.bad) {
                  // Works mechanically. If using it turned up something that LOOKS wrong, give the agent ONE
                  // look at the transcript. The good bundle is stashed first: a review that makes things worse
                  // (or burns the round budget) falls back to it instead of failing a build that was fine.
                  if (canFix && !reviewed && (v.soft || []).length && round < rounds - 1) {
                    reviewed = true;
                    stash = bundleDir + ".prereview";
                    rmSync(stash, { recursive: true, force: true });
                    cpSync(bundleDir, stash, { recursive: true });
                    stashGood = good;
                    onProgress({ phase: t("phase.review", { finding: String(v.soft[0]).slice(0, 44) }) });
                    await runAgentPrompt(
                      worktree,
                      exploreReviewInstruction(v, spec.runtime) + keepLanguageNote(spec) + selfTestFor(spec),
                      onProgress,
                      undefined,
                      fixToolsFor(spec),
                      false,
                      targetDir,
                    ).catch(() => {});
                    continue;
                  }
                  return good; // works for the user
                }
                lastErr = "functional: " + ff.reason;
                // A connector may fail for what no edit can mend (the owner removed it, or allows less than before), and
                // must not keep a change of something else from being made: the bundle is kept, as above.
                if (ff.reason === connectorFailure(v)) keepGood(good, bundleDir);
                // The API CALL itself failed (non-2xx / net error → the response body is an error, not the data
                // schema): the real response isn't enough to fix it, so pull the API's current docs on the TRUSTED
                // side (outside the build sandbox) and feed them to the retry. Lazy — only on a genuine net failure.
                let apiDocs = "";
                if (probe.net && v.calledNet && !v.net2xx) {
                  const host = (spec.capabilities?.net?.hosts || [])[0] || "";
                  if (host) {
                    onProgress({ phase: t("phase.apiDocs", { host }) });
                    apiDocs = await fetchApiDocs(host, `${ff.reason} ${v.netError || ""} ${v.netBody.slice(0, 300)}`);
                  }
                }
                fix = functionalFixInstruction(v, probe, spec.runtime, apiDocs);
                onProgress({ phase: t("phase.testRun", { reason: ff.reason.slice(0, 50) }) });
              }
            }
          }
        }
      }
      // Failed. Re-prompt the agent with the exact error, unless out of rounds or the
      // builder is the deterministic mock. Escalate to the stronger model on the last try.
      roundFailed(round, detail);
      if (!canFix || round >= rounds - 1) break;
      const lastTry = round === rounds - 2;
      onProgress({ phase: t("phase.fix", { round: round + 2, total: rounds, model: lastTry ? ` · ${HARD_MODEL}` : "" }) });
      await reprompt(
        worktree,
        fix + keepLanguageNote(spec) + selfTestFor(spec),
        onProgress,
        lastTry ? HARD_MODEL : undefined,
        fixToolsFor(spec),
        false,
        targetDir,
      ).catch(() => {});
    }
    // The build was GOOD before the optional usage-review round and only went wrong after it → ship the
    // pre-review bundle (the review was advisory; it must never turn a working build into a failure).
    if (stashGood && stash && existsSync(stash)) {
      rmSync(stashGood.bundleDir, { recursive: true, force: true });
      renameSync(stash, stashGood.bundleDir);
      spec.capabilities = parseManifestCaps(readFileSync(join(stashGood.bundleDir, "manifest.toml"), "utf8"));
      onProgress({ phase: t("phase.reviewKept") });
      return stashGood;
    }
    // Out of rounds and still broken.
    return { ok: false, error: lastErr };
  } finally {
    // A probe preview never outlives the gate loop — whatever the outcome: failed, cancelled, thrown, or
    // PASSED. A build that passed is installed again by publishBundle once it is signed; a build that still
    // needs the owner's approval must not sit in the shell meanwhile, and a rejected one must leave the
    // previous version (or nothing, for a new app) in place. (AUDIT.md B5.)
    settlePreview(snap);
    releaseTarget(targetDir);
    rmSync(worktree, { recursive: true, force: true });
    if (stash) rmSync(stash, { recursive: true, force: true });
  }
};

// --- feedback loop (opt-in "polish" for canvas apps) ---

const roundBuild = async (spec, worktree, targetDir) => {
  if (!isPlainFile(join(worktree, "manifest.toml"))) return { ok: false, error: t("build.manifestNotPlain") };
  spec.capabilities = parseManifestCaps(readFileSync(join(worktree, "manifest.toml"), "utf8"));
  const kind = kindChange(spec, worktree); // as in buildVerify: a polish round may not change the kind of app either
  if (kind) return { ok: false, error: "build: " + kind };
  const built = await buildWorktree(worktree, targetDir);
  if (!built.ok) return { ok: false, error: "build: " + cargoErrorSummary(built.log) };
  const imp = await verifyImports(built.wasm, spec.capabilities);
  if (!imp.ok) return { ok: false, error: "imports: " + imp.violations.join(",") };
  const web = join(worktree, "web");
  const tr = await transpile(built.wasm, web);
  if (!tr.ok) return { ok: false, error: "transpile: " + tr.log };
  const bundleDir = assembleBundle(spec, built.wasm, worktree, web);
  // The same pre-install fuzz as every other app: a game that traps or emits malformed output is not shown
  // to the owner as a preview (the game path used to skip this — AUDIT.md B6).
  const fz = await fuzz(bundleDir);
  if (!fz.ok)
    return {
      ok: false,
      error: `fuzz: ${fuzzWhy(fz)} — a "trap" means the app panics on some input; "schema_error" means it emitted invalid output`,
    };
  const sums = sha256sums(bundleFiles(bundleDir));
  return { ok: true, bundleDir, sums, bundleHash: sha256hex(sums) };
};

/** Take a preview back off the shell and forget its snapshot. Never throws: it runs in `finally` blocks. */
const settlePreview = (snap) => {
  if (!snap) return;
  try {
    restoreInstall(snap);
  } catch (e) {
    log.warn("build/pipeline", "could not take the preview back off the shell", e);
  }
  try {
    dropSnapshot(snap);
  } catch (e) {
    log.warn("build/pipeline", "could not remove the preview's snapshot", e);
  }
};

// Async (spawn, not spawnSync) so the critic/screenshot steps DON'T block the
// event loop — SSE progress keeps flowing and connections don't stall.
const screenshotApp = async (appId, out) => {
  const r = await run("node", [join(REPO, "host-web", "e2e", "shot.mjs"), appId, out, "8782"], REPO, { PAI_PROBE_TOKEN: probeToken() });
  return r.ok;
};

/** Read-only vision critic: returns { good, issues[] }. */
const critique = async (imgBasename, request) => {
  const prompt =
    `Read the image file "${imgBasename}" in this directory — a screenshot of a game ` +
    `built for: "${request}". Judge it as a player. Respond with ONLY JSON: ` +
    `{"good": true|false, "issues": ["concrete fixable problems"]}. good=true only if ` +
    `it clearly looks like the request and is visually finished.`;
  const r = await askAboutFiles({
    tag: "critic",
    prompt,
    work: "vision",
    files: [imgBasename],
    tools: ["Read"],
    cwd: SHOTS_DIR,
    timeoutMs: 120000,
  });
  return jsonObjectIn(r.ok ? r.text : "") || { good: false, issues: [] };
};

/**
 * Build a canvas app, then iterate: run → screenshot → vision critic → fix, up
 * to `rounds` (early-stop when the critic is satisfied). Emits progress. Returns
 * the final built+verified bundle (unsigned), same shape as buildVerify. The preview it installs to take its
 * pictures never outlives it: what happens to the bundle next (installed, or shown to the owner for approval)
 * is decided by the caller, as for every other app.
 */
export const buildWithFeedback = async (ctx, spec, builder, { rounds = 2, note = "", onProgress = () => {} } = {}) => {
  log.info("build", `${spec.id} v${spec.version} canvas=${spec.canvas} rounds=${rounds} — making worktree`);
  const worktree = createWorktree(spec);
  const targetDir = await acquireTarget();
  log.info("build", `${spec.id} — got build slot, agent writing…`);
  mkdirSync(SHOTS_DIR, { recursive: true });
  let snap = null; // the live install as it was before this build's first preview
  const canFix = builder !== mockBuilder;
  const scopeBaseline = snapshotSource(worktree); // the source BEFORE the agent edits, for the first-pass gate
  const logBefore = devLogOf(worktree);
  try {
    onProgress({ round: 0, total: rounds, phase: "writing" });
    await builder(spec, worktree, REPO, onProgress, targetDir);
    throwIfCancelled();
    await maybeUndoRewrite(spec, worktree, targetDir, canFix, onProgress); // edit, not rewrite
    const stop = firstPassGate(spec, worktree, scopeBaseline, { canFix, logBefore, readLog: () => devLogOf(worktree), onProgress });
    if (stop) return stop;
    let final = null;
    for (let r = 0; r <= rounds; r++) {
      throwIfCancelled();
      let bi = await roundBuild(spec, worktree, targetDir);
      let tries = 0;
      // Why a round of the game path did not pass, in the log, as buildVerify writes it for every other build.
      const notBuilt = () => log.info("build", `${spec.id} v${spec.version}: picture round ${r} of ${rounds} did not build: ${bi.error}`);
      while (!bi.ok && tries < 2) {
        notBuilt();
        await runAgentPrompt(
          worktree,
          roundFixPrompt(bi.error) + keepLanguageNote(spec),
          onProgress,
          undefined,
          undefined,
          false,
          targetDir,
        ).catch(() => {});
        bi = await roundBuild(spec, worktree, targetDir);
        tries++;
      }
      if (!bi.ok) notBuilt();
      if (!bi.ok) return { ok: false, error: bi.error };
      // Agent-sign + install so the screenshotter can launch it (device won't see
      // it until the final publish emits a version event).
      notDeleted(spec);
      if (!snap) snap = snapshotInstall(spec.id);
      installToWeb(spec, bi.bundleDir, bi.sums, { agent: signAs("agent", bi.sums) });
      const shot = join(SHOTS_DIR, `${spec.id}-round-${r}.png`);
      await screenshotApp(spec.id, shot);
      final = bi;
      onProgress({ round: r, total: rounds, phase: "review", shot });
      if (r === rounds) break;
      onProgress({ round: r, total: rounds, phase: "critiquing" });
      const verdict = await critique(`${spec.id}-round-${r}.png`, spec.title);
      if (verdict.good) {
        onProgress({ round: r, total: rounds, phase: "approved-by-critic" });
        break;
      }
      const issues = (verdict.issues || []).map((i) => `- ${i}`).join("\n");
      log.info(
        "build",
        `${spec.id} v${spec.version}: picture round ${r} of ${rounds}, the critic asked for changes:\n${issues.replace(/^/gm, "    ")}`,
      );
      onProgress({ round: r, total: rounds, phase: "improving", issues: verdict.issues || [] });
      await runAgentPrompt(
        worktree,
        `Screenshot of your game: ${shot}\nRead that image to SEE it. Request: "${spec.title}".\n` +
          `Fix these issues concretely:\n${issues}\n` +
          (note ? `Player note: "${note}".\n` : "") +
          `Use the sprite op for characters. Keep it building; no_std; only canvas/storage/log.`,
        onProgress,
        undefined,
        undefined,
        false,
        targetDir,
      );
    }
    throwIfCancelled();
    return { ok: true, bundleDir: final.bundleDir, sums: final.sums, bundleHash: final.bundleHash };
  } finally {
    releaseTarget(targetDir);
    // Every exit — passed, failed, cancelled, thrown — takes the preview back off the shell (the previous
    // version returns; for a new app nothing stays) and removes the worktree. A build that passed is installed
    // again by publishBundle once it is signed. (A failed or thrown game build used to leave an agent-signed
    // preview installed with no version behind it — AUDIT.md B5/B6.)
    settlePreview(snap);
    rmSync(worktree, { recursive: true, force: true });
  }
};

/** What an installed app is run for in a build: the capabilities whose answers it lives on. */
const probeOf = (caps) => ({ net: !!caps.net, ai: !!caps.ai, connector: connectorGrants(caps).length > 0 });

/** No preview is put over an app that was deleted while it was being built. */
const notDeleted = (spec) => {
  throwIfCancelled(); // nor of a build the owner stopped
  if (spec.deleted?.()) throw new Error(t("app.notFound", { id: spec.id }));
};

/** Which install of the app there is now (lib/app-storage.ts); null when it is not installed. */
const installOf = (db, id) => db.latestVersion(id)?.install ?? null;

/**
 * Run a build of `spec`, over the installed version `prev` or as a new app. When the owner deletes the app meanwhile
 * the build has failed, however it ended, and what it wrote is removed: a build that finished later used to bring the
 * app back, with its permissions. The caller publishes with no wait in between.
 */
const buildFor = async (ctx, spec, prev, build) => {
  const install = prev?.install ?? null;
  const deleted = () => installOf(ctx.db, spec.id) !== install;
  Object.defineProperty(spec, "deleted", { value: deleted, enumerable: false, configurable: true });
  let bv;
  try {
    bv = await build();
  } catch (e) {
    if (isCancelled(e) || !deleted()) throw e;
  } finally {
    if (deleted() && !ctx.db.latestVersion(spec.id)) removeLeftovers(spec.id);
  }
  return deleted() ? { ok: false, error: t("app.notFound", { id: spec.id }) } : bv;
};

/**
 * Full pipeline for one request. When owner approval is needed, leaves the
 * built bundle pending and returns { status:'awaiting_approval' }.
 * A NEW canvas app (a game) gets the screenshot-and-critique rounds first; after them it is signed, installed
 * or sent for approval exactly like any other app.
 */
export const process_ = (ctx, request, builderIn, opts) => {
  // A new app's id is a STABLE slug of the master-provided short name (else of the text).
  const id = request.app_id || slugify(request.name || shortTitle(request.text));
  return whileBuilding(id, () => buildRequest(ctx, request, id, builderIn, opts));
};

const buildRequest = async (ctx, request, id, builderIn, { onProgress, starter } = {}) => {
  // An import: the folder is the "builder" (build/import.ts). Everything after it is the same build.
  // …and so is a starter app (apps/starter.ts): its folder in the repository is the "builder". It comes in the
  // options and not in the request, because a request can be made from a body that somebody sent, and a
  // starter app is published without the owner's signature.
  const builder = starter ? starterBuilder(starter.dir) : request.importInfo ? importBuilder(request.importInfo.dir) : builderIn;
  if (!request.app_id) {
    // No "-2/-3" uniquifying — if an app with this id already exists,
    // a create is a DUPLICATE: don't rebuild, tell the caller to open it. This is
    // what stops "ask again -> builds yet another Ghi chú with a new id".
    if (ctx.db.latestVersion(id)) {
      return { status: "exists", tool: "create_app", app_id: id, name: ctx.db.appName(id) || id };
    }
  }
  const prev = ctx.db.latestVersion(id);
  // A starter app is only ever installed as a new app: over one that is there, nothing is built.
  if (starter && prev) return { status: "exists", tool: "create_app", app_id: id, name: ctx.db.appName(id) || id };
  // A change that waited its turn, or a repair after a check, of an app that was deleted meanwhile: nothing to change.
  if (!prev && request.kind === "modify_app" && !existsSync(join(WEB_APPS, id)))
    return { status: "failed", app_id: id, error: t("app.notFound", { id }) };
  // A new app that already waits for the owner's approval is not built a second time: a new app always has the same
  // first version, so the second build would write over the bundle the waiting card names.
  if (!prev && [...(ctx.pending?.values?.() || [])].some((p) => p.spec?.id === id))
    return { status: "failed", app_id: id, error: t("build.awaitsApproval", { id }) };
  // A modify must NEVER change the app's language (converting Rust->JS silently strips connector/ai/
  // context etc. — the "dark theme wiped the inbox" bug). Tell specFromRequest the app's real runtime.
  if (prev) {
    prev.runtime = appRuntime(id, prev);
    // Version collision guard: new version = prev.version+1, but a revert makes prev.version an OLDER number,
    // so bump it to the highest version that actually exists first → the new build is always strictly higher
    // (never overwrites a dir or goes backwards, which is what let the bad 0.1.18 stay "latest" after a revert).
    prev.version = highestExistingVersion(id, prev.version);
  }
  // An edit carries no surface, so hand the builder what the installed app already is: a widget, and at what
  // tile size — otherwise an edited widget was rebuilt with the full-app prompt.
  const installed = prev ? readJsonOr(join(WEB_APPS, id, "manifest.json"), null) : null;
  const spec = ctx.specFromRequest(
    { ...request, app_id: id, prevWidget: !!installed?.widget, prevWidgetSize: installed?.widgetSize },
    prev,
  );
  if (request.importInfo) markImported(spec, request.importInfo);
  if (starter) markStarter(spec, starter);
  attachDataStore(ctx, spec);
  spec.ownerStyle = ctx.ownerStyle ? ctx.ownerStyle() : [];
  // Tool lists of the registered connectors this request names (or the app already uses), so the agent
  // calls real tool names with real argument shapes instead of guessing.
  attachConnectors(
    ctx,
    spec,
    request.text,
    (() => {
      try {
        return prev ? JSON.parse(prev.caps) : null;
      } catch {
        return null;
      }
    })(),
  );
  // On a modify, seed from the newest source on disk (DB row or any registry
  // version) so it edits real code even if the DB and registry have drifted. Only
  // for modify — a create must start from the neutral template.
  if (spec.isModify) {
    const seed = latestSource(id, prev);
    if (seed) spec.seedSrc = seed;
    spec.devMemory = recentMemory(id); // cross-session memory (leg 2): what past edits tried + why
    // Continue the conversation that built the version being modified, when it is recent enough (leg: resume).
    if (prev) {
      const rs = resumableSession(id, prev.version, spec.runtime);
      if (rs) spec.resume = rs;
    }
  }
  const prevCaps = prev ? JSON.parse(prev.caps) : null;

  // A request that names an outside service ("…on api.example.com"): look its API up now and hand the facts to
  // the build. The agent has no web access; left alone it wrote the calls from memory and tried them against
  // answers it made up. Only with a real agent, and only for hosts the request itself names.
  if (builder !== mockBuilder && !isImport(builder) && !request.internal && settings.raw("PAI_API_DOCS") !== "off") {
    const hosts = apiHostsIn(request.text);
    if (hosts.length) {
      onProgress?.({ phase: t("phase.apiDocs", { host: hosts.join(", ") }) });
      spec.apiDocs = await lookupApiDocs(request.text, hosts);
      throwIfCancelled();
    }
  }

  // A NEW game (canvas) gets automatic polish rounds: a picture of it, a critic, a fix — it benefits most and
  // the user expects a game to take longer. A change to a game is a targeted edit and is built like a change
  // to any other app. `request.polish === false` forces the plain path for a new game too. There is no
  // try-out step for the owner any more: a game used to stop at a preview with a "refine" box, which was a
  // second place to say what the chat already takes; what to change next is said to the assistant, and a
  // version that is not wanted is reverted.
  const doPolish = spec.canvas && !spec.isModify && request.polish !== false && !request.unattended;

  // Card apps (and anything non-polish): emit one progress beat so the device
  // isn't left silent while cargo builds.
  if (!doPolish) onProgress?.({ phase: "building" });
  // Functional probe only for a modify of an app that already has net/ai (where blind "fixes"
  // thrash — fetched-but-mis-parsed, or feature deleted). The expectation comes from the PREVIOUS
  // caps, so a build that silently drops net is caught as "didn't call net", not accepted.
  const probe = spec.isModify && prevCaps ? probeOf(prevCaps) : null;
  // A NEW app gets one design round inside the build, on its preview, before anyone is asked to approve it.
  // A change to an app does not: it does what was asked and leaves the rest of the app alone.
  const design = shouldVisionReview(spec, builder !== mockBuilder && !isImport(builder)) && ctx.designReview ? ctx.designReview : null;
  // The pictures the app asks for (its pictures.json), kept for the app
  // (build/pictures.ts). The build calls this once it has something that runs, in every round; a picture is
  // made at most ONCE per build, whatever the agent does to its words in a repair round.
  const madeNow = new Set();
  const outcome = { made: [], kept: [], failed: [] };
  const makePictures = ctx.makePictures
    ? async (bundleDir) => {
        const r = await ctx.makePictures(spec.id, bundleDir, (p) => onProgress && onProgress({ phase: t("phase.picture", p) }), madeNow);
        if (!r) return null;
        for (const name of r.made) {
          madeNow.add(name);
          if (!outcome.made.includes(name)) outcome.made.push(name);
        }
        outcome.kept = r.kept.filter((name) => !madeNow.has(name));
        outcome.failed = r.failed.filter((f) => !madeNow.has(f.name)); // the latest round's word on what is missing
        for (const f of r.flawed || []) if (!(outcome.flawed ||= []).some((x) => x.name === f.name)) outcome.flawed.push(f);
        return outcome;
      }
    : null;
  const envRounds = Number(settings.raw("PAI_POLISH_ROUNDS"));
  const bv = await buildFor(ctx, spec, prev, () =>
    doPolish
      ? buildWithFeedback(ctx, spec, builder, {
          rounds: Number.isFinite(envRounds) ? envRounds : 2,
          note: request.note || "",
          onProgress,
        })
      : buildVerify(spec, builder, {
          onProgress,
          probe,
          design,
          pictures: makePictures,
          reprompt: ctx.reprompt,
          approvedCaps: prevCaps,
        }),
  );
  if (bv.noChange) return { status: "no_change", spec, reason: bv.reason || "" };
  if (!bv.ok) return { status: "failed", error: bv.error, spec };
  const pictures = bv.pictures || null;

  const scope = { foreignTypes: foreignTypesOf(spec) };
  const signer = requiredSigner(prevCaps, capsOf(spec), scope);

  // A starter app (apps/starter.ts) is the one new app that is installed without the owner's signature: it came
  // with the code, its folder is the one the code names, and it holds nothing that leaves the machine. Only as a
  // new app: one that is installed is never replaced this way.
  if (starter) {
    const off = offMachineCaps(capsOf(spec));
    if (off.length) return { status: "failed", spec, error: `a starter app may not hold ${off.join(", ")}` };
    commitPoint(spec.version);
    const pub = publishBundle(ctx.db, spec, bv.bundleDir, { agent: signAs("agent", bv.sums), owner: signAs("owner", bv.sums) });
    return {
      status: "published",
      signer: "owner",
      starter: true,
      spec,
      bundleDir: bv.bundleDir,
      bundleHash: bv.bundleHash,
      caps: capsOf(spec),
      sums: pub.sums,
    };
  }

  if (signer === "agent") {
    commitPoint(spec.version); // last cancellable instant: past here the new version is installed
    const pub = publishBundle(ctx.db, spec, bv.bundleDir, { agent: signAs("agent", bv.sums) });
    return {
      status: "published",
      signer: "agent",
      spec,
      bundleDir: bv.bundleDir,
      bundleHash: bv.bundleHash,
      caps: capsOf(spec),
      sums: pub.sums,
      pictures,
    };
  }

  throwIfCancelled(); // cancelled → no approval card for a build the owner stopped
  // A pass with nobody there has no card to show and no request for an approval to answer. What it built
  // needs the owner, so it is not installed and nothing is left waiting: until 2026-12-18 it was stored as
  // pending under no request id, and a canvas app's preview stayed installed, signed by the agent alone
  // (AUDIT.md S33).
  if (request.unattended) return { status: "needs_owner", spec, capsAdded: capsAdded(prevCaps, capsOf(spec), scope) };
  ctx.pending.set(request.id, { spec, bundleDir: bv.bundleDir, bundleHash: bv.bundleHash, prevCaps, install: prev?.install ?? null });
  return {
    status: "awaiting_approval",
    signer: "owner",
    spec,
    bundleDir: bv.bundleDir,
    bundleHash: bv.bundleHash,
    caps: capsOf(spec),
    capsAdded: capsAdded(prevCaps, capsOf(spec), scope),
    pictures,
  };
};

/**
 * Self-heal (M4): rebuild an app with the bug removed after a device report. Capped twice, then the owner is
 * told instead: 2 repairs per (app, error) in 24h, and PAI_HEAL_PER_DAY repairs per app in 24h whatever the
 * error. The second cap is the one an app cannot get around: the error text is the app's own, so an app that
 * words its error differently each time was a new (app, error) every time, and each repair is a paid build
 * published with nobody watching (AUDIT.md S31).
 */
export const heal = (ctx, report, builder) => whileBuilding(report.app_id, () => repair(ctx, report, builder));

const repair = async (ctx, report, builder) => {
  const id = report.app_id;
  const prev = ctx.db.latestVersion(id);
  if (!prev) return { status: "unknown_app" };
  const errHash = sha256hex(String(report.error || "")).slice(0, 16);
  if (ctx.db.fixCount(id, errHash) >= 2 || ctx.db.fixesOfApp(id) >= settings.num("PAI_HEAL_PER_DAY")) {
    return { status: "escalated", app: id, error: report.error };
  }
  // Prepared like any modify (process_): the app's real language, and a version above every one that exists
  // on disk — after a revert, prev.version + 1 would overwrite a published version.
  prev.runtime = appRuntime(id, prev);
  prev.version = highestExistingVersion(id, prev.version);
  const installed = readJsonOr(join(WEB_APPS, id, "manifest.json"), null);
  const spec = ctx.specFromReport(report, prev, {
    prevWidget: !!installed?.widget,
    prevWidgetSize: installed?.widgetSize,
    lang: ctx.lang ? ctx.lang() : undefined,
  });
  attachDataStore(ctx, spec);
  spec.ownerStyle = ctx.ownerStyle ? ctx.ownerStyle() : [];
  const seed = latestSource(id, prev);
  if (seed) spec.seedSrc = seed;
  spec.devMemory = recentMemory(id); // cross-session memory (leg 2)
  const prevCaps = JSON.parse(prev.caps);
  attachConnectors(ctx, spec, "", prevCaps); // a repair of an app that calls a connector is shown its tools too
  const probe = probeOf(prevCaps);
  const bv = await buildFor(ctx, spec, prev, () => buildVerify(spec, builder, { probe, approvedCaps: prevCaps }));
  if (!bv.ok) {
    ctx.db.recordFix(id, errHash);
    return { status: "failed", error: bv.error };
  }
  // A repair is published with nobody watching, signed by the agent alone. So it may only keep what the app
  // already had: a "fix" that gains a capability the owner must approve is not installed.
  const scope = { foreignTypes: foreignTypesOf(spec) };
  if (requiredSigner(prevCaps, capsOf(spec), scope) !== "agent") {
    ctx.db.recordFix(id, errHash);
    return {
      status: "failed",
      error: `the repair asked for new permissions (${capsAdded(prevCaps, capsOf(spec), scope).join(", ") || "sensitive"}) and was not installed`,
    };
  }
  commitPoint(spec.version); // last cancellable instant
  publishBundle(ctx.db, spec, bv.bundleDir, { agent: signAs("agent", bv.sums) });
  ctx.db.recordFix(id, errHash);
  return { status: "healed", signer: "agent", spec, version: spec.version, bundleDir: bv.bundleDir };
};

/** Build + publish a spec with a chosen signer — used by tests to inject a
 * deliberately buggy version (bypasses the normal approval path). */
export const buildSignPublish = async (ctx, spec, builder, signer = "agent") => {
  const bv = await buildVerify(attachDataStore(ctx, spec), builder);
  if (!bv.ok) return { ok: false, error: bv.error };
  const sigs =
    signer === "owner" ? { agent: signAs("agent", bv.sums), owner: signAs("owner", bv.sums) } : { agent: signAs("agent", bv.sums) };
  publishBundle(ctx.db, spec, bv.bundleDir, sigs);
  return { ok: true, spec, bundleDir: bv.bundleDir };
};

/** The data types that apps OTHER than this one declared (docs/data-contracts.md); none when there is no store. */
export const foreignTypesOf = (spec) =>
  spec?.dataStore
    ? spec.dataStore
        .declared()
        .filter((d) => d.owner && d.owner !== spec.id)
        .map((d) => d.name)
    : [];

/**
 * The capabilities an approval card must name: those the new version gains, and those it holds wider than
 * before (the card then shows the whole new scope of each: every host, every prefix, the interval).
 */
export const capsAdded = (prev, next, scope = {}) => {
  const added = [];
  if (next.notify && !prev?.notify) added.push("notify");
  if (next.canvas && !prev?.canvas) added.push("canvas");
  if (next.storage === "own" && prev?.storage !== "own") added.push("storage");
  if (next.files && !prev?.files) added.push("files");
  // New, or widened from reading to sending (the card's line says which).
  if (next.net && (!prev?.net || (next.net.write && !prev.net.write) || (next.net.background_write && !prev.net.background_write)))
    added.push("net");
  if (next.ai && !prev?.ai) added.push("ai");
  // These force an owner approval (gainedSensitive), so the card must name them — a new connector counts
  // even when the app already held another one.
  if (next.bucket && !prev?.bucket) added.push("bucket");
  if (next.schedule && !prev?.schedule) added.push("schedule");
  // New, or widened from ~1 km to the exact position (the card's line says which).
  if (next.location && (!prev?.location || (next.location.precise && !prev.location.precise))) added.push("location");
  const had = new Set(connectorGrants(prev).map((g) => g.name));
  if (connectorGrants(next).some((g) => !had.has(g.name))) added.push("connector");
  for (const name of widenedScopes(prev, next, scope)) if (!added.includes(name)) added.push(name);
  return added;
};

/** Owner approval: verify the device signature, owner-sign, publish. */
export const finalizeApproval = (ctx, requestId, approval, devicePubPem) => {
  const pending = ctx.pending.get(requestId);
  if (!pending) return { ok: false, error: "no pending request" };
  const message = `${requestId}:${pending.bundleHash}:${approval.decision}`;
  // `worktree` and `snap` are only on an entry stored by a version that still had the game try-out step (a
  // preview installed while the request waited): such an entry is finished the way it was then.
  const cleanup = () => {
    if (pending.worktree) rmSync(pending.worktree, { recursive: true, force: true });
    ctx.pending.delete(requestId);
  };
  if (!signedBy(devicePubPem, message, approval.signature)) {
    return badSignature();
  }
  if (approval.decision !== "approve") {
    settlePreview(pending.snap);
    cleanup();
    return { ok: false, error: "rejected by owner" };
  }
  // Built for an install that is not the one there is now (a delete drops the card; this is what holds should one be
  // left, as after a crash): it would put its permissions on another app. An entry stored before installs had codes
  // has none written down.
  const install = pending.install === undefined ? (pending.prevCaps ? "" : null) : pending.install;
  if (installOf(ctx.db, pending.spec.id) !== install) {
    settlePreview(pending.snap);
    cleanup();
    return { ok: false, error: t("approve.stale", { id: pending.spec.id }) };
  }
  // The signature names a hash: what is signed and installed is the bundle of that hash, or nothing. The folder may
  // hold something else by now (another build of the same version wrote there), or be gone.
  let sums = null;
  try {
    sums = sha256sums(bundleFiles(pending.bundleDir));
  } catch {
    /* the folder is gone, or holds a link: not the bundle that was built */
  }
  if (sums === null || sha256hex(sums) !== pending.bundleHash) {
    settlePreview(pending.snap);
    cleanup();
    return { ok: false, error: t("approve.changed", { id: pending.spec.id }) };
  }
  dropSnapshot(pending.snap);
  const signatures = { agent: signAs("agent", sums), owner: signAs("owner", sums) };
  const pub = publishBundle(ctx.db, pending.spec, pending.bundleDir, signatures);
  cleanup();
  return { ok: true, status: "published", signer: "owner", spec: pending.spec, sums: pub.sums };
};
