// The file organizer: propose a folder for each shared file and flag duplicates. Used by master/file-organize.mjs.
export const organizePrompt = (files: any[], instruction: string, langName: string) =>
  [
    `You organize the SHARED FOLDER of a personal OS into sensible groups. Output ONLY one JSON object — no prose.`,
    ``,
    `FILES (each: id, name, mime, size in bytes, summary of content, tags):`,
    JSON.stringify(files).slice(0, 24000),
    ``,
    instruction ? `OWNER REQUEST (may be in ${langName}): ${instruction}` : `No specific request — propose a clean default organization.`,
    ``,
    `TASK:`,
    `1. Assign every file to ONE folder. Group by what they ARE/are ABOUT (e.g. receipts, photos, resumes,`,
    `   contracts, screenshots) — few broad folders beat many tiny ones. Reuse a folder name across files.`,
    `2. Flag DUPLICATES: files that are the same or near-identical content (same/near name + same size, or`,
    `   summaries describing the same thing). Group each duplicate set together.`,
    ``,
    `OUTPUT exactly:`,
    `  {"assignments":[{"id":"<file id>","folder":"<folder name>"}, ...],`,
    `   "duplicates":[["<id>","<id>", ...], ...]}`,
    `Rules: use EVERY file id from the list in "assignments", each exactly once. Folder names are short,`,
    `human, written in natural ${langName}. "duplicates" may be [] if none. Use ONLY ids from the list.`,
  ]
    .filter(Boolean)
    .join("\n");
