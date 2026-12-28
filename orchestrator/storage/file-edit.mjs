// Edit / process an uploaded file with the AI (Mode A — single file, in place).
// Same host-side pattern as docread.mjs (fetch blob → throwaway temp dir → claude -p),
// but with Read+Write+Edit so the agent can CHANGE the file, and we write the result
// back to R2 as a NEW version (the old blob is kept; revertFile swaps back).
//
// Mode A deliberately gives NO Bash: the agent can only read/write the one file via the
// Edit tool, so it can't run arbitrary commands. On top of that the run is confined in a
// bwrap OS sandbox (see sandbox.mjs): writes are limited to the throwaway temp dir and the
// secrets vault is masked, so even a stray Write can't escape or read keys. Network stays on
// (claude needs the model; no-Bash means no arbitrary net calls).
// Script/process mode (Bash/python) is Mode B and needs the same sandbox — see docs/design/file-edit.md.
import { readPlainFile, isPlainFile, isPlainDir } from "../lib/no-links.ts";
import { settings } from "../config/settings.ts";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sandboxReady, sandboxRun } from "../build/sandbox.mjs";
import { runClaudeOnce } from "../llm/claude-once.ts";
import { opensFiles } from "../llm/models.ts";
import { editByAnswer, scriptByAnswer } from "./answer-edit.ts";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { editFilePrompt, scriptPrompt } from "../prompts/files/prompts.ts";

const t = makeT(MESSAGES);

const EXT = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
};
const extFor = (mime, name) =>
  EXT[mime] ||
  (name && name.includes(".")
    ? name
        .split(".")
        .pop()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
    : "") ||
  "bin";

// The editing agent: Read, Write and Edit are its ONLY tools, and it runs in the jail, so a Write cannot
// leave the throwaway directory or reach the keys (the network stays on for the model).
const runClaude = (cwd, prompt, model) =>
  runClaudeOnce({
    tag: "file-edit",
    prompt,
    work: "edit",
    ...(model ? { model } : {}),
    tools: ["Read", "Write", "Edit"],
    cwd,
    timeoutMs: settings.num("PAI_FILE_EDIT_MS"),
  });

/** The slow/real part: given the file bytes, let claude edit the single file in place,
 * return the new bytes. No R2, no entities — pure, so the orchestration around it is testable
 * with a mock editor. */
