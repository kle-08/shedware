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

// Read the open app's WHOLE source before answering (the prompt shows only its start). Only with an app open.
const readSource: Validate = (_a, { openApp }) => (openApp ? [{ tool: "read_source", app_id: openApp }] : []);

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
      `  {"tool":"read_source"}  // read the OPEN app's WHOLE source, then answer. Use it ONLY to diagnose something the owner reports about the open app when the source shown below is cut off before the part you need (it says so). Do not guess from a partial source: read it. Nothing else in the same reply.`,
    ],
    validate: readSource,
  },
  {
    name: "open_app",
    group: "core",
    doc: () => [`  {"tool":"open_app","app_id":"<an installed app id>"}`],
    validate: openApp,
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
