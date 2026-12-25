// The limits on a build agent's run (build/agent-runner.ts), with a stand-in for the agent's CLI
// (fixtures/fake-agent.mjs: no model is called). A build the owner asked for has no limit on its whole time;
// a run nobody watches has one; every run is ended by silence. A run that is stopped leaves a line in the
// log, and a first pass that is stopped is continued once, in the same conversation, on the files it left.
// Needs bwrap (the agent always runs in the cage): local set.   node orchestrator/tests/agent-limits-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const { agentBuilder, runAgentPrompt } = await import("../build/agent-runner.ts");
const { createBuildControl } = await import("../build/build-control.mjs");
const { REPO } = await import("../config/paths.ts");

// What the orchestrator logs (warnings go to stderr).
const logged = [];
const realError = console.error;
console.error = (...a) => logged.push(a.join(" "));

/** A worktree with the stand-in agent in it as `claude`, first on PATH (the cage shows the worktree). */
const PATH0 = process.env.PATH;
const worktree = (mode) => {
  const dir = mkdtempSync(join(tmpdir(), "pai-agent-limits-"));
  mkdirSync(join(dir, ".bin"));
  copyFileSync(join(HERE, "fixtures", "fake-agent.mjs"), join(dir, ".bin", "claude"));
  chmodSync(join(dir, ".bin", "claude"), 0o755);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "manifest.toml"), 'id = "limits"\nversion = "0.1.0"\n');
  writeFileSync(join(dir, ".mode"), mode);
  process.env.PATH = `${join(dir, ".bin")}:${PATH0}`;
  return dir;
};
const limits = (hard, idle, watchedHard = "") => {
  process.env.PAI_AGENT_HARD_MS = String(hard);
  process.env.PAI_AGENT_IDLE_MS = String(idle);
  if (watchedHard === "") delete process.env.PAI_AGENT_HARD_WATCHED_MS;
  else process.env.PAI_AGENT_HARD_WATCHED_MS = String(watchedHard);
};
const spec = { id: "limits", version: "0.1.0", runtime: "js", title: "Limits", brief: "a test app", capabilities: {} };
const builds = createBuildControl();
const has = (dir, f) => existsSync(join(dir, f));
const attempt = async (fn) => {
  const t0 = Date.now();
  try {
    await fn();
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String((e && e.message) || e), stoppedBy: e?.stoppedBy, resume: e?.resume };
  }
};

