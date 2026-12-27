// Master tools — Answering, opening an app, memory, web lookup.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const research: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const q = typeof a.query === "string" && a.query.trim() ? a.query.trim() : typeof a.text === "string" ? a.text.trim() : "";
  if (q) actions.push({ tool: "research", query: q });
  return actions;
};

// The app windows on the owner's screen (issue #135): what the owner could do with the buttons of a window, the
// shell's tile button and a drag to a workspace. Only the window: nothing inside an app is touched. The shell of
// the device that sent the message does it (host-web/js/windows.js windowAction).
const WINDOW_OPS = ["close", "minimize", "restore", "maximize", "unmaximize", "focus", "move", "tile", "untile"];
const manageWindows: Validate = (a, { openApp, known, workspaces }) => {
  const op = typeof a.op === "string" ? a.op.trim().toLowerCase() : "";
  if (!WINDOW_OPS.includes(op)) return [];
  if (op === "tile" || op === "untile") return [{ tool: "manage_windows", op }];
  const raw = typeof a.app_id === "string" ? a.app_id.trim() : "";
  // "browser": the built-in browser's window (an installed app with that id comes first, in the shell).
  const target =
    raw === "all" || raw === "others" || raw === "browser" ? raw : known.has(raw) ? raw : raw === openApp && openApp ? openApp : "";
  if (!target) return [];
  if (op === "move") {
    // Only a workspace that exists (by name, any case): a made-up one would move nothing.
    const asked = typeof a.workspace === "string" ? a.workspace.trim().toLowerCase() : "";
    const workspace = [...workspaces].find((n) => n.toLowerCase() === asked);
    return workspace ? [{ tool: "manage_windows", op, app_id: target, workspace }] : [];
  }
  return [{ tool: "manage_windows", op, app_id: target }];
};

// Have the code of an app read before answering: an installed app named by id, else the open app. A separate
// caged reader searches the whole source and answers the question (master/code-reader.ts).
const readSource: Validate = (a, { openApp, known }) => {
  const id = typeof a.app_id === "string" && known.has(a.app_id) ? a.app_id : openApp;
  if (!id) return [];
  const question = typeof a.question === "string" ? a.question.trim().slice(0, 1000) : "";
  return [{ tool: "read_source", app_id: id, ...(question ? { question } : {}) }];
};

// Use the web for the owner in the assistant's own browser (browser/agent.ts): only a card is shown; the owner
// starts it. The task is what the browser agent reads; a start address must be a web address.
const browse: Validate = (a, _ctx) => {
  const task = typeof a.task === "string" ? a.task.trim().slice(0, 2000) : typeof a.text === "string" ? a.text.trim().slice(0, 2000) : "";
  if (!task) return [];
  let start = "";
  if (typeof a.start_url === "string" && a.start_url.trim()) {
    try {
      const u = new URL(/^https?:\/\//i.test(a.start_url.trim()) ? a.start_url.trim() : "https://" + a.start_url.trim());
      if (u.protocol === "http:" || u.protocol === "https:") start = u.href;
    } catch {
      /* not an address: started from a blank page */
    }
  }
  const cont = typeof a.continue_task === "string" && /^[0-9a-f]{12}$/.test(a.continue_task) ? a.continue_task : "";
  return [{ tool: "browse", task, ...(start ? { start_url: start } : {}), ...(cont ? { continue_task: cont } : {}) }];
};

const openApp: Validate = (a, { openApp, known }) => {
  const actions: Action[] = [];
  const id = known.has(a.app_id) ? a.app_id : a.app_id === openApp ? openApp : null;
  if (id) actions.push({ tool: "open_app", app_id: id });
  return actions;
};

const remember: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.text === "string" && a.text.trim())
    actions.push({ tool: "remember", text: a.text.trim(), ...(a.topic === "app-style" ? { topic: "app-style" } : {}) });
  return actions;
};

const forget: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  if (typeof a.text === "string" && a.text.trim()) actions.push({ tool: "forget", text: a.text.trim() });
  return actions;
};

