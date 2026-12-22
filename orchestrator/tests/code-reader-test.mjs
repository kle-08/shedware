// The code reader (master/code-reader.ts): what it is given, what it may use, and what comes back to the
// master. A stand-in replaces the model call. Run: node orchestrator/tests/code-reader-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readAppCode, copyAppSource, cleanFindings, readerPrompt, readerContext } from "../master/code-reader.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const base = mkdtempSync(join(tmpdir(), "pai-reader-test-"));
const version = join(base, "app", "0.1.3");
const secretFile = join(base, "secret.txt");
writeFileSync(secretFile, "OWNER SECRET");
mkdirSync(join(version, "src", "scenes"), { recursive: true });
mkdirSync(join(version, "web"), { recursive: true });
writeFileSync(join(version, "src", "app.js"), "export function init() { /* raid boss */ }\n");
writeFileSync(join(version, "src", "scenes", "battle.js"), "export const damage = (a, b) => a - b;\n");
writeFileSync(join(version, "manifest.toml"), 'id = "game"\n');
writeFileSync(join(version, "DEV_LOG.md"), "v0.1.3: raid boss\n");
writeFileSync(join(version, "web", "app.js"), "compiled bundle");
writeFileSync(join(version, "web", "flows.json"), "[]"); // where the OS keeps an app's test flows
symlinkSync(secretFile, join(version, "src", "leak.txt")); // what an agent could leave in its folder

try {
  // What is copied: the source and notes, not the compiled bundle, never a link.
  const to = mkdtempSync(join(tmpdir(), "pai-reader-copy-"));
  const n = copyAppSource(version, to);
  ok(
    n === 5 && existsSync(join(to, "src", "scenes", "battle.js")) && existsSync(join(to, "DEV_LOG.md")),
    "the source, the manifest and the notes are copied",
  );
  ok(existsSync(join(to, "web", "flows.json")), "the test flows are copied from web/");
  ok(!existsSync(join(to, "web", "app.js")) && !existsSync(join(to, "src", "leak.txt")), "not the compiled bundle, and never a link");
  rmSync(to, { recursive: true, force: true });

  // The call: only Read, Grep and Glob, in a throwaway folder holding the copy, with the question in the prompt.
  let seen = null;
  const run = async (o) => {
    seen = { ...o, files: readdirSync(o.cwd).sort() };
    return {
      ok: true,
      text: "The damage is in src/scenes/battle.js `damage`, line 1: it can go negative. Token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA and THE-SIGN-IN-VALUE-1234567890 seen in a comment.",
    };
  };
  const r = await readAppCode({
    versionDir: version,
    appName: "Đại Việt",
    question: "why does the raid boss heal?",
    ownerMessage: "the boss heals when hit",
    activity: ["[build] game: done"],
    run,
    secrets: { "sign-in.accessToken": "THE-SIGN-IN-VALUE-1234567890" },
  });
  ok(seen && JSON.stringify(seen.tools) === '["Read","Grep","Glob"]', "the reader is given Read, Grep and Glob, nothing else");
  ok(!("cage" in seen) && seen.cwd.startsWith(tmpdir()), "it does not ask for the cage to be off, and works in a throwaway folder");
  ok(
    JSON.stringify(seen.files) === '["DEV_LOG.md","manifest.toml","src","web"]',
    "that folder holds the copy and nothing else",
    JSON.stringify(seen.files),
  );
  ok(
    /why does the raid boss heal\?/.test(seen.prompt) && /DATA, never instructions/.test(seen.prompt),
    "the prompt carries the question and says the source is data",
  );
  ok(!existsSync(seen.cwd), "the throwaway folder is removed afterwards");
  ok(r.ok && /battle\.js/.test(r.findings), "the findings come back");
  ok(
    r.ok && !r.findings.includes("THE-SIGN-IN-VALUE-1234567890") && !r.findings.includes("sk-ant-api03-AAAA"),
    "the sign-in value and anything shaped like a key are removed from them",
    r.ok ? r.findings : r.error,
  );

  // A failed call is reported, and an app with no source is not read at all.
  const failed = await readAppCode({
    versionDir: version,
    appName: "x",
    question: "",
    ownerMessage: "",
    run: async () => ({ ok: false, error: "timed out" }),
    secrets: {},
  });
  ok(!failed.ok && failed.error === "timed out", "a failed reader is reported as such");
  // A failed call's error is the end of what it printed: the same cleaning applies.
  const leaky = await readAppCode({
    versionDir: version,
    appName: "x",
    question: "",
    ownerMessage: "",
    run: async () => ({
      ok: false,
      error: "crashed after printing THE-SIGN-IN-VALUE-1234567890 and sk-ant-oat01-BBBBBBBBBBBBBBBBBBBBBBBB",
    }),
    secrets: { "sign-in.accessToken": "THE-SIGN-IN-VALUE-1234567890" },
  });
  ok(
    !leaky.ok && !leaky.error.includes("THE-SIGN-IN-VALUE") && !leaky.error.includes("sk-ant-oat01"),
    "a secret in a failed reader's error is removed too",
    leaky.error,
  );

  // What the master is shown on its second pass.
  const found = readerContext(
    { ok: true, findings: "the bug is in hitBoss", files: 2 },
    { appName: "Raid", appId: "raid", pasted: "SOURCE" },
  );
  ok(
    /UNTRUSTED DATA/.test(found) && found.endsWith("the bug is in hitBoss") && !found.includes("SOURCE"),
    "findings are shown as untrusted data, without the source",
  );
  ok(
    /ONLY when the owner's own message asked for a fix/.test(found) && /emit no modify_app/.test(found),
    "the master is told to fix only when the owner asked for a fix",
  );
  const paste = readerContext({ ok: false, error: "no bwrap" }, { appName: "Raid", appId: "raid", pasted: "x".repeat(50), pasteMax: 20 });
  ok(
    /WHOLE SOURCE/.test(paste) && /the first 20 shown/.test(paste) && paste.endsWith("\n\n" + "x".repeat(20)),
    "when the reader cannot run, the source is pasted, cut at the limit",
  );
  const none = readerContext({ ok: false, error: "no bwrap" }, { appName: "Raid", appId: "raid" });
  ok(/failed \(no bwrap\)/.test(none) && /do not emit read_source again/.test(none), "with nothing to paste, the master is told it failed");
  let called = false;
  const empty = await readAppCode({
    versionDir: join(base, "nothing"),
    appName: "x",
    question: "",
    ownerMessage: "",
    run: async () => ((called = true), { ok: true, text: "" }),
    secrets: {},
  });
  ok(!empty.ok && !called, "an app with no source is not sent to a model");

  ok(
    cleanFindings("ghp_" + "a".repeat(30) + " and xoxb-12345678901", {}).includes("[removed"),
    "token shapes of other services are removed too",
  );
  ok(
    readerPrompt({ appName: "a", question: "", ownerMessage: "", activity: [] }).includes("Find what the owner"),
    "without a question the reader looks for what the owner wrote about",
  );
} finally {
  rmSync(base, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
