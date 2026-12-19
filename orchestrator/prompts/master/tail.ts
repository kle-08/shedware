// What the owner just said, anything added for this call (research findings, a retry nudge), and — last, so
// it is the freshest thing the model reads — the reminder of the output format.
import type { SectionContext } from "./context.ts";

export const tail = ({ message, extra }: SectionContext): string[] => [
  `User said: "${message}"`,
  extra ? `\n${extra}` : "",
  ``,
  `OUTPUT FORMAT (final reminder): reply with ONE JSON object and nothing else — the first character you`,
  `write is "{" and the last is "}": {"reply": "...", "actions": [...]}. No text before or after it.`,
];