try {
  // ── nobody watches: the whole-run limit ends a run that goes on printing ──
  limits(1500, 60000);
  let dir = worktree("loop");
  logged.length = 0;
  let r = await attempt(() => runAgentPrompt(dir, "write the app", () => {}, undefined, undefined, false, undefined, {}));
  ok(
    !r.ok && r.stoppedBy === "hard" && r.ms < 6000,
    "a run nobody watches is stopped when its whole time is up",
    JSON.stringify(r).slice(0, 200),
  );
  ok(/time one run may take was up/.test(r.error), "…and the error says so in words", r.error);
  ok(has(dir, "step1.txt"), "what it wrote before the stop is still in the worktree");
  ok(
    r.resume && existsSync(r.resume.file) && /first/.test(readFileSync(r.resume.file, "utf8")),
    "its conversation is handed back to be continued",
    JSON.stringify(r.resume),
  );
  ok(
    logged.some(
      (l) =>
        /\[build\].*the build agent was stopped after \d+ s — the time one run may take was up/.test(l) && /kept to be continued/.test(l),
    ),
    "the stop is in the log, with why",
    logged.join(" | ").slice(0, 300),
  );
  if (r.resume) rmSync(dirname(r.resume.file), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
  // A caller that keeps no session (a repair round) is handed none: nobody would continue it.
  dir = worktree("loop");
  r = await attempt(() => runAgentPrompt(dir, "fix it"));
  ok(
    !r.ok && r.stoppedBy === "hard" && !r.resume,
    "a run whose caller keeps no session is stopped the same, and leaves no copy behind",
    JSON.stringify(r).slice(0, 160),
  );
  rmSync(dir, { recursive: true, force: true });

  // ── the owner asked for it: no limit on the whole time ──
  limits(1500, 60000);
  dir = worktree("slow"); // works for four seconds, then finishes
  const watched = builds.begin({ id: "limits", watched: true });
  r = await attempt(() =>
    builds.run(watched, () => runAgentPrompt(dir, "write the app", () => {}, undefined, undefined, false, undefined, {})),
  );
  builds.end(watched);
  ok(r.ok && r.ms >= 3500 && has(dir, "done.txt"), "a build the owner asked for runs past that limit and finishes", JSON.stringify(r));
  rmSync(dir, { recursive: true, force: true });
  // The same run with nobody watching is stopped: the limit is what differs, not the agent.
  dir = worktree("slow");
  const unwatched = builds.begin({ id: "limits" });
  r = await attempt(() =>
    builds.run(unwatched, () => runAgentPrompt(dir, "write the app", () => {}, undefined, undefined, false, undefined, {})),
  );
  builds.end(unwatched);
  ok(
    !r.ok && r.stoppedBy === "hard" && !has(dir, "done.txt"),
    "the same run in a build nobody watches is stopped",
    JSON.stringify(r).slice(0, 160),
  );
  if (r.resume) rmSync(dirname(r.resume.file), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
  // An operator may still set a limit for watched builds.
  limits(60000, 60000, 1200);
  dir = worktree("slow");
  const capped = builds.begin({ id: "limits", watched: true });
  r = await attempt(() =>
    builds.run(capped, () => runAgentPrompt(dir, "write the app", () => {}, undefined, undefined, false, undefined, {})),
  );
  builds.end(capped);
  ok(
    !r.ok && r.stoppedBy === "hard",
    "PAI_AGENT_HARD_WATCHED_MS sets a limit for watched builds when one is wanted",
    JSON.stringify(r).slice(0, 160),
  );
  if (r.resume) rmSync(dirname(r.resume.file), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });

  // ── silence ends every run, watched or not ──
  limits(60000, 1200);
  dir = worktree("silent");
  logged.length = 0;
  const quiet = builds.begin({ id: "limits", watched: true });
  r = await attempt(() =>
    builds.run(quiet, () => runAgentPrompt(dir, "write the app", () => {}, undefined, undefined, false, undefined, {})),
  );
  builds.end(quiet);
  ok(
    !r.ok && r.stoppedBy === "idle" && /printed nothing/.test(r.error),
    "a run that goes silent is stopped, in a watched build too",
    JSON.stringify(r).slice(0, 200),
  );
  ok(
    logged.some((l) => /the build agent was stopped after \d+ s — it printed nothing/.test(l)),
    "…and that is in the log",
    logged.join(" | ").slice(0, 200),
  );
  if (r.resume) rmSync(dirname(r.resume.file), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });

  // ── a first pass that is stopped is continued once ──
  limits(1500, 60000);
  dir = worktree("loop");
  const phases = [];
  r = await attempt(() => agentBuilder(spec, dir, REPO, (p) => phases.push(String(p.phase || "")), undefined));
  ok(r.ok, "a first pass stopped part-way is continued, and the build goes on", JSON.stringify(r).slice(0, 200));
  ok(has(dir, "step1.txt") && has(dir, "done.txt"), "the continued run works on the files the first one left");
  const told = has(dir, "continued.txt") ? readFileSync(join(dir, "continued.txt"), "utf8") : "";
  ok(
    /the time one run may take was up/.test(told) && /Do not start again/.test(told) && /Not done/.test(told),
    "it is told why it was stopped, to finish and not start again, and to write down what is left out",
    told.slice(0, 200),
  );
  ok(
    phases.some((p) => /continuing from where it was/.test(p)),
    "the build card says the builder is being continued",
    phases.join(" | ").slice(0, 200),
  );
  rmSync(dir, { recursive: true, force: true });

  // …and only once: a run that is stopped again fails the build, with the reason.
  dir = worktree("loop-again");
  r = await attempt(() => agentBuilder(spec, dir, REPO, () => {}, undefined));
  ok(!r.ok && r.stoppedBy === "hard" && r.ms < 12000, "a run stopped a second time fails the build", JSON.stringify(r).slice(0, 200));
  if (r.resume) rmSync(dirname(r.resume.file), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });

  // ── a continued session (a change soon after a build) that works and then ends without finishing ──
  limits(60000, 60000);
  dir = worktree("fail-late");
  const transcript = join(mkdtempSync(join(tmpdir(), "pai-agent-limits-s-")), "session.jsonl");
  writeFileSync(transcript, JSON.stringify({ turn: "the build before" }) + "\n");
  const change = {
    ...spec,
    isModify: true,
    changeText: "add a second village",
    brief: "add a second village",
    resume: { id: "0f0f0f0f-aaaa-bbbb-cccc-000000000009", file: transcript, version: "0.1.0" },
  };
  logged.length = 0;
  r = await attempt(() => agentBuilder(change, dir, REPO, () => {}, undefined));
  ok(
    r.ok && has(dir, "half.txt") && has(dir, "done.txt"),
    "a continued session that ends without finishing is followed by a new agent, on the same files",
    JSON.stringify(r).slice(0, 200),
  );
  ok(
    logged.some((l) => /the build agent ended without finishing after \d+ s — .*error_max_turns/.test(l)),
    "why the run ended is in the log",
    logged.join(" | ").slice(0, 300),
  );
  ok(
    logged.some((l) =>
      /limits: the continued session did not finish \(\d+ s, \d+ steps\) — .*turn limit.*a new agent takes over its work/.test(l),
    ),
    "…and that a new agent takes over its work",
    logged.join(" | ").slice(0, 300),
  );
  const fresh = has(dir, "fresh.txt") ? readFileSync(join(dir, "fresh.txt"), "utf8") : "";
  ok(
    /YOU ARE TAKING OVER/.test(fresh) &&
      /Do not start over/.test(fresh) &&
      /turn limit was reached/.test(fresh) &&
      /add a second village/.test(fresh),
    "the new agent is told it takes over: the request, that work is already there, and why the other run ended",
    fresh.slice(-300),
  );
  rmSync(dir, { recursive: true, force: true });

  // A continuation that cannot even start (its transcript is gone): a new agent builds the normal way.
  dir = worktree("bad-resume");
  logged.length = 0;
  r = await attempt(() =>
    agentBuilder(
      { ...change, resume: { ...change.resume, file: join(tmpdir(), "no-such-transcript.jsonl") } },
      dir,
      REPO,
      () => {},
      undefined,
    ),
  );
  const plain = has(dir, "fresh.txt") ? readFileSync(join(dir, "fresh.txt"), "utf8") : "";
  ok(
    r.ok && plain.length > 0 && !/TAKING OVER/.test(plain),
    "a continuation that could not start is followed by a normal build: nothing to take over",
    plain.slice(-120),
  );
  ok(
    logged.some((l) => /the continued session did not finish .* a new agent starts/.test(l)),
    "…and the log says which of the two it was",
    logged.join(" | ").slice(0, 300),
  );
  rmSync(dir, { recursive: true, force: true });
  rmSync(dirname(transcript), { recursive: true, force: true });
} catch (e) {
  ok(
    false,
    "exception",
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 4)
      .join(" / "),
  );
} finally {
  console.error = realError;
  process.env.PATH = PATH0;
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
