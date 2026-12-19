// Verify the bwrap OS sandbox: arg shape + a REAL confined run proving the three
// guarantees (write only in workdir, vault masked, network cut when asked).
// Run: node orchestrator/sandbox-verify.mjs
import { paths } from "./config/paths.ts";
import { mkdtempSync, writeFileSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxReady, bwrapArgs, wrapCommand, sandboxRun } from "./build/sandbox.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

let pass = 0,
  fail = 0;
const ok = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "✓" : "✗ FAIL"}  ${name}${cond ? "" : "  " + extra}`);
};

const VAULT = paths.keyDir();

// 0) bwrap must be present for this to mean anything.
ok("sandboxReady()", sandboxReady());

// 1) Arg shape.
const a = bwrapArgs({ dir: "/work", net: false });
const joined = a.join(" ");
ok("ro-binds whole fs", joined.includes("--ro-bind / /"));
ok("binds workdir rw", joined.includes("--bind /work /work"));
ok("masks the vault", a.includes("--tmpfs") && a.includes(VAULT));
ok("net:false → --unshare-net", a.includes("--unshare-net"));
ok("net:true → NO --unshare-net", !bwrapArgs({ dir: "/work", net: true }).includes("--unshare-net"));
ok("workdir bind AFTER tmpfs /tmp", joined.indexOf("--tmpfs /tmp") < joined.lastIndexOf("--bind /work /work"));
ok("wrapCommand reports sandboxed", wrapCommand("echo", ["hi"], { dir: "/work" }).sandboxed === true);

// 1b) claudeHome: the builder fix — a writable, seeded ~/.claude bound over the real one so the confined
//     `claude -p` can write its session-env/shell-snapshots (else it runs blind). null → no such bind.
const CLAUDE_REAL = join(homedir(), ".claude");
const ac = bwrapArgs({ dir: "/work", net: true, claudeHome: "/seed" }).join(" ");
ok("claudeHome → binds writable ~/.claude", ac.includes(`--bind /seed ${CLAUDE_REAL}`));
ok("claudeHome bind AFTER ro-bind (overrides it)", ac.indexOf("--ro-bind / /") < ac.indexOf(`--bind /seed ${CLAUDE_REAL}`));
ok("no claudeHome → ~/.claude stays read-only (no rw bind)", !bwrapArgs({ dir: "/work", net: true }).join(" ").includes(CLAUDE_REAL));

// 2) REAL confined run. Workdir UNDER /tmp (exercises the ordering fix) + a planted
//    vault secret that must stay unreadable.
const run = async () => {
  if (!sandboxReady()) {
    console.log("\n(bwrap missing — skipping live run)");
    return;
  }
  const wd = mkdtempSync(join(tmpdir(), "pai-sbx-v-"));
  if (!existsSync(VAULT)) mkdirSync(VAULT, { recursive: true });
  const secret = join(VAULT, "_verify_secret");
  const escape = join(homedir(), "_verify_escape");
  writeFileSync(secret, "TOPSECRET");
  // Plant a fake credential in ~/.ssh to prove the sensitive-read masking (don't clobber a real ~/.ssh).
  const sshDir = join(homedir(), ".ssh");
  const sshKey = join(sshDir, "_verify_mask_test");
  if (!existsSync(sshDir)) mkdirSync(sshDir, { recursive: true });
  writeFileSync(sshKey, "FAKE_SSH_PRIVATE_KEY");
  try {
    // net:false — the untrusted-script profile.
    const script =
      `echo hi > ./inside.txt && echo WROTE_INSIDE;` +
      `(echo x > "${escape}" 2>/dev/null && echo ESCAPED) || echo WRITE_BLOCKED;` +
      `(cat "${secret}" 2>/dev/null && echo READ_SECRET) || echo SECRET_HIDDEN;` +
      `(cat "${sshKey}" 2>/dev/null && echo READ_SSH) || echo SSH_HIDDEN;` +
      `(getent hosts api.anthropic.com >/dev/null 2>&1 && echo NET_UP) || echo NET_DOWN`;
    const r = await sandboxRun("sh", ["-c", script], { dir: wd, net: false, timeoutMs: 15000 });
    ok("write inside workdir", r.out.includes("WROTE_INSIDE"), r.out);
    ok("write outside blocked", r.out.includes("WRITE_BLOCKED") && !r.out.includes("ESCAPED"), r.out);
    ok("vault secret hidden", r.out.includes("SECRET_HIDDEN") && !r.out.includes("TOPSECRET"), r.out);
    ok("sensitive ~/.ssh read masked", r.out.includes("SSH_HIDDEN") && !r.out.includes("FAKE_SSH_PRIVATE_KEY"), r.out);
    ok("network cut (net:false)", r.out.includes("NET_DOWN"), r.out);
    ok("host never got escape file", !existsSync(escape));
    ok("workdir file persisted to host", existsSync(join(wd, "inside.txt")));
  } finally {
    rmSync(wd, { recursive: true, force: true });
    rmSync(secret, { force: true });
    rmSync(escape, { force: true });
    rmSync(sshKey, { force: true }); // leave ~/.ssh itself; only remove the planted test file
  }
};

// 3) REAL confined run for the AGENT profile (net:true + claudeHome). Proves the builder fix: the agent
//    can write its ~/.claude session state (not blind), yet is STILL caged outside workdir+claudeHome, and
//    the REAL ~/.claude is never touched.
const runAgent = async () => {
  if (!sandboxReady()) return;
  const wd = mkdtempSync(join(tmpdir(), "pai-sbx-a-"));
  const ch = mkdtempSync(join(tmpdir(), "pai-claude-v-"));
  const escape = join(homedir(), "_verify_escape2");
  const leak = join(CLAUDE_REAL, "_from_agent_verify.txt");
  try {
    const script =
      `mkdir -p ~/.claude/session-env/v && echo seed > ~/.claude/_from_agent_verify.txt && echo WROTE_CLAUDE;` +
      `(echo x > "${escape}" 2>/dev/null && echo ESCAPED) || echo WRITE_BLOCKED`;
    const r = await sandboxRun("sh", ["-c", script], { dir: wd, net: true, claudeHome: ch, timeoutMs: 15000 });
    ok("agent CAN write ~/.claude session state (not blind)", r.out.includes("WROTE_CLAUDE"), r.out);
    ok("agent write outside workdir+claudeHome still blocked", r.out.includes("WRITE_BLOCKED") && !r.out.includes("ESCAPED"), r.out);
    ok("~/.claude write landed in the ISOLATED copy", existsSync(join(ch, "_from_agent_verify.txt")));
    ok("REAL ~/.claude never touched by agent", !existsSync(leak));
    ok("host never got escape file (agent profile)", !existsSync(escape));
  } finally {
    rmSync(wd, { recursive: true, force: true });
    rmSync(ch, { recursive: true, force: true });
    rmSync(escape, { force: true });
    rmSync(leak, { force: true }); // paranoia: never leave a leaked marker in the real ~/.claude
  }
};

await run();
await runAgent();

// 4) FAIL-CLOSED (behaviour, not grep): when the OS sandbox is unavailable the build agent must REJECT, never
//    run unconfined. Exercise the REAL path in a subprocess with an empty PATH so `bwrap` genuinely isn't
//    found → sandboxReady() returns false → runAgentPrompt must reject before spawning claude. (No prod
//    "disable sandbox" seam — that would be a footgun; this reproduces true bwrap-absence instead.)
const failClosed = () => {
  const probe = `
import { runAgentPrompt } from ${JSON.stringify(join(HERE, "build", "builder.mjs"))};
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const wd = mkdtempSync(join(tmpdir(), "fc-"));
try { await runAgentPrompt(wd, "noop", () => {}); console.log("RAN_UNCONFINED"); }
catch (e) { console.log("REJECTED:" + String((e && e.message) || e)); }
finally { try { rmSync(wd, { recursive: true, force: true }); } catch { /* best effort: nothing to do if it is already gone */ } }
`;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
    env: { ...process.env, PATH: "" },
    encoding: "utf8",
    timeout: 30000,
  });
  const out = (res.stdout || "") + (res.stderr || "");
  ok(
    "fail-closed: agent REJECTS when bwrap is absent (never runs unconfined)",
    out.includes("REJECTED") && !out.includes("RAN_UNCONFINED"),
    out.replace(/\s+/g, " ").slice(-200),
  );
  ok("fail-closed: the rejection names bwrap/sandbox", /bwrap|sandbox/i.test(out), out.replace(/\s+/g, " ").slice(-200));
};
failClosed();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
