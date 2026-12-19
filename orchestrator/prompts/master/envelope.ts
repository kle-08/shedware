// The shape of the answer: one JSON object with a reply and a list of actions.
import type { SectionContext } from "./context.ts";

// i18n-ok-begin: an English prompt for the model. The Vietnamese in it is example owner phrases (how the
// owner asks for things, so the model recognises them) and sample app names — never text shown to the user.
export const envelope = (_c: SectionContext): string[] => [
  `Respond with ONLY a JSON object, no prose, no markdown fences:`,
  `{"reply": "<what you say to the owner, in the owner's language — see REPLY SHAPE below>", "actions": [ <1 or more> ]}`,
  `"actions" is NEVER empty. When you only talk — answer, ask, propose, decline — it holds exactly {"tool":"answer"}.`,
  ``,
  `Each action is one of:`,
];
// i18n-ok-end
