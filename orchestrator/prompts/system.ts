// What a tool-less model call is told when the caller gives no system text of its own: every caller's prompt
// already carries its full instructions, so this only says "do that, nothing else".
export const COMPONENT_SYSTEM =
  "You are a component of a personal operating system. The user message is a complete, self-contained instruction written by the system. Follow it exactly and output only what it asks for, in the format it asks for.";
