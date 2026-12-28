// What every step of the build pipeline shares: where things are, the environment a tool is run in, the pool of
// cargo target folders (concurrent builds get different ones, sequential builds reuse a warm one), and `run`.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { log } from "../lib/log.ts";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { paths, REPO } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/pipeline.mjs";
import { wrapCommand } from "./sandbox.mjs";
import { agentEnv } from "../lib/child-env.ts";

export const t = makeT(MESSAGES);

export const SHOTS_DIR = paths.shots(); // screenshots of games under review (config/paths.ts)

// Build outputs default to the live tree, but tests override them to throwaway temp dirs (via the
// PAI_*_DIR env, set by test-env.mjs before this module loads) so a test run never pollutes the
// real registry / installed-apps list. The live orchestrator sets none of these → uses the defaults.
export const WORKSPACE = paths.workspace();

export const REGISTRY = paths.registry();

export const WEB_APPS = paths.webApps();

export const TRASH = paths.trash(); // soft-deleted apps, kept ~30 days

export const TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export const HOST_TEST = join(REPO, "host-test", "target", "release", "host-test");

export const ENV = {
  ...process.env,
  PATH: `${join(homedir(), ".cargo", "bin")}:${process.env.PATH}`,
};

// Pool of reusable cargo target dirs. Concurrent builds get different dirs (no
// lock contention); sequential builds reuse one (warm dependency cache).
export const POOL_SIZE = settings.num("PAI_BUILD_SLOTS");

export const TARGETS = Array.from({ length: POOL_SIZE }, (_, i) => join(REPO, "orchestrator", ".cargo-targets", `slot-${i}`));

export const freeTargets = [...TARGETS];

export const targetWaiters: Array<(dir: string) => void> = [];

export const acquireTarget = () =>
  new Promise<any>((resolve: any) => {
    const dir = freeTargets.pop();
    if (dir) resolve(dir);
    else {
      log.info("pool", `all ${POOL_SIZE} build slots busy — queuing (${targetWaiters.length + 1} waiting)`);
      targetWaiters.push(resolve);
    }
  });

export const releaseTarget = (dir: any) => {
  const next = targetWaiters.shift();
  if (next) next(dir);
  else freeTargets.push(dir);
};

/**
 * Run a tool on what a build agent wrote, INSIDE the cage: network off, the whole disk as the agent itself saw
 * it (no home, no vault, no data of the OS) and what `ro` names, writing only in `cwd` and in what `rw` names. The environment is
 * the agent's (lib/child-env.ts), without the orchestrator's secrets.
 *
 * `run` below starts the tool as the orchestrator itself. That is right for the OS's own tools on its own
 * files. It was also how the OS compiled an agent's Rust (AUDIT.md S30): the compiler then read any file the
 * source named (`include_str!("/home/…")`) and ran any build script, as the owner.
 * @returns {{ok:boolean, stdout:string, stderr:string, status?:number|null}} not ok, with the reason, when no cage can be made
 */
export const runCaged = (
  cmd: string,
  args: string[],
  cwd: string,
  {
    env = {},
    rw = [],
    ro = [],
    overlay = [],
    timeoutMs = 30 * 60 * 1000,
  }: { env?: Record<string, string>; rw?: string[]; ro?: string[]; overlay?: string[]; timeoutMs?: number } = {},
) =>
  new Promise<any>((resolve) => {
    const w: any = wrapCommand(cmd, args, { dir: cwd, net: false, extraRw: rw, extraRo: ro, overlay } as any);
    if (!w.sandboxed)
      return resolve({ ok: false, stdout: "", stderr: w.reason || "the sandbox (bwrap) is not available, so nothing was run" });
    const p = spawn(w.cmd, w.args, { cwd, env: agentEnv(env), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    const cap = (s: any) => (s.length > 8_000_000 ? s.slice(-4_000_000) : s);
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, timeoutMs);
    p.stdout.on("data", (d) => (out = cap(out + d)));
    p.stderr.on("data", (d) => (err = cap(err + d)));
    p.on("error", (e) => (clearTimeout(timer), resolve({ ok: false, stdout: out, stderr: String(e) })));
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, stdout: out, stderr: timedOut ? err + "\n(stopped: it ran too long)" : err, status: code });
    });
  });

/**
 * Run a command and collect what it prints. With `timeoutMs`, it runs in a process group of its own; when the time
 * is up the group is sent SIGTERM (a Playwright script closes the browser it launched, which runs in a group of
 * its own) and SIGKILL 5 s later, and the result has `timedOut: true`.
 */
export const run = (cmd: any, args: any, cwd: any, extraEnv = {}, timeoutMs = 0) =>
  new Promise<any>((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...ENV, ...extraEnv }, ...(timeoutMs ? { detached: true } : {}) });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          const kill = (sig: NodeJS.Signals) => {
            try {
              process.kill(-(p.pid as number), sig);
            } catch {
              p.kill(sig);
            }
          };
          kill("SIGTERM");
          setTimeout(() => p.exitCode === null && p.signalCode === null && kill("SIGKILL"), 5000).unref();
        }, timeoutMs)
      : null;
    const cap = (s: any) => (s.length > 8_000_000 ? s.slice(-4_000_000) : s);
    p.stdout.on("data", (d) => (out = cap(out + d)));
    p.stderr.on("data", (d) => (err = cap(err + d)));
    p.on("error", (e) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: false, stdout: out, stderr: String(e) });
    });
    p.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, stdout: out, stderr: err, status: code, ...(timedOut ? { timedOut } : {}) });
    });
  });
