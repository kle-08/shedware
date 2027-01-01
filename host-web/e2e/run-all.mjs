// The shell's regression set: the browser scripts that ASSERT (the rest of this folder are screenshot tools
// and probes the build pipeline calls). Each starts its own throwaway orchestrator (iso.mjs) and web server,
// so they run one at a time. Needs Chrome.   usage: node host-web/e2e/run-all.mjs   (or: make shell-test)
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SET = [
  "reconcile-test",
  "data-refresh-test",
  "safe-url-test",
  "card-image-test",
  "serve-test",
  "bridge-guard-test",
  "graphics-pure-test",
  "app-drag-test",
  "file-thumb-test",
  "probe-guard-test",
  "connector-trial",
  "sw-test",
  "preview-smoke",
  "shell-tour",
  "pairing",
  "slow-boot",
  "workspace",
  "widget-board",
  "english-mode",
  "vault-ui",
  "design-pane-shot",
  "s5-recovery",
  "s5-redesign",
  "s5-skin",
  "view-app-test",
  "graphics-app-test",
  "graphics-physics-test",
  "graphics-picture-test",
  "graphics-model-test",
  "graphics-start-test",
  "app-icon-picture-test",
  "picture-model-test",
  "chat-model-test",
  "reminders-list-test",
  "trash-test",
  "connector-tools-card-test",
  "flow-run-test",
  "ime-input-test",
  "shot-look-test",
  "app-icon-test",
  "skin-gate-test",
  "bundled-skins-test",
  "starter-apps",
  "light-mode-test",
  "first-open",
  "phone-settings",
  "voice-input",
  "chat-button",
  "say-cut",
  "edge-resize",
  "window-actions",
  "browser-window",
  "browser-pace",
  "browser-keyboard",
  "browser-slider",
  "browser-new-tab",
  "model-notice",
];
/** Asserting scripts that do not pass today and were not written off yet (AUDIT.md B39). */
// shell-smoke drives the mock master with Vietnamese requests and opens an app installed on the machine it runs
// on, which a test box must not borrow. What only it checks: an app opened in a tile, and windows staying clear
// of the chat panel. (view-smoke and test.mjs were replaced by view-app-test, on the box's own fixture app.)
const STALE = ["shell-smoke"];

const runOne = (name) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [join(HERE, name + ".mjs")], { cwd: HERE, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), 180000);
    p.on("close", (code) => {
      clearTimeout(timer);
      const lines = out
        .trim()
        .split("\n")
        .filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l));
      const summary = (lines.reverse().find((l) => /passed|"ok"/.test(l)) || lines[0] || "").trim().slice(0, 70);
      resolve({ name, ok: code === 0, ms: Date.now() - t0, summary, out });
    });
  });

if (process.argv.includes("--list")) {
  console.log(`run (${SET.length}): ${SET.join(" ")}\nstale (${STALE.length}): ${STALE.join(" ")}`);
  process.exit(0);
}
const results = [];
for (const name of SET) {
  const r = await runOne(name);
  results.push(r);
  console.log(`${r.ok ? "ok  " : "FAIL"}  ${name.padEnd(18)} ${String(Math.round(r.ms / 1000)).padStart(3)} s  ${r.summary}`);
}
const failed = results.filter((r) => !r.ok);
for (const r of failed)
  console.log(
    `\n──── ${r.name} ────\n${r.out
      .trim()
      .split("\n")
      .filter((l) => /FAIL|Error/.test(l))
      .slice(0, 20)
      .join("\n")}`,
  );
console.log(`\n${results.length - failed.length}/${results.length} shell scripts passed`);
process.exit(failed.length ? 1 : 0);
