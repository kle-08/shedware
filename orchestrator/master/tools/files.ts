// Master tools — The owner's files: read, show, edit, process, import, export.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const organizeFiles: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  actions.push({ tool: "organize_files", text: typeof a.text === "string" && a.text.trim() ? a.text.trim() : "" });
  return actions;
};

const readFile: Validate = (a, { attachedId }) => {
  const actions: Action[] = [];
  // file_id must be the just-attached file (the dispatcher re-checks it exists).
  const fid = typeof a.file_id === "string" && a.file_id ? a.file_id : attachedId;
  if (fid && typeof a.instruction === "string" && a.instruction.trim())
    actions.push({ tool: "read_file", file_id: fid, instruction: a.instruction.trim() });
  return actions;
};

const openFiles: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  actions.push({ tool: "open_files" });
  return actions;
};

const showFile: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.file_id === "string" && a.file_id) actions.push({ tool: "show_file", file_id: a.file_id });
  return actions;
};

// A picture the image model draws for the owner, kept as one of their files (files/made-pictures.ts).
const makePicture: Validate = (a, _ctx) => {
  const shows = typeof a.shows === "string" ? a.shows.trim().slice(0, 1500) : "";
  if (!shows) return [];
  const shape = ["square", "wide", "tall"].includes(a.shape) ? a.shape : "square";
  return [
    {
      tool: "make_picture",
      shows,
      shape,
      ...(a.transparent === true ? { transparent: true } : {}),
      ...(typeof a.like === "string" && /^ent_[0-9A-Za-z]{10,40}$/.test(a.like) ? { like: a.like } : {}),
    },
  ];
};

const editFile: Validate = (a, { attachedId }) => {
  const actions: Action[] = [];
  const fid = typeof a.file_id === "string" && a.file_id ? a.file_id : attachedId;
  if (fid && typeof a.instruction === "string" && a.instruction.trim())
    actions.push({ tool: "edit_file", file_id: fid, instruction: a.instruction.trim() });
  return actions;
};

const processFiles: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const ids = Array.isArray(a.file_ids) ? a.file_ids.filter((x) => typeof x === "string" && x) : [];
  if (ids.length && typeof a.instruction === "string" && a.instruction.trim())
    actions.push({ tool: "process_files", file_ids: ids, instruction: a.instruction.trim() });
  return actions;
};

const importFile: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.file_id === "string" && a.file_id)
    actions.push({
      tool: "import_file",
      file_id: a.file_id,
      type: typeof a.type === "string" && a.type.trim() ? a.type.trim() : undefined,
    });
  return actions;
};

const exportPdf: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.type === "string" && a.type.trim())
    actions.push({
      tool: "export_pdf",
      type: a.type.trim(),
      instruction: typeof a.instruction === "string" && a.instruction.trim() ? a.instruction.trim() : undefined,
    });
  return actions;
};

const revertFile: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.file_id === "string" && a.file_id) actions.push({ tool: "revert_file", file_id: a.file_id });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const filesTools: ToolDef[] = [
  {
    name: "organize_files",
    group: "files",
    doc: () => [
      `  {"tool":"organize_files","text":"<optional: how to group, e.g. gom hoá đơn lại; else omit for a clean default>"}  // tidy the shared 📁 (uploaded files) into folders + flag duplicates. Use when the folder is messy or the user asks to organize/dọn/gom files. Non-destructive (groups + reports dupes, doesn't delete).`,
    ],
    validate: organizeFiles,
  },
  {
    name: "read_file",
    group: "files",
    doc: () => [
      `  {"tool":"read_file","file_id":"<the attached file_id>","instruction":"<what to do with it, in the owner's language, e.g.: tóm tắt / trích thông tin / trả lời câu hỏi về nó>"}`,
    ],
    validate: readFile,
  },
  {
    name: "open_files",
    group: "files",
    doc: () => [`  {"tool":"open_files"}   // open the whole grid of uploaded files/images`],
    validate: openFiles,
  },
  {
    name: "show_file",
    group: "files",
    doc: () => [`  {"tool":"show_file","file_id":"<a file id from the uploaded-files list>"}   // send/show ONE specific file in the chat`],
    validate: showFile,
  },
  {
    name: "make_picture",
    group: "files",
    doc: () => [
      `  {"tool":"make_picture","shows":"<what the picture shows AND its style, in words: the subject, the scene, the light, the art style>","shape":"square|wide|tall","transparent":<true ONLY for a lone subject with nothing behind it>,"like":"<OPTIONAL: the file id of a PNG picture to draw from: the same subject again, changed>"}   // the image model DRAWS a new picture, which the owner pays for; it is kept in their files and shown in the chat`,
    ],
    validate: makePicture,
  },
  {
    name: "edit_file",
    group: "files",
    doc: () => [
      `  {"tool":"edit_file","file_id":"<a file id>","instruction":"<how to CHANGE the file, in the owner's language, e.g.: sửa nội dung / dịch / xoá cột / định dạng lại>"}  // edits ONE file in place + saves a new version (revert được)`,
    ],
    validate: editFile,
  },
  {
    name: "process_files",
    group: "files",
    doc: () => [
      `  {"tool":"process_files","file_ids":["<id>","..."],"instruction":"<the transform, in the owner's language, e.g.: tách CSV theo tháng / gộp các file / resize ảnh / trích bảng từ PDF>"}  // writes & runs a script to transform file(s) → produces NEW output files`,
    ],
    validate: processFiles,
  },
  {
    name: "import_file",
    group: "files",
    doc: () => [
      `  {"tool":"import_file","file_id":"<id>","type":"<short type name, e.g. resume>"}  // turn an uploaded JSON file into shared entity data so an APP (and widgets/you) can read+edit it`,
    ],
    validate: importFile,
  },
  {
    name: "export_pdf",
    group: "files",
    doc: () => [
      `  {"tool":"export_pdf","type":"<entity type, e.g. resume>","instruction":"<optional: template/style, e.g. minimalist cho SWE, 1 trang>"}  // render the latest entity of that type → a 1-page PDF file (reflects edits; apps can't make PDFs themselves)`,
    ],
    validate: exportPdf,
  },
  {
    name: "revert_file",
    group: "files",
    doc: () => [`  {"tool":"revert_file","file_id":"<a file id>"}   // undo the last edit (về bản trước)`],
    validate: revertFile,
  },
];
// i18n-ok-end
