// The app-builder step is pluggable. `mockBuilder` writes app source directly
// (deterministic, for tests and offline demos). `agentArgv` is the real path:
// the command the orchestrator would run to drive `claude -p` in the worktree,
// with a restricted toolset and NO access to the owner key.
import { SELF_TEST_INSTRUCTION, jsAuthoringPrompt } from "../prompts/build/prompts.ts";
import { designPromptFor } from "../prompts/design/prompts.ts";
export { designDraft } from "../design/designer.ts";
export { agentArgv, JS_FIX_TOOLS, fixToolsFor, selfTestFor, runAgentPrompt, resumableSession, agentBuilder } from "./agent-runner.ts";
export { designPromptFor } from "../prompts/design/prompts.ts";
export { designBuildText, SELF_TEST_INSTRUCTION, connectorBlock, jsAuthoringPrompt } from "../prompts/build/prompts.ts";
export { mockBuilder } from "./mock-builder.ts";
export { specFromRequest, shortTitle, slugify, specFromReport } from "./spec.ts";
