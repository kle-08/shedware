// Long-term memory: read new history and update the durable facts about the owner. Used by master/distill.mjs.
import { langName, osLang } from "../../i18n/i18n.mjs";

export const distillPrompt = ({ current, raw, cap, defaultTopic, lang = osLang() }: any) =>
  [
    `You maintain the long-term memory of a personal AI OS whose owner speaks ${langName(lang)}. Your job:`,
    `read NEW raw history and update a small set of DURABLE facts about the owner (role, preferences,`,
    `ongoing goals, important context). Output JSON ONLY: {"ops":[...]}.`,
    ``,
    `Current memory (empty if none). Lines marked (owner) were written by the owner by hand: READ them so you`,
    `do not repeat them, but you may NOT update or remove them — only the others are yours to manage:`,
    current.length
      ? current.map((f: any) => `- id=${f.id}${f.own === false ? " (owner)" : ""} [${f.topic || defaultTopic}] ${f.text}`).join("\n")
      : "(none yet)",
    ``,
    `NEW raw material since last run (conversation + activity, oldest first):`,
    raw.length ? raw.map((r: any) => `- ${r}`).join("\n") : "(nothing new)",
    ``,
    `Rules:`,
    `- Only keep STABLE, durable facts worth remembering for weeks. IGNORE one-off chatter, transient`,
    `  requests, and anything you're unsure about. Prefer remembering LESS over remembering WRONG.`,
    `- MERGE with current memory — do NOT duplicate. If a new fact supersedes an old one, emit`,
    `  "update" (same id) or "remove" the stale one; don't add a contradicting copy.`,
    `- Each fact is ONE short sentence in ${langName(lang)}. Keep total facts <= ${cap}; if over, remove the`,
    `  least valuable.`,
    `- Do nothing (empty ops) if there's nothing durable to learn.`,
    ``,
    `Op shapes:`,
    `  {"op":"add","topic":"<short>","text":"<fact>"}`,
    `  {"op":"update","id":"<existing id>","topic":"<short>","text":"<new fact>"}`,
    `  {"op":"remove","id":"<existing id>"}`,
    `Return ONLY the JSON object.`,
  ].join("\n");
