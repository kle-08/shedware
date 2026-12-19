// The settings a service install writes (tools/install-service.sh), and the watch's counters:
//   node orchestrator/tests/service-install-test.mjs
// `preview` prints what a first install would write; nothing is installed, started or changed.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "../../tools");
let pass = 0,
  fail = 0;
const ok = (c, m, x = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !x ? "" : "  → " + x}`);
  c ? pass++ : fail++;
};
const base = mkdtempSync(join(tmpdir(), "pai-service-install-"));
const tools = join(base, "tools-here");
const project = join(base, "some-project");
const open = join(base, "open-to-all");
for (const d of [tools, project, open]) mkdirSync(d);
chmodSync(open, 0o777);
const exe = (dir, name) => (writeFileSync(join(dir, name), "#!/bin/sh\n"), chmodSync(join(dir, name), 0o755));
exe(tools, "claude"); // a command the OS runs
exe(project, "deploy"); // something else that happened to be on the shell's PATH
exe(open, "cargo"); // a command the OS runs, in a folder anyone can write to

const preview = (env) =>
  spawnSync("bash", [join(TOOLS, "install-service.sh"), "preview"], {
    encoding: "utf8",
    env: { HOME: base, USER: "tester", NODE: process.execPath, PATH: `${open}:${project}:${tools}:/usr/bin:/bin`, ...env },
  });
const value = (text, name) => {
  const line = text.split("\n").find((l) => l.startsWith(name + "="));
  return line === undefined ? undefined : line.slice(name.length + 1);
};

try {
  const r = preview({
    HOST: "machine-name.lan",
    PAI_ALLOWED_ORIGINS: "https://box.example.ts.net",
    PAI_ODD: 'a "quoted" \\ value',
    PAI_TWO_LINES: "first\nPAI_INJECTED=yes",
    PAI_WATCH_FAILS: "9",
    OTHER_PROGRAMS_API_KEY: "s3cr3t",
  });
  const out = r.stdout;
  ok(r.status === 0 && /^PATH="/m.test(out), "a first install's settings are written", r.stderr.slice(0, 200));
  ok(value(out, "HOST") === '"127.0.0.1"', "HOST is this machine only, whatever the shell calls itself", String(value(out, "HOST")));
  ok(value(preview({ PAI_SERVICE_HOST: "100.64.1.5" }).stdout, "HOST") === '"100.64.1.5"', "…unless the installer is told another address");
  const path = (value(out, "PATH") || "").replace(/"/g, "").split(":");
  ok(
    path[0] === dirname(process.execPath) && path.includes(tools) && path.includes("/usr/bin"),
    "PATH holds Node, the folders of the commands the OS runs, and the system's",
  );
  ok(!path.includes(project), "…and not another folder that was on the shell's PATH", path.join(":"));
  ok(!path.includes(open) && /anyone can write there/.test(r.stderr), "a folder anyone can write to is left off, and said");
  ok(
    !/anyone can write there\): \/(s?bin|usr)/.test(r.stderr),
    "a system folder that is a link (/bin) is not taken for one",
    r.stderr.slice(0, 300),
  );
  ok(value(out, "PAI_ALLOWED_ORIGINS") === '"https://box.example.ts.net"', "the OS's own settings of the shell are carried over");
  ok(!/OTHER_PROGRAMS_API_KEY|s3cr3t/.test(out), "nothing else of the shell's environment is");
  ok(
    value(out, "PAI_ODD") === '"a \\"quoted\\" \\\\ value"',
    "a quote or a backslash in a value is escaped as systemd reads it",
    String(value(out, "PAI_ODD")),
  );
  ok(
    value(out, "PAI_TWO_LINES") === undefined &&
      value(out, "PAI_INJECTED") === undefined &&
      /PAI_TWO_LINES holds a line break/.test(r.stderr),
    "a value with a line break is left out, so it cannot add a setting of its own",
  );
  ok(value(out, "PAI_WATCH_FAILS") === undefined, "the watch's test settings are not carried into a real install");

  // The watch's counter is a number. Text in that file is never evaluated.
  const state = join(base, "state");
  const marker = join(base, "ran-by-arithmetic");
  writeFileSync(`${state}.orchestrator`, `x[$(touch ${marker})]`);
  writeFileSync(join(base, "systemctl"), '#!/bin/bash\n[ "$2" = is-active ] && echo active\nexit 0\n');
  chmodSync(join(base, "systemctl"), 0o755);
  const look = (env) =>
    spawnSync("bash", [join(TOOLS, "service", "watch.sh")], {
      encoding: "utf8",
      env: { PATH: `${base}:/usr/bin:/bin`, PAI_WATCH_ORCH_URL: "http://127.0.0.1:9/", PAI_WATCH_WEB_URL: "http://127.0.0.1:9/", ...env },
    });
  const w = look({ PAI_WATCH_STATE: state });
  ok(
    !existsSync(marker) && readFileSync(`${state}.orchestrator`, "utf8").trim() === "1",
    "a counter file that is not a number counts as none, and is not run",
    w.stderr.slice(0, 200),
  );
  const none = look({});
  ok(
    none.status === 0 && /no runtime folder/.test(none.stderr) && !existsSync("/tmp/pai-os-watch.orchestrator"),
    "with no runtime folder of the user the watch does nothing, rather than count in /tmp",
  );
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
