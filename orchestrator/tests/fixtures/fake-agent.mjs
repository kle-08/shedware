#!/usr/bin/env node
// A stand-in for the build agent's CLI, for agent-limits-test.mjs: it speaks the few stream-json lines the
// spawn reads, and does what the file `.mode` in its working directory says. It calls no model.
//   loop    write step1.txt, then print a line every 150 ms and never finish
//   slow    the same for 4 seconds, then finish
//   silent  write step1.txt, then print nothing
// Started with --resume it is a continued conversation: it notes the prompt it was given in continued.txt,
// writes done.txt and finishes (unless `.mode` is "loop-again").
//   fail-late   continued: work for a second, then end with an error; fresh: note the prompt and finish
//   bad-resume  fresh only: note the prompt and finish (the test makes the continuation impossible)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const resume = process.argv.includes("--resume");
const SID = resume ? process.argv[process.argv.indexOf("--resume") + 1] : "0f0f0f0f-aaaa-bbbb-cccc-000000000001";
const say = (o) => process.stdout.write(JSON.stringify({ session_id: SID, ...o }) + "\n");
const mode = existsSync(".mode") ? readFileSync(".mode", "utf8").trim() : "loop";
const finish = () => {
  say({ type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0 });
  setTimeout(() => process.exit(0), 50);
};
const beat = () =>
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "src/app.js" } }] } });

let buf = "";
let started = false;
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type !== "user") continue;
    say({ type: "user", isReplay: true }); // the message was taken
    if (started) continue;
    started = true;
    // The conversation's transcript, where the real CLI keeps it.
    const proj = join(process.env.HOME, ".claude", "projects", "fake");
    mkdirSync(proj, { recursive: true });
    appendFileSync(join(proj, `${SID}.jsonl`), JSON.stringify({ turn: resume ? "continued" : "first" }) + "\n");
    if (resume && mode === "fail-late") {
      // A continued conversation that works for a while and then ends with an error of its own.
      writeFileSync("half.txt", "half the change");
      const t = setInterval(beat, 100);
      setTimeout(() => {
        clearInterval(t);
        say({ type: "result", subtype: "error_max_turns", is_error: true, result: "the turn limit was reached" });
        setTimeout(() => process.exit(1), 50);
      }, 900);
      return;
    }
    if (!resume && (mode === "fail-late" || mode === "bad-resume")) {
      // The new agent after a failed continuation: notes what it was told, and finishes.
      writeFileSync("fresh.txt", String(ev.message?.content || ""));
      writeFileSync("done.txt", "done");
      return finish();
    }
    if (resume && mode !== "loop-again") {
      writeFileSync("continued.txt", String(ev.message?.content || ""));
      writeFileSync("done.txt", "done");
      return finish();
    }
    writeFileSync("step1.txt", "half");
    if (mode === "silent") return;
    const t = setInterval(beat, 150);
    if (mode === "slow")
      setTimeout(() => {
        clearInterval(t);
        writeFileSync("done.txt", "done");
        finish();
      }, 4000);
  }
});
process.stdin.on("end", () => process.exit(0));
