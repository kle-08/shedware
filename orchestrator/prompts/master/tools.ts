// The tool block of the prompt: one line per tool form. The lines live with each tool's definition in
// ../../master/tools/ — this section only lists them in prompt order.
import { toolDocLines } from "../../master/tools/registry.ts";
import type { SectionContext } from "./context.ts";

export const tools = (_c: SectionContext): string[] => toolDocLines();