const answer: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  actions.push({ tool: "answer" });
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const coreTools: ToolDef[] = [
  {
    name: "research",
    group: "core",
    doc: () => [
      `  {"tool":"research","query":"<what to look up, a clear standalone search query>"}  // look something up on the WEB. Use when answering needs CURRENT/EXTERNAL facts you don't reliably know: prices, exchange rates, news, dates, specs, "what is X", "latest Y". The findings come back and you answer with them. Do NOT use it for things in the user's own data/apps, or things you already know.`,
    ],
    validate: research,
  },
  {
    name: "read_source",
    group: "core",
    doc: () => [
      `  {"tool":"read_source","app_id":"<optional: an installed app id; default the open app>","question":"<what to find out in its code>"}  // have the app's WHOLE source searched and read for you, then answer with what was found. A reader with search tools goes through every file and reports where the relevant code is, what it does, and the likely cause. Use it to diagnose something the owner reports about an app (it misbehaves, a feature is missing, "why does it…") whenever the source shown below is cut off or is not the app in question. Ask a precise question. Do not guess from a partial source. Nothing else in the same reply.`,
    ],
    validate: readSource,
  },
  {
    name: "browse",
    group: "core",
    doc: () => [
      `  {"tool":"browse","task":"<what to do on the web, complete and standalone: the site, what to look for, fill in, download or put together, what to report back>","start_url":"<optional: the address to start at>","continue_task":"<optional: the id of a BROWSER TASK below to go on with in its folder>"}  // use a REAL web browser for the owner: your own browser profile (signed in only where the owner signed it in), driven by a browser agent that reads pages, clicks, fills forms, downloads files, and runs scripts in a folder of its own (no network there but the browser) to gather many pages, clean and join them. It saves what it makes into the owner's Files. Use it when the job needs a website itself, not just facts: a page behind a sign-in (an order, a booking, an account), a site to click through or search, a form to fill, a PDF to download, a book in chapters to put into one file. For plain facts use research. Nothing runs until the owner presses Start on the card; they can watch and stop it. It never types passwords, cards or codes and stops before anything that buys, sends, posts or deletes, handing that step to the owner. Its report comes back in the chat. Nothing else in the same reply.`,
    ],
    validate: browse,
  },
  {
    name: "open_app",
    group: "core",
    doc: () => [`  {"tool":"open_app","app_id":"<an installed app id>"}`],
    validate: openApp,
  },
  {
    name: "manage_windows",
    group: "core",
    doc: () => [
      `  {"tool":"manage_windows","op":"close|minimize|restore|maximize|unmaximize|focus|move|tile|untile","app_id":"<an app id from OPEN WINDOWS (\"browser\" is the built-in browser's window), or \"all\", or \"others\" (all but the one in front)>","workspace":"<ONLY with op move: the workspace's name>"}  // the app WINDOWS on this device's screen, as the owner would with a window's buttons: close it, put it away to the dock (minimize) or bring it back (restore), fill the screen with it or not, bring it to the front, move it to another workspace. tile/untile: all windows side by side, or free again (no app_id). "all" and "others" mean the windows of the workspace on screen. Only the window: never anything inside an app. ONLY when the owner asks for it in this message. "Dọn màn hình / cất hết đi" → minimize all (the apps keep running); close only when they say close ("đóng hết app" → close all); "để mỗi cái này thôi" → focus that app, then close others.`,
    ],
    validate: manageWindows,
  },
  {
    name: "remember",
    group: "core",
    doc: () => [
      `  {"tool":"remember","text":"<a note/fact/reminder to save — INSTANT, no build>","topic":"<ONLY \"app-style\" for a standing rule about how ALL apps should look/behave; otherwise omit>"}`,
    ],
    validate: remember,
  },
  {
    name: "forget",
    group: "core",
    doc: () => [`  {"tool":"forget","text":"<words identifying the note(s) to delete — INSTANT>"}`],
    validate: forget,
  },
  {
    name: "answer",
    group: "core",
    doc: () => [
      `  {"tool":"answer"}   // just reply, no side effect: a question answered, a question asked, a plan proposed, a limit admitted. REQUIRED, alone, whenever you emit no other action`,
    ],
    validate: answer,
  },
];
// i18n-ok-end
