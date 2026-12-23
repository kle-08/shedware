// Master tools — Who may notify and when; recurring tasks.
// Each tool: the line(s) the model reads in the prompt, and the check its emitted action must pass.
// Moved here unchanged from master.mjs (AUDIT.md step 2.2).
import type { Action, ToolDef, Validate } from "./types.ts";

const setNotifications: Validate = (a, { notifications }) => {
  const actions: Action[] = [];
  // Only a source that exists (listed in the prompt) and a real on/off: the reply is written before the
  // action runs, so an unknown source must not get as far as a "done".
  const src = typeof a.source === "string" ? a.source.trim() : "";
  if (notifications.some((n) => n.id === src) && typeof a.on === "boolean")
    actions.push({ tool: "set_notifications", source: src, on: a.on });
  return actions;
};

const proposeTask: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const title = typeof a.title === "string" ? a.title.trim().slice(0, 60) : "",
    prompt = typeof a.prompt === "string" ? a.prompt.trim().slice(0, 600) : "";
  const every = typeof a.every === "string" ? a.every.replace(/\s+/g, "") : "";
  if (title && prompt && /^\d+(m|h|d)$/.test(every))
    actions.push({ tool: "propose_task", title, prompt, every, ...(Number.isFinite(Number(a.days)) ? { days: Number(a.days) } : {}) });
  return actions;
};

const remind: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const text = typeof a.text === "string" ? a.text.replace(/\s+/g, " ").trim().slice(0, 300) : "",
    at = typeof a.at === "string" ? a.at.trim() : "",
    every = typeof a.every === "string" ? a.every.replace(/\s+/g, "") : "";
  // The shape only: whether the time has passed is known when it is set (the dispatcher says so in the chat).
  if (text && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at) && (!every || /^\d+(m|h|d|w)$/.test(every)))
    actions.push({ tool: "remind", text, at, ...(every ? { every } : {}) });
  return actions;
};

const setTask: Validate = (a, { tasks }) => {
  const actions: Action[] = [];
  if (tasks.some((k) => k.id === a.id) && ["pause", "resume", "delete"].includes(a.action))
    actions.push({ tool: "set_task", id: a.id, action: a.action });
  return actions;
};

const setNotifyTiming: Validate = (a, _ctx) => {
  const actions: Action[] = [];
  const out: Action = { tool: "set_notify_timing" };
  if (typeof a.quiet === "string" && (a.quiet === "off" || /^\d\d:\d\d-\d\d:\d\d$/.test(a.quiet))) out.quiet = a.quiet;
  if (a.gap !== undefined && Number.isFinite(Number(a.gap)) && Number(a.gap) >= 0 && Number(a.gap) <= 240)
    out.gap = Math.round(Number(a.gap));
  if (out.quiet !== undefined || out.gap !== undefined) actions.push(out);
  return actions;
};

// i18n-ok-begin: English text for the model. The Vietnamese in it is example owner phrases and sample
// names, never text shown to the user.
export const notifyTools: ToolDef[] = [
  {
    name: "set_notifications",
    group: "notify",
    doc: () => [
      `  {"tool":"set_notifications","source":"<a source id from the NOTIFICATIONS list, e.g. app:nhac-viec or os:approval>","on":true|false}  // switch ONE source's notifications on or off ("tắt thông báo của app X", "đừng báo build lỗi nữa", "bật lại"). The app keeps working and keeps its permission; only its notifications stop. Several sources → one action each. A source that is not in the list cannot be switched: say so`,
    ],
    validate: setNotifications,
  },
  {
    name: "propose_task",
    group: "notify",
    doc: () => [
      `  {"tool":"propose_task","title":"<short name, in the owner's language>","prompt":"<what to look up each time and what to watch for — complete and standalone: names, dates, places, the threshold if they gave one>","every":"<interval: 30m | 4h | 1d … (15m to 7d)>","days":<how many days to keep running, default 14, max 90>}  // PROPOSE something to do REPEATEDLY on the web for the owner: "check this flight's price every 4 hours", "tell me when X is released", "watch the gold price and tell me when it passes 90". It only PROPOSES: the owner gets a card and nothing runs until they approve — say so in your reply, never say it is running. Use it when they ask for it, or SUGGEST it when they keep asking you the same lookup. Not for a one-off question (that is research), and not for something a single app already does on its own schedule`,
    ],
    validate: proposeTask,
  },
  {
    name: "remind",
    group: "notify",
    doc: () => [
      `  {"tool":"remind","text":"<what to tell the owner then — in their language, complete on its own, e.g. \"Gọi anh Bình về hợp đồng\">","at":"<when: YYYY-MM-DDTHH:MM on the OS's clock, worked out from NOW in the state below>","every":"<ONLY when it repeats: 1d | 1w | 2h | 30m … (5m to a year); leave it out for one time>"}  // REMIND the owner at a time they name ("nhắc t 3h chiều mai gọi anh Bình", "10 phút nữa nhắc t tắt bếp", "mỗi sáng 7h nhắc t uống thuốc"). It is SET AT ONCE — no card, no app, no web lookup, no cost: at that time the text goes into the chat and to their devices, also in quiet hours. Say the exact date and time back in your reply so a wrong one is caught. No time given ("nhắc t gọi anh Bình") → ask when, do not guess. Only some weekdays → one remind per weekday, each with every "1w". To move one: set_task delete, then a new remind. NOT for something to look up each time (propose_task), and not for a fact to keep with no time (remember)`,
    ],
    validate: remind,
  },
  {
    name: "set_task",
    group: "notify",
    doc: () => [
      `  {"tool":"set_task","id":"<an id from RECURRING TASKS AND REMINDERS>","action":"pause|resume|delete"}  // pause / resume / remove one recurring task or one reminder on the owner's word`,
    ],
    validate: setTask,
  },
  {
    name: "set_notify_timing",
    group: "notify",
    doc: () => [
      `  {"tool":"set_notify_timing","quiet":"<HH:MM-HH:MM, e.g. 22:00-07:00, or off>","gap":<minutes between notifications, 0-240>}  // WHEN the owner's devices may be reached: quiet hours ("đừng báo sau 10 giờ tối") and/or how far apart ("gom lại, 1 tiếng báo 1 lần"). Give only the field they asked to change. Nothing is lost: everything still lands in the notification box, and what was held goes out as one notification afterwards`,
    ],
    validate: setNotifyTiming,
  },
];
// i18n-ok-end
