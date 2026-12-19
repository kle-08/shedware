// Master tools — Changing or stopping a build that is running.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const amendBuild: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.id === "string" && a.id.trim() && typeof a.text === "string" && a.text.trim())
    actions.push({ tool: "amend_build", id: a.id.trim().replace(/^service\s+/, ""), text: a.text.trim() });
  return actions;
};

const cancelBuild: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  // The id is checked against the live build ledger by the dispatcher (the plan context only has names).
  if (typeof a.id === "string" && a.id.trim()) actions.push({ tool: "cancel_build", id: a.id.trim().replace(/^service\s+/, "") });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const buildsTools: ToolDef[] = [
  {
    name: "amend_build",
    group: "builds",
    doc: () => [
      `  {"tool":"amend_build","id":"<id of a build in the BUILDING list>","text":"<the EXTRA thing to do, in the owner's words>"}  // add to a build that is ALREADY running ("sẵn tiện dời cái nút…", "à thêm cả X nữa"). If its agent is still writing code it does it in the same pass; otherwise it is queued and built right after. Much cheaper than a second build.`,
    ],
    validate: amendBuild,
  },
  {
    name: "cancel_build",
    group: "builds",
    doc: () => [
      `  {"tool":"cancel_build","id":"<id of a build in the BUILDING list>"}  // STOP a running build completely and clean up. Nothing is installed; the version in use stays as it was.`,
    ],
    validate: cancelBuild,
  },
];
// i18n-ok-end
