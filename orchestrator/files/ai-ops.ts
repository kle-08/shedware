// The master's operations on a stored file: read it with a model, edit it in place, revert an edit, process it with a generated script, import JSON as entities, export to PDF. All run in the background and report in chat.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { CoreDeps } from "../types/os.ts";
import { describeFile, readFileWith } from "../llm/docread.mjs";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { exportEntityPdf, exportHtmlAsFile } from "../storage/export.mjs";
import { applyFileEdit, processWithScript, revertFile } from "../storage/file-edit.mjs";
import { importFileToEntity } from "../storage/import-file.mjs";
import { loadR2, getBytes as r2getBytes, put as r2put } from "../storage/r2.mjs";
import { langOf } from "../i18n/i18n.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "entities" | "broadcast" | "logActivity" | "sayDone" | "tx">;

export const createFileOps = ({ entities, broadcast, logActivity, sayDone, tx }: Deps) => {
  // Process a stored file with the AI (background — fetching + reading can take a
  // while; the answer arrives over SSE). The app never touches the blob.
  const startFileRead = (fileId: any, instruction: any) => {
    const ent = entities.get({ id: fileId, grants: ALL_GRANTS }).entity;
    if (!ent || ent.type !== "file") return { tool: "read_file", status: "failed", error: tx("err.file.notFound") };
    const name = ent.data.name || "file";
    logActivity("file", tx("file.read.start", { name }));
    readFileWith({ r2key: ent.data.r2key, name, mime: ent.data.mime, instruction, lang: langOf(entities) })
      .then((r: any) => {
        logActivity(
          "file",
          r.ok ? tx("file.read.done", { name }) : tx("file.read.failed.log", { name, error: String(r.error).slice(0, 80) }),
        );
        // Persist the answer as a normal `os` reply (sayDone) so it survives reload AND reads like a proper
        // master message — NOT a transient raw "📄 name: <dump>" sysLine (which vanished on reload).
        if (r.ok) sayDone(r.text && r.text.trim() ? r.text : tx("file.read.empty", { name }));
        else sayDone(tx("file.read.failed", { name, error: String(r.error || "").slice(0, 160) }));
      })
      .catch((e) => sayDone(tx("file.read.failed", { name, error: String(e).slice(0, 160) })));
    return { tool: "read_file", status: "reading", name };
  };

  // Edit a stored file in place (Mode A): download → claude edits the single file → new R2
  // version → patch the `file` entity (prev_r2key kept for revert). Background + SSE, like read.
  const startFileEdit = (fileId: any, instruction: any) => {
    const ent = entities.get({ id: fileId, grants: ALL_GRANTS }).entity;
    if (!ent || ent.type !== "file") return { tool: "edit_file", status: "failed", error: tx("err.file.notFound") };
    const name = ent.data.name || "file";
    const cfg = loadR2();
    if (!cfg) return { tool: "edit_file", status: "failed", error: tx("err.r2") };
    applyFileEdit({
      entities,
      grants: ALL_GRANTS,
      cfg,
      getBytes: r2getBytes,
      put: r2put,
      describe: describeFile,
      logActivity,
      broadcast,
      fileId,
      instruction,
    })
      .then((r) =>
        broadcast({
          type: "file-answer",
          result: { ok: r.ok, name, text: r.ok ? tx("file.edit.done", { name, version: r.version }) : undefined, error: r.error },
        }),
      )
      .catch((e) => broadcast({ type: "file-answer", result: { ok: false, name, error: String(e) } }));
    return { tool: "edit_file", status: "editing", name };
  };
  const startRevert = (fileId: any) => {
    const r = revertFile({ entities, grants: ALL_GRANTS, broadcast, logActivity, fileId });
    if (r.ok) broadcast({ type: "file-answer", result: { ok: true, name: r.name, text: tx("file.revert.done", { name: r.name }) } });
    return { tool: "revert_file", status: r.ok ? "reverted" : "failed", name: r.name, error: r.error };
  };
  // Mode B: process file(s) by having an agent WRITE a script, then running it in the bwrap
  // sandbox with the network CUT (see docs/security-claims.md section 2). Produces NEW file entities. Background
  // (model + script run take a while); result over SSE.
  const startFileProcess = (fileIds: any, instruction: any) => {
    const ids = Array.isArray(fileIds) ? fileIds.filter((x) => typeof x === "string") : [];
    const ents = ids.map((id) => entities.get({ id, grants: ALL_GRANTS }).entity);
    if (!ids.length || ents.some((e) => !e || e.type !== "file"))
      return { tool: "process_files", status: "failed", error: tx("err.file.notFound") };
    const cfg = loadR2();
    if (!cfg) return { tool: "process_files", status: "failed", error: tx("err.r2") };
    const names = ents.map((e) => e!.data.name || "file").join(", "); // every one was checked to be a file just above
    (processWithScript as any)({
      entities,
      grants: ALL_GRANTS,
      cfg,
      getBytes: r2getBytes,
      put: r2put,
      ulid: entities.ulid,
      describe: describeFile,
      logActivity,
      broadcast,
      fileIds: ids,
      instruction,
    })
      .then((r: any) =>
        broadcast({
          type: "file-answer",
          result: {
            ok: r.ok,
            name: names,
            text: r.ok ? tx("file.process.done", { n: r.created.length, names: r.created.map((f: any) => f.name).join(", ") }) : undefined,
            error: r.error,
          },
        }),
      )
      .catch((e: unknown) => broadcast({ type: "file-answer", result: { ok: false, name: names, error: String(e) } }));
    return { tool: "process_files", status: "processing", name: names };
  };

  // Import an uploaded JSON file into shared entity data (so apps/widgets/master can read+edit it).
  const startImport = async (fileId: any, type: any) => {
    const ent = entities.get({ id: fileId, grants: ALL_GRANTS }).entity;
    if (!ent || ent.type !== "file") return { tool: "import_file", status: "failed", error: tx("err.file.notFound") };
    const cfg = loadR2();
    if (!cfg) return { tool: "import_file", status: "failed", error: tx("err.r2") };
    const r = await importFileToEntity({ entities, grants: ALL_GRANTS, cfg, getBytes: r2getBytes, fileId, type });
    if (r.ok) {
      logActivity("file", `Import ${ent.data.name || fileId} → ${r.count} entity "${r.type}"`);
      broadcast({ type: "data-change", ops: [{ type: r.type }] });
    } else logActivity("file", tx("file.import.failed.log", { name: ent.data.name || fileId, error: String(r.error).slice(0, 80) }));
    return r.ok
      ? { tool: "import_file", status: "imported", type: r.type, count: r.count }
      : { tool: "import_file", status: "failed", error: r.error };
  };

  // Export: render app-produced HTML → PDF → save as a user file entity (shows in 📁, downloadable).
  // The app/shell hands HTML in; the heavy render (headless chrome) runs host-side in the bwrap sandbox.
  const startExport = async ({ html, name, one_page }: any) => {
    if (typeof html !== "string" || !html.trim()) return { ok: false, error: tx("err.html.missing") };
    const cfg = loadR2();
    if (!cfg) return { ok: false, error: tx("err.r2") };
    const r = await exportHtmlAsFile({
      entities,
      grants: ALL_GRANTS,
      cfg,
      put: r2put,
      ulid: entities.ulid,
      html,
      name: name || "export.pdf",
      onePage: !!one_page,
    });
    if (r.ok) {
      logActivity("file", tx("export.pdf.done.log", { name: r.name, pages: r.pages }));
      broadcast({ type: "data-change", kinds: ["file"] });
    } else logActivity("file", tx("export.pdf.failed.log", { error: String(r.error).slice(0, 80) }));
    return r;
  };

  // Export a DATA entity (e.g. the `resume` edited in an app) → 1-page PDF → user file. Background
  // (agent writes HTML + chrome render take a few seconds); result over SSE. Reflects current edits.
  const startExportPdf = (type: any, instruction: any) => {
    const cfg = loadR2();
    if (!cfg) return { tool: "export_pdf", status: "failed", error: tx("err.r2") };
    if (typeof type !== "string" || !type.trim()) return { tool: "export_pdf", status: "failed", error: tx("err.type.missing") };
    logActivity("file", tx("export.pdf.start", { type }));
    (exportEntityPdf as any)({ entities, grants: ALL_GRANTS, cfg, put: r2put, ulid: entities.ulid, type: type.trim(), instruction })
      .then((r: any) => {
        logActivity(
          "file",
          r.ok
            ? tx("export.entity.done", { type, name: r.name, pages: r.pages })
            : tx("export.pdf.type.failed", { type, error: String(r.error).slice(0, 80) }),
        );
        if (r.ok) broadcast({ type: "data-change", kinds: ["file"] });
        broadcast({
          type: "file-answer",
          result: {
            ok: r.ok,
            name: r.name || type,
            text: r.ok ? tx("export.pdf.done", { name: r.name, pages: r.pages }) : undefined,
            error: r.error,
          },
        });
      })
      .catch((e: any) => broadcast({ type: "file-answer", result: { ok: false, name: type, error: String((e && e.message) || e) } }));
    return { tool: "export_pdf", status: "exporting", type };
  };
  return { startFileRead, startFileEdit, startRevert, startFileProcess, startImport, startExport, startExportPdf };
};