export const editWithClaude = async ({ bytes, name, mime, instruction, model }) => {
  const dir = mkdtempSync(join(tmpdir(), "pai-edit-"));
  const safe = `doc.${extFor(mime, name)}`;
  const path = join(dir, safe);
  try {
    writeFileSync(path, bytes);
    const prompt = editFilePrompt(safe, instruction);
    if (!opensFiles("edit"))
      return await editByAnswer({ bytes: Buffer.from(bytes), safe, prompt, timeoutMs: settings.num("PAI_FILE_EDIT_MS") });
    const r = await runClaude(dir, prompt, model);
    if (!r.ok) return { ok: false, error: r.error };
    const outBytes = readPlainFile(path); // the agent may have replaced the file with a link: that is refused
    return { ok: true, bytes: outBytes, changed: !outBytes.equals(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Versioned R2 key for an edited file. Original upload is `uploads/<id>`; edits go to
 * `uploads/<id>/v<N>` so the original (and every prior edit) is never overwritten. */
export const nextVersionKey = (fileId, version) => `uploads/${fileId}/v${version}`;

/**
 * Orchestrate one edit: fetch → edit → write new version → patch the `file` entity (keeping
 * `prev_r2key` for revert). Deps are injected so a test can pass a mock editor + in-memory R2.
 * @returns {Promise<{ok:boolean, id?, name?, version?, changed?, error?}>}
 */
export const applyFileEdit = async ({
  entities,
  grants,
  cfg,
  getBytes,
  put,
  edit = editWithClaude,
  describe,
  logActivity = (..._args) => {},
  broadcast = (..._args) => {},
  fileId,
  instruction,
}) => {
  const ent = entities.get({ id: fileId, grants }).entity;
  if (!ent || ent.type !== "file") return { ok: false, error: t("file.notFound") };
  const name = ent.data.name || "file";
  logActivity("file", t("file.editing", { name }));
  const got = await getBytes(cfg, ent.data.r2key);
  if (!got.ok) return { ok: false, error: t("file.downloadFailed", { status: got.status || "?" }) };
  const r = await edit({ bytes: got.bytes, name, mime: ent.data.mime, instruction });
  if (!r.ok) {
    logActivity("file", t("file.editFailed", { name, error: String(r.error).slice(0, 80) }));
    return { ok: false, error: r.error };
  }
  const version = (ent.data.version || 1) + 1;
  const newKey = nextVersionKey(fileId, version);
  const pr = await put(cfg, newKey, r.bytes);
  if (!pr.ok) return { ok: false, error: t("file.saveFailed", { status: pr.status || "?" }) };
  entities.commit({
    actor: "master",
    grants,
    ops: [{ kind: "patch", id: fileId, patch: { r2key: newKey, prev_r2key: ent.data.r2key, size: r.bytes.length, version } }],
  });
  // Re-index the new content so it stays findable by meaning (best-effort, background).
  if (describe)
    Promise.resolve(describe({ r2key: newKey, name, mime: ent.data.mime }))
      .then((d) => {
        if (d && (d.summary || d.tags))
          entities.commit({ actor: "master", grants, ops: [{ kind: "patch", id: fileId, patch: { summary: d.summary, tags: d.tags } }] });
      })
      .catch(() => {});
  logActivity("file", t("file.edited", { name, version }));
  broadcast({ type: "file-changed", id: fileId, name, version });
  return { ok: true, id: fileId, name, version, changed: r.changed };
};

/** Undo the last edit: point the entity back at the previous blob. Low-risk + reversible. */
export const revertFile = ({ entities, grants, broadcast = (..._args) => {}, logActivity = (..._args) => {}, fileId }) => {
  const ent = entities.get({ id: fileId, grants }).entity;
  if (!ent || ent.type !== "file") return { ok: false, error: t("file.notFound") };
  const prev = ent.data.prev_r2key;
  if (!prev) return { ok: false, error: t("file.noPrevious") };
  entities.commit({
    actor: "master",
    grants,
    ops: [{ kind: "patch", id: fileId, patch: { r2key: prev, prev_r2key: null, version: Math.max(1, (ent.data.version || 2) - 1) } }],
  });
  logActivity("file", t("file.reverted", { name: ent.data.name || fileId }));
  broadcast({ type: "file-changed", id: fileId, name: ent.data.name, reverted: true });
  return { ok: true, id: fileId, name: ent.data.name };
};

// ── Mode B — process file(s) with a script (author → exec, split so Bash and network
//    are NEVER held together). Step 1: an agent WRITES run.sh (no Bash, net only to reach
//    the model, writes confined to the temp dir). Step 2: the host RUNS run.sh in a bwrap
//    sandbox with the NETWORK CUT. See docs/security-claims.md section 2.
const SCRIPT_MS = settings.num("PAI_FILE_PROCESS_MS");

const MIME_BY_EXT = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  zip: "application/zip",
};
const mimeForName = (name) => MIME_BY_EXT[(name.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
// A safe on-disk filename: basename only, keep a readable name, no path traversal.
const safeName = (name, mime) => {
  const base = String(name || "file")
    .split(/[\\/]/)
    .pop()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 100);
  return base || `doc.${extFor(mime, name)}`;
};

/** Author step: claude writes run.sh (+helpers) in `dir`. Reuses runClaude (no Bash,
 * bwrap-confined, net on only for the model) — it can only WRITE files, never execute. */
export const authorScriptWithClaude = async ({ dir, inputNames, instruction, model }) => {
  const prompt = scriptPrompt(inputNames, instruction);
  if (!opensFiles("edit")) {
    const inputs = inputNames.map((name) => ({ name, bytes: readFileSync(join(dir, name)) }));
    return scriptByAnswer({ dir, inputs, prompt, timeoutMs: settings.num("PAI_FILE_EDIT_MS") });
  }
  return runClaude(dir, prompt, model);
};

/** Exec step: run run.sh confined, network CUT. Default impl; injectable for tests. */
export const runScriptSandboxed = ({ dir }) => sandboxRun("sh", ["run.sh"], { dir, net: false, timeoutMs: SCRIPT_MS });

/**
 * Orchestrate Mode B: fetch inputs → author run.sh → exec sandboxed (no net) → upload each
 * output file as a NEW `file` entity. Deps injected so a test can mock author/exec + R2.
 * @returns {Promise<{ok:boolean, created?:Array, log?:string, error?:string}>}
 */
export const processWithScript = async ({
  entities,
  grants,
  cfg,
  getBytes,
  put,
  ulid,
  author = authorScriptWithClaude,
  exec = runScriptSandboxed,
  describe,
  logActivity = (..._args) => {},
  broadcast = (..._args) => {},
  fileIds,
  instruction,
}) => {
  // Running an agent-written script untrusted REQUIRES the sandbox — never fall back to
  // an unconfined run with network.
  if (!sandboxReady()) return { ok: false, error: t("file.sandboxMissingB") };
  if (!Array.isArray(fileIds) || !fileIds.length) return { ok: false, error: t("file.noneSelected") };
  const ents = fileIds.map((id) => entities.get({ id, grants }).entity);
  if (ents.some((e) => !e || e.type !== "file")) return { ok: false, error: t("file.notFound") };
  const dir = mkdtempSync(join(tmpdir(), "pai-proc-"));
  const outDir = join(dir, "out");
  try {
    mkdirSync(outDir);
    const inputNames = [];
    for (const ent of ents) {
      const got = await getBytes(cfg, ent.data.r2key);
      if (!got.ok) return { ok: false, error: t("file.downloadFailedNamed", { name: ent.data.name, status: got.status || "?" }) };
      const safe = safeName(ent.data.name, ent.data.mime);
      writeFileSync(join(dir, safe), got.bytes);
      inputNames.push(safe);
    }
    logActivity("file", t("file.processing", { count: inputNames.length, instruction: String(instruction).slice(0, 60) }));
    const a = await author({ dir, inputNames, instruction });
    if (!a.ok) return { ok: false, error: t("file.agentFailed", { error: String(a.error).slice(0, 120) }) };
    if (!existsSync(join(dir, "run.sh"))) return { ok: false, error: t("file.noRunSh") };
    const x = await exec({ dir });
    if (x.timedOut) return { ok: false, error: t("file.scriptTimeout") };
    // Only plain files in a real out/ folder are taken: a link there would be read with our access, not the cage's.
    const outs = isPlainDir(outDir) ? readdirSync(outDir).filter((n) => isPlainFile(join(outDir, n))) : [];
    if (!outs.length) return { ok: false, error: t("file.noOutput", { detail: String(x.err || "").slice(-200) }) };
    const created = [];
    for (const fname of outs) {
      const bytes = readPlainFile(join(outDir, fname));
      const id = "ent_" + ulid();
      const r2key = `uploads/${id}`;
      const pr = await put(cfg, r2key, bytes);
      if (!pr.ok) return { ok: false, error: t("file.saveFailedNamed", { name: fname, status: pr.status || "?" }) };
      const mime = mimeForName(fname);
      entities.commit({
        actor: "master",
        grants,
        ops: [{ kind: "create", type: "file", id, data: { name: fname, mime, size: bytes.length, r2key, derived_from: fileIds } }],
      });
      created.push({ id, name: fname, size: bytes.length });
      if (describe)
        Promise.resolve(describe({ r2key, name: fname, mime }))
          .then((d) => {
            if (d && (d.summary || d.tags))
              entities.commit({ actor: "master", grants, ops: [{ kind: "patch", id, patch: { summary: d.summary, tags: d.tags } }] });
          })
          .catch(() => {});
    }
    logActivity("file", t("file.created", { count: created.length }));
    broadcast({ type: "data-change", kinds: ["file"] });
    return { ok: true, created, log: String(x.out || "").slice(-500) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
