// Process an uploaded file with the AI. The heavy lifting (reading a PDF/doc) does
// NOT belong in a sandboxed no_std app — it happens here, host-side: fetch the blob
// from R2, drop it in a throwaway temp dir, and run `claude -p` with ONLY the Read
// tool pointed at it (same pattern as the vision critic in pipeline.mjs). Claude
// reads PDFs / text / markdown / csv natively. Another provider is sent the content (ask-files.ts).
import { jsonObjectIn } from "../lib/json-file.ts";
import { osLang } from "../i18n/i18n.mjs";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadR2, getBytes } from "../storage/r2.mjs";
import { askAboutFiles } from "./ask-files.ts";
import { makeT, langName } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { describeFilePrompt, readFilePrompt } from "../prompts/files/prompts.ts";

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

// A light task (read / summarise a file or an image) on the cheap tier. The file comes from outside and may
// carry instructions, so Read is the ONLY tool the model is given and the call runs in the jail.
const askAbout = (cwd, file, prompt, textMax) =>
  askAboutFiles({ tag: "docread", prompt, work: "light", tools: ["Read"], cwd, timeoutMs: 120000, files: [file], textMax });

/** Index a freshly-uploaded file: look at it (image = vision, doc = read) and return
 * a short summary + tags, so it's searchable by CONTENT even when the filename is
 * meaningless (random.pdf). Runs at ingest; result is stored on the `file` entity. */
export const describeFile = async ({ r2key, name, mime }) => {
  const cfg = loadR2();
  if (!cfg) return { summary: "", tags: [] };
  const res = await getBytes(cfg, r2key);
  if (!res.ok) return { summary: "", tags: [] };
  const dir = mkdtempSync(join(tmpdir(), "pai-idx-"));
  const safe = `doc.${extFor(mime, name)}`;
  try {
    writeFileSync(join(dir, safe), res.bytes);
    const prompt = describeFilePrompt(safe);
    const r = await askAbout(dir, safe, prompt, 20_000); // one phrase and some tags: the beginning tells enough
    if (!r.ok) return { summary: "", tags: [] };
    try {
      const v = jsonObjectIn(r.text) || {};
      return { summary: String(v.summary || "").slice(0, 200), tags: Array.isArray(v.tags) ? v.tags.slice(0, 6).map(String) : [] };
    } catch {
      return { summary: "", tags: [] };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Fetch a stored file from R2 and have the AI act on it per `instruction`. */
export const readFileWith = async ({ r2key, name, mime, instruction, lang = osLang() }) => {
  const cfg = loadR2();
  if (!cfg) return { ok: false, error: t("file.storeNotConfigured") };
  const res = await getBytes(cfg, r2key);
  if (!res.ok) return { ok: false, error: t("file.downloadFailed", { status: res.status }) };
  const dir = mkdtempSync(join(tmpdir(), "pai-doc-"));
  const safe = `doc.${extFor(mime, name)}`;
  try {
    writeFileSync(join(dir, safe), res.bytes);
    const prompt = readFilePrompt(safe, instruction, lang);
    return await askAbout(dir, safe, prompt);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
