// Master tools — Editing and deleting typed data.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const editData: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const type = typeof a.type === "string" && a.type.trim() ? a.type.trim() : null;
  const fromT = typeof a.from === "string" && a.from.trim() ? a.from.trim() : undefined;
  // file_id: an uploaded file whose CONTENT the edit is based on. Without it the data editor sees only the
  // instruction and a few existing records — it cannot open a file (AUDIT.md B34).
  const fileId = typeof a.file_id === "string" && /^[A-Za-z0-9_-]{6,80}$/.test(a.file_id) ? a.file_id : undefined;
  // types: several related types in one edit (a client and its projects), in the order references need them.
  const types = Array.isArray(a.types)
    ? [...new Set(a.types.filter((x: unknown) => typeof x === "string" && x.trim()).map((x: string) => x.trim()))].slice(0, 6)
    : [];
  const first = type || (types[0] as string) || null;
  if (first && typeof a.text === "string" && a.text.trim())
    actions.push({
      tool: "edit_data",
      type: first,
      ...(types.length ? { types: [...new Set([first, ...types])] } : {}),
      from: fromT,
      text: a.text.trim(),
      ...(fileId ? { file_id: fileId } : {}),
    });
  return actions;
};

const deleteData: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const type = typeof a.type === "string" && a.type.trim() ? a.type.trim() : null;
  if (type) actions.push({ tool: "delete_data", type });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const dataTools: ToolDef[] = [
  {
    name: "edit_data",
    group: "data",
    doc: () => [
      `  {"tool":"edit_data","type":"<the app's entity type, e.g. richnote>","from":"<optional: source type to MIGRATE from>","file_id":"<optional: id of an uploaded file whose CONTENT to use — REQUIRED when the owner says \"from this file / this PDF\"; the data editor cannot open a file by itself>","text":"<what to author/edit, or how to migrate>"}  // read/author/edit/migrate an app's structured DATA (entities), on the owner's behalf. e.g. "write/fix a note for me", or move data between apps (set from=sourceType). It can also delete single records ("delete the entry I logged twice"). When ONE request touches SEVERAL related types (clients AND their projects; hours that point at projects), add "types":["client","project"] — every type it names, a type before the types that point at it; never drop part of the request. NOT files (edit_file) and NOT the app's code/UI (modify_app).`,
    ],
    validate: editData,
  },
  {
    name: "delete_data",
    group: "data",
    doc: () => [
      `  {"tool":"delete_data","type":"<entity type>"}  // archive (soft-delete, reversible) ALL entities of a type — to clean up ORPHANED data after an app is deleted. Non-system types only.`,
    ],
    validate: deleteData,
  },
];
// i18n-ok-end
