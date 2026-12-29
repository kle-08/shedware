// Editing a file, and writing a script, with a model that has no tools (issue #185, step 2): it answers with what is
// to change, and the change is made here. The model never touches the folder; what it answers is checked first.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { jsonObjectIn } from "../lib/json-file.ts";
import { LONGEST_MS, TEXT_MAX, quoted, textOf } from "../llm/ask-files.ts";
import { complete } from "../llm/llm.mjs";
import { editAnswerNote, scriptAnswerNote } from "../prompts/files/prompts.ts";

type Ask = (prompt: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
/** The caller's limit is for silence: a long file takes long to write. */
const askEdit =
  (idleMs: number): Ask =>
  (prompt) =>
    complete({ work: "edit", prompt, maxTokens: 0, timeoutMs: LONGEST_MS, idleMs });

/** The text after these edits, or why they cannot be made: each `find` must be there exactly once. */
export const applyEdits = (text: string, answer: any, eol = "\n"): { ok: true; text: string } | { ok: false; error: string } => {
  // Exactly the shape asked for: an answer with more in it may be the file itself, with a field called "content", and
  // one with both would have replaced the file by the empty half of the example.
  const keys = answer && typeof answer === "object" ? Object.keys(answer) : [];
  if (keys.length !== 1 || !["edits", "content"].includes(keys[0]))
    return { ok: false, error: 'the answer must be an object with "edits" alone or "content" alone' };
  if (keys[0] === "content") {
    if (typeof answer.content !== "string") return { ok: false, error: '"content" must be text' };
    if (!answer.content.trim() && text.trim()) return { ok: false, error: '"content" is empty, and would empty the file' };
    // (A file with both kinds of line end, written again with one: the kind most of its lines had.)
    return { ok: true, text: eol === "\r\n" && !answer.content.includes("\r") ? answer.content.replaceAll("\n", "\r\n") : answer.content };
  }
  if (!Array.isArray(answer.edits)) return { ok: false, error: '"edits" must be a list' };
  let out = text;
  for (const [i, e] of answer.edits.entries()) {
    if (typeof e?.find !== "string" || !e.find || typeof e.replace !== "string")
      return { ok: false, error: `edit ${i + 1} needs "find" (not empty) and "replace", both text` };
    let at = out.indexOf(e.find);
    let length = e.find.length;
    let replace = e.replace;
    let viaEither = false; // the places were counted with either kind of line end
    const twice = { ok: false as const, error: `the "find" of edit ${i + 1} is in the file more than once` };
    // In a file with both kinds of line end (only such a file comes here with "\r\n" in it), a line end in "find" stands
    // for either kind, and one in "replace" is written as most of the file's are.
    if (out.includes("\r\n")) {
      if (e.find.includes("\n")) {
        // (A line end is "\r\n", or "\n" that is not the second half of one: else one place would begin twice.)
        const either = e.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\r?\n/g, "(?:\\r\\n|(?<!\\r)\\n)");
        // (Every place it begins at, also where two overlap.)
        const starts = [...out.matchAll(new RegExp(`(?=${either})`, "g"))].map((m) => m.index);
        viaEither = true;
        if (starts.length > 1) return twice;
        at = starts.length ? starts[0] : -1;
        if (at >= 0) length = new RegExp(either, "y").exec(out.slice(at))![0].length;
      }
      replace = replace.replace(/\r?\n/g, eol);
    }
    if (at < 0) return { ok: false, error: `the "find" of edit ${i + 1} is not in the file` };
    if (!viaEither && out.indexOf(e.find, at + 1) >= 0) return twice;
    out = out.slice(0, at) + replace + out.slice(at + length);
  }
  return { ok: true, text: out };
};

/** One file, edited by an answer. Text only: a file that is not is refused, with nothing changed. */
export const editByAnswer = async (
  { bytes, safe, prompt, timeoutMs }: { bytes: Buffer; safe: string; prompt: string; timeoutMs: number },
  ask: Ask = askEdit(timeoutMs),
): Promise<{ ok: true; bytes: Buffer; changed: boolean } | { ok: false; error: string }> => {
  const whole = textOf(bytes);
  if (whole === null) return { ok: false, error: "only a text file can be edited with this model provider" };
  // Cut, it could come back cut.
  if (whole.length > TEXT_MAX) return { ok: false, error: "this file is too long to be edited with this model provider" };
  // The model sees and writes plain line ends; a byte-order mark and Windows line ends are put back as they were.
  const mark = whole.startsWith("\uFEFF") ? "\uFEFF" : "";
  const windows = whole.includes("\r\n") && !/(^|[^\r])\n/.test(whole);
  const text = windows ? whole.slice(mark.length).replaceAll("\r\n", "\n") : whole.slice(mark.length);
  // A file with both kinds is given as it is; what is written into it follows the kind most of its lines have.
  const pairs = whole.split("\r\n").length - 1;
  const eol = !windows && pairs > 0 && pairs >= whole.split("\n").length - 1 - pairs ? "\r\n" : "\n";
  let said = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await ask(`${prompt}\n\n${editAnswerNote()}\n\n${quoted(safe, text)}${said}`);
    if (!r.ok) return r;
    const done = applyEdits(text, jsonObjectIn(r.text), eol);
    if (done.ok) {
      const made = Buffer.from(mark + (windows ? done.text.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n") : done.text));
      return { ok: true, bytes: made, changed: !made.equals(bytes) };
    }
    said = `\n\nYour last answer could not be used: ${done.error}. Nothing was changed. Answer again, for the file as given above.`;
  }
  return { ok: false, error: "the model's answer could not be applied to the file" };
};

/** Names a script's files may have: plain ones, in the folder itself. */
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
const HEAD_CHARS = 4000;

/** Write run.sh (and helpers) into `dir` from an answer. It is run later, in the cage, by the caller. */
export const scriptByAnswer = async (
  { dir, inputs, prompt, timeoutMs }: { dir: string; inputs: Array<{ name: string; bytes: Buffer }>; prompt: string; timeoutMs: number },
  ask: Ask = askEdit(timeoutMs),
): Promise<{ ok: true } | { ok: false; error: string }> => {
  const heads = inputs.map(({ name, bytes }) => {
    const text = textOf(bytes);
    return text === null
      ? `"${name}": ${bytes.length} bytes, not text.`
      : `"${name}": ${bytes.length} bytes. How it begins:\n${quoted(name, text.slice(0, HEAD_CHARS))}`;
  });
  const r = await ask(`${prompt}\n\n${scriptAnswerNote()}\n\n${heads.join("\n\n")}`);
  if (!r.ok) return r;
  const files = jsonObjectIn(r.text)?.files;
  const names = files && typeof files === "object" ? Object.keys(files) : [];
  if (!names.includes("run.sh")) return { ok: false, error: "the answer has no run.sh" };
  const taken = new Set(["out", ...inputs.map((i) => i.name)]);
  const bad = names.find((n) => !PLAIN.test(n) || taken.has(n) || typeof files[n] !== "string");
  if (bad !== undefined || names.length > 10)
    return { ok: false, error: `the answer names a file that may not be written: ${String(bad ?? "too many").slice(0, 80)}` };
  for (const n of names) writeFileSync(join(dir, n), files[n]);
  return { ok: true };
};
