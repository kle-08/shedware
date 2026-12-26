// Master tools — Mocking a UI first, then building it.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const designApp: Validate = (a, { openApp, attachedId, known }) => {
  const actions: Action[] = [];
  const name = typeof a.name === "string" && a.name.trim() ? a.name.trim().slice(0, 40) : undefined;
  const id = a.app_id && (a.app_id === openApp || known.has(a.app_id)) ? a.app_id : undefined; // set only when redesigning a real app
  // Reference image: the master's explicit ref_file_id, else fall back to an attached image so
  // "paste a UI + make it like this" works even if the master omits the ref.
  const ref = typeof a.ref_file_id === "string" && a.ref_file_id.trim() ? a.ref_file_id.trim() : attachedId || undefined;
  const draftId = typeof a.draft_id === "string" && /^dsg_[a-z0-9]+$/.test(a.draft_id.trim()) ? a.draft_id.trim() : undefined;
  // The kind of app being designed, when the model says it: kept only for "graphics", which is never mocked
  // (the dispatcher refuses it and says why: issue #122).
  const graphics = typeof a.surface === "string" && a.surface.trim().toLowerCase() === "graphics";
  if (typeof a.text === "string" && a.text.trim())
    actions.push({
      tool: "design_app",
      text: a.text.trim(),
      name,
      app_id: id,
      ref_file_id: ref,
      draft_id: draftId,
      ...(graphics ? { surface: "graphics" } : {}),
    });
  return actions;
};

const buildDesign: Validate = (a, { draftIds, designOpen }) => {
  const actions: Action[] = [];
  // Only a draft the OS itself listed (open preview / waiting list). A made-up or missing id falls back
  // to the open preview; with none open, the action is dropped rather than guessed.
  const asked = typeof a.draft_id === "string" ? a.draft_id.trim() : "";
  const id = draftIds.has(asked) ? asked : designOpen || null;
  const text = typeof a.text === "string" && a.text.trim() ? a.text.trim().slice(0, 2000) : undefined;
  if (id) actions.push({ tool: "build_design", draft_id: id, ...(text ? { text } : {}) });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const designTools: ToolDef[] = [
  {
    name: "design_app",
    group: "design",
    doc: () => [
      `  {"tool":"design_app","name":"<short app name>","surface":"<the kind of app, as for create_app; say it when it is \"graphics\">","app_id":"<id ONLY when redesigning an existing app>","ref_file_id":"<ONLY if the user attached a UI image to copy>","draft_id":"<ONLY when editing an OPEN design preview — re-gens into it>","text":"<full description, OR the change to apply when draft_id is set>"}  // mock the UI + flow FIRST (cheap, no build), tweak live, THEN build. ref_file_id → designer SEES that image + matches it. draft_id → refine the open draft in place. NEVER for a graphics game or scene (surface "graphics", new or installed): the OS refuses to mock one; build a small trial with create_app instead (TRIAL-FIRST).`,
    ],
    validate: designApp,
  },
  {
    name: "build_design",
    group: "design",
    doc: () => [
      `  {"tool":"build_design","draft_id":"<a draft id from the Open DESIGN preview / DESIGNS waiting list>","text":"<ONLY when the owner asked for a SMALL change in the same breath as the go-ahead: that change, in their words. Otherwise omit.>"}  // build the REAL app from that design exactly as mocked — the same thing as the owner pressing OK in the preview. "text" rides along to the build agent as the owner's change on top of the design (the mock is NOT redrawn).`,
    ],
    validate: buildDesign,
  },
];
// i18n-ok-end
