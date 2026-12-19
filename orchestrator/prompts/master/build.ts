// Assembles the master's prompt from its sections (AUDIT.md steps 2.1 and 2.5).
//
// Two parts, because of the prompt cache. A provider caches a prompt by PREFIX: what stays byte for byte the
// same from call to call is billed at a tenth of the price from the second call on.
//
//   system  — identical on every call: who the master is, the answer's shape, every tool, every rule.
//             Nothing in these sections may read the context (tools-test checks it).
//   user    — the OS STATE: first what changes rarely, then what changes every turn, then what was said.
//
// Measured before this split (2026-12-11): every call wrote ~20k tokens to the cache and read none.
import { withDefaults, type MasterContext, type SectionContext } from "./context.ts";
import { identity } from "./identity.ts";
import { envelope } from "./envelope.ts";
import { tools } from "./tools.ts";
import { rulesA } from "./rules-a.ts";
import { rulesB } from "./rules-b.ts";
import { standing } from "./standing.ts";
import { services } from "./services.ts";
import { state } from "./state.ts";
import { tail } from "./tail.ts";

type Section = (c: SectionContext) => string[];
/** The same text on every call. */
export const STATIC_SECTIONS: Section[] = [identity, envelope, tools, rulesA, rulesB];
/** The OS STATE, slowest-changing first. */
export const STATE_SECTIONS: Section[] = [standing, services, state, tail];

const render = (sections: Section[], c: SectionContext): string => sections.flatMap((section) => section(c)).join("\n");

/** The prompt in the two parts a provider needs: `system` (cacheable) and `user` (this turn). */
export const masterPromptParts = (input: Partial<MasterContext>): { system: string; user: string } => {
  const c = withDefaults(input);
  return { system: render(STATIC_SECTIONS, c), user: render(STATE_SECTIONS, c) };
};

/** The whole prompt as one text (tests, logs). */
export const buildMasterPrompt = (input: Partial<MasterContext>): string => {
  const { system, user } = masterPromptParts(input);
  return `${system}\n\n${user}`;
};
