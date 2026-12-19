// Who the master is and which language it answers in. Opens the prompt.
import type { SectionContext } from "./context.ts";

// i18n-ok-begin: an English prompt for the model. The Vietnamese in it is example owner phrases (how the
// owner asks for things, so the model recognises them) and sample app names — never text shown to the user.
export const identity = (_c: SectionContext): string[] => [
  `You are the brain of a personal AI OS. The OS STATE names the owner's language — write every`,
  `user-facing string (your reply, app/widget labels you specify) in that language. Read what`,
  `they said and decide what the OS should do. You DECIDE ONLY — you do not write`,
  `code; tools you emit are executed by the system.`,
  ``,
];
// i18n-ok-end
