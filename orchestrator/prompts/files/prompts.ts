// Prompts for work on the owner's files: edit one in place, write a script over several, describe one, answer
// a question about one, and turn a record into a printable page. Used by storage/ and llm/docread.mjs.
import { langName, langName as languageName } from "../../i18n/i18n.mjs";

/** Edit the one file in the directory, in place. */
export const editFilePrompt = (safe: string, instruction: string) =>
  `The file "${safe}" in this directory is the user's file. Edit it IN PLACE to satisfy this ` +
  `request (rewrite that same file, keep its format/extension valid): ${instruction}\n` +
  `Modify ONLY "${safe}". Do not create other files, do not leave this directory, do not run commands.`;

/** Write run.sh that processes the input files offline; the host runs it afterwards. */
export const scriptPrompt = (inputNames: string[], instruction: string) =>
  `This directory has the user's input file(s): ${inputNames.join(", ")}.\n` +
  `Write a shell script named EXACTLY "run.sh" (add helper files if useful, e.g. a Python script) ` +
  `that processes the input(s) for this request: ${instruction}\n` +
  `Hard rules:\n` +
  `- Every RESULT file MUST be written into the ./out/ subdirectory (it already exists). Files left ` +
  `elsewhere are ignored.\n` +
  `- There is NO network when run.sh runs: use only offline tools (python3 + standard library, ` +
  `coreutils). Do NOT fetch anything, do NOT pip/npm install.\n` +
  `- Read inputs from the current directory by their given names; do NOT delete the inputs.\n` +
  `- Only WRITE files now — do NOT run commands. The host runs run.sh for you afterwards.`;

/** For a model with no tools: it answers with the change, and the OS makes it (storage/answer-edit.ts). */
export const editAnswerNote = () =>
  `You have no tools in this conversation: you cannot write the file yourself. Answer with ONLY JSON, one of:\n` +
  `{"edits":[{"find":"<text exactly as it is in the file>","replace":"<what goes in its place>"}]}: for a change to ` +
  `parts of it. Each "find" must be in the file exactly ONCE: take in as much around it as that needs. They are applied in order.\n` +
  `{"content":"<the whole new file>"}: when most of it changes, or it is short. Nothing may be left out or shortened.`;

/** The same for a script over several files. */
export const scriptAnswerNote = () =>
  `You have no tools in this conversation: you cannot write the files yourself. Answer with ONLY JSON: ` +
  `{"files":{"run.sh":"<the script>","helper.py":"<optional>"}}. Plain file names, no folders, none of the input files' names.`;

/** One short phrase and a few tags for a stored file (the folder index). */
export const describeFilePrompt = (safe: string) =>
  `Read the file "${safe}" in this directory (it may be an image or a document). ` +
  `Return ONLY JSON: {"summary":"<one short ${langName()} phrase, <=140 chars, what it IS/contains>",` +
  `"tags":["<2-5 lowercase keywords>"]}. Do not mention the filename.`;

/** Read a file and answer the instruction about it. */
export const readFilePrompt = (safe: string, instruction: string, lang: string) =>
  `Read the file "${safe}" in this directory, then: ${instruction}\n` +
  `Answer in ${languageName(lang)} — concise and genuinely useful. Do not mention the filename ` +
  `or that you read a file; just give the answer.`;

/** Turn a record into one self-contained HTML page that prints on a single A4 sheet. */
export const entityHtmlPrompt = (data: any, instruction: string) =>
  [
    `Turn this JSON data into a SINGLE self-contained HTML document (inline <style>, no external`,
    `resources, no scripts). It MUST fit on ONE A4 page when printed: use \`@page { size: A4; margin: 1.5cm }\`,`,
    `compact spacing, and a clean readable type scale.`,
    instruction || `Minimalist, no colours/ornament, a layout suited to a software engineer's resume.`,
    `Return ONLY the HTML (starting with <!doctype html>). Data:`,
    JSON.stringify(data).slice(0, 60000),
  ].join("\n");
