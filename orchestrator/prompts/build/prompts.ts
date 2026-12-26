// Every prompt handed to the build agent starts here: agentPrompt picks the one for the request and adds the
// shared blocks; resumePrompt continues a build. The text lives in the files next to this one, by kind.
// English text for a model. prompt-snapshot-test.mjs pins the rendered output.
// Next (step 4.3, changes behaviour, gated): per-capability reference moved to files the agent reads on demand.
import { styleBlock } from "../../master/owner-style.mjs";
import {
  ICON_INSTRUCTION,
  wantsIcon,
  SELF_TEST_INSTRUCTION,
  DEVLOG_INSTRUCTION,
  priorAttemptsBlock,
  apiDocsBlock,
  connectorBlock,
} from "./blocks.ts";
import { GRAPHICS_NEW_FILE } from "./graphics.ts";
import { modifyPrompt, canvasPrompt, cardPrompt } from "./rust-other.ts";
import { viewPrompt } from "./rust-view.ts";

// modifyPrompt only when we actually seeded the current source to edit; otherwise
// (e.g. app not in this DB, source not persisted) build fresh from the request.
export const agentPrompt = (spec: any) => {
  // ICON_INSTRUCTION (write icon.svg) is auto-added to CREATE builds. A MODIFY normally PRESERVES the prior
  // icon (pipeline: prevIcon), so it isn't repeated — EXCEPT when the change is ABOUT the icon: then the agent
  // must author a fresh icon.svg, else an app that never had one (no prevIcon) stays on the T/R text fallback.
  const modifyWantsIcon = wantsIcon(spec);
  const base =
    spec.isModify && spec.seedSrc
      ? modifyPrompt(spec) + (modifyWantsIcon ? ICON_INSTRUCTION : "")
      : (spec.canvas ? canvasPrompt(spec) : spec.view ? viewPrompt(spec) : cardPrompt(spec)) + ICON_INSTRUCTION;
  return (
    base +
    connectorBlock(spec.connectorTools) +
    apiDocsBlock(spec.apiDocs) +
    styleBlock(spec.ownerStyle) +
    SELF_TEST_INSTRUCTION +
    DEVLOG_INSTRUCTION +
    (spec.devMemory ? "\n\n" + priorAttemptsBlock(spec.devMemory) : "")
  );
};

/**
 * What the agent is told when its run was stopped part-way (its time was up, or it went silent) and the same
 * conversation is continued once. The files it wrote are still in the worktree.
 * @param spec the build's spec
 * @param why "hard": the time one run may take was up; "idle": it printed nothing for too long
 */
export const continuePrompt = (spec: any, why: string) => {
  const src = spec.runtime === "js" ? "src/app.js" : spec.runtime === "graphics" ? "src/app.mjs (and the files it imports)" : "src/";
  return [
    why === "hard"
      ? `Your run was stopped because the time one run may take was up. It was stopped in the middle of your work.`
      : `Your run was stopped because it printed nothing for several minutes. It was stopped in the middle of your work.`,
    `Nothing is lost: the files you wrote are in this directory as you left them. The last edit or command you`,
    `started may not have finished, so look at what is in ${src} and manifest.toml before you go on.`,
    ``,
    `Now FINISH, in the shortest way that leaves a complete app:`,
    `- Do not start again and do not rewrite what is there.`,
    `- Complete what is half-written so the app builds and runs: every part that is referred to exists.`,
    `- If a part of the request is not started yet and is not needed for the rest to work, leave it out, and`,
    `  write in DEV_LOG.md, under "Not done", exactly what is missing, so the next change can add it.`,
    `- Then check your work as you were told to, and stop.`,
    `All the rules you were given for this app still apply. Keep id "${spec.id}" and version "${spec.version}".`,
  ].join("\n");
};

/**
 * Added to the prompt of a new agent that takes over from a run which worked on the same request in the same
 * directory and ended before it was done. Without it the agent finds the change half made and cannot tell.
 * @param minutes how long the other run worked, about
 * @param reason what ended it, as the CLI gave it
 */
export const takeoverNote = (minutes: number, reason: string) =>
  [
    ``,
    ``,
    `IMPORTANT — YOU ARE TAKING OVER. Another run already worked on THIS request in this directory for about`,
    `${minutes} minute(s) and ended before it said it was done (${reason.replace(/\s+/g, " ").slice(0, 200)}).`,
    `Its edits are in the files, and the last one may be half-written.`,
    `- Do not start over and do not undo its work.`,
    `- Read what is there and check it against the request point by point: what is done, what is half done,`,
    `  what is not started.`,
    `- Finish what is half done and add what is missing, so the whole request is met, not only what happens`,
    `  to be there.`,
    `- In DEV_LOG.md say that you took over, what you found done, what you completed, and under "Not done"`,
    `  anything of the request that is still missing.`,
  ].join("\n");

export const resumePrompt = (spec: any, worktree: any) => {
  const src = spec.runtime === "js" ? "src/app.js" : spec.runtime === "graphics" ? "src/app.mjs (and the files it imports)" : "src/lib.rs";
  return (
    [
      `You built this app earlier in this conversation: version ${spec.resume.version}, which was published.`,
      `The user now asks for a FURTHER change. You are in a FRESH working copy of the published app at a NEW`,
      `path: ${worktree} — the earlier directory no longer exists, so use the files here. They can differ`,
      `slightly from what you last wrote (automatic repair rounds may have run after you finished), so READ`,
      `${src} again before editing.`,
      ``,
      `NEW REQUEST — make the smallest change that satisfies it, keeping everything else as it is:`,
      `"${spec.changeText}"`,
      ``,
      `All the rules you were given for this app still apply (same files only, keep every capability and`,
      `import, keep flows.json passing and extend it for what you change, no rewrite). In manifest.toml set`,
      `version "${spec.version}" and keep id "${spec.id}".`,
      // A graphics app may be several files, and a change may add one (a rule from after many sessions began).
      ...(spec.runtime === "graphics"
        ? [
            ``,
            `A NEW PART of the app (a new system, a new screen, a new set of data) goes in a NEW .mjs file under src/, not on top of a file that is already long (CLAUDE.md "More than one file"). Make it with:`,
            `  node ${GRAPHICS_NEW_FILE} src/<name>.mjs`,
            `then Read it, fill it with Edit, and import it from src/app.mjs. Do NOT move existing code into new files unless the request asks for that.`,
          ]
        : []),
    ].join("\n") +
    connectorBlock(spec.connectorTools) +
    apiDocsBlock(spec.apiDocs) +
    styleBlock(spec.ownerStyle)
  ); // re-stated: a rule may have been added since the session began
};

export * from "./blocks.ts";
export * from "./guidance.ts";
export * from "./widget.ts";
export * from "./rust-view.ts";
export * from "./rust-other.ts";
export * from "./js.ts";
