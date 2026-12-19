// The look that starts a part of the OS again when it stops answering (tools/service/watch.sh):
//   node orchestrator/tests/service-watch-test.mjs
// Two fake servers and a fake `systemctl` on PATH: nothing of the real machine is asked or started.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const WATCH = join(dirname(fileURLToPath(import.meta.url)), "../../tools/service/watch.sh");
const base = mkdtempSync(join(tmpdir(), "pai-watch-"));
const calls = join(base, "calls");
const active = join(base, "active");

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};

// The fake systemctl: `is-active` answers what the test wrote, `restart` is noted.
writeFileSync(
  join(base, "systemctl"),
  `#!/bin/bash
[ "$1" = "--user" ] && shift
case "$1" in
  is-active) cat "${active}.$2" 2>/dev/null || echo active ;;
  restart) echo "$2" >> "${calls}" ;;
esac
`,
);
chmodSync(join(base, "systemctl"), 0o755);

const status = { orch: 200, web: 200 };
const serve = (which) =>
  new Promise((resolve) => {
    const s = createServer((_req, res) => res.writeHead(status[which]).end("x"));
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
const [orch, web] = await Promise.all([serve("orch"), serve("web")]);

// Not spawnSync: the fake servers live in this process and must be able to answer while the look runs.
const urls = {
  PAI_WATCH_ORCH_URL: `http://127.0.0.1:${orch.address().port}/health`,
  PAI_WATCH_WEB_URL: `http://127.0.0.1:${web.address().port}/`,
};
const look = () =>
  new Promise((resolve) => {
    const child = spawn("bash", [WATCH], {
      env: { PATH: `${base}:${process.env.PATH}`, PAI_WATCH_STATE: join(base, "state"), ...urls },
    });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("close", () => resolve({ stdout }));
  });
const restarts = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : []);

try {
  await look();
  ok(restarts().length === 0, "both answer: nothing is started again");

  // The web server says it is older than its code (503), as serve.mjs does after a change to frame-boot.js.
  status.web = 503;
  await look();
  await look();
  ok(restarts().length === 0, "two failed looks are not enough");
  const third = await look();
  ok(restarts().join() === "pai-os-web.service", "the third failed look in a row starts that part again, and only that part");
  ok(/web did not answer 3 times/.test(third.stdout), "and says so in the log");

  await look();
  await look();
  ok(restarts().length === 1, "the count starts again after a restart");

  status.web = 200;
  await look();
  status.web = 503;
  await look();
  await look();
  ok(restarts().length === 1, "an answer in between clears the count");
  status.web = 200;
  await look();

  // A part that systemd is itself starting again is left alone, however long it takes.
  status.orch = 500;
  writeFileSync(`${active}.pai-os-orchestrator.service`, "activating\n");
  for (let i = 0; i < 5; i++) await look();
  ok(restarts().length === 1, "a part that is not running is systemd's business: no look is counted");
  rmSync(`${active}.pai-os-orchestrator.service`);
  for (let i = 0; i < 3; i++) await look();
  ok(
    restarts().join() === "pai-os-web.service,pai-os-orchestrator.service",
    "a running orchestrator that fails three looks is started again",
  );

  // Nothing listening at all (the process is there but its port is not).
  orch.close();
  await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 3; i++) await look();
  ok(restarts().length === 3, "a refused connection counts as a failed look");
} finally {
  orch.close();
  web.close();
  rmSync(base, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
