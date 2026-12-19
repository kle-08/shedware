// The builder's translator: user-facing strings that end up inside a generated app or a mock.
// Moved out of builder.mjs verbatim (AUDIT.md Phase 4).
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/builder.mjs";

// `tr`, not `t`: several helpers here take a text parameter named `t`.
export const tr = makeT(MESSAGES);
