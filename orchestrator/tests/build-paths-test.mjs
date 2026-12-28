// The three build-path defects of AUDIT.md B5/B6/B7, with the mock builder (no agent, no network):
//   B5 — a preview never stays on the shell once its build is rejected, failed or forgotten;
//   B6 — the game path runs the same first-pass checks as every other build;
//   B7 — a self-repair is built like a modify of that app, cannot gain permissions, and is one build at a time.
import { TEST_REGISTRY, TEST_WEB_APPS, cleanupTestDirs } from "./test-env.mjs"; // FIRST: redirect build outputs to temp
import { ensureKeys } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromRequest, specFromReport, mockBuilder } from "../build/builder.mjs";
import { heal, buildSignPublish, buildWithFeedback, finalizeApproval, latestSource } from "../build/pipeline.mjs";
import { snapshotInstall, restoreInstall, dropSnapshot, rollbackOrphanPreviews } from "../build/publish.ts";
import { createBuildFlow } from "../build/flow.ts";
import { createBuildControl } from "../build/build-control.mjs";
import { generateKeyPairSync, createPrivateKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let pass = 0,
  fail = 0;
const check = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

ensureKeys();
const device = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const deviceSign = (msg) => {
  const ts = Date.now();
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), createPrivateKey(device.privateKey)).toString("base64")}`;
};
const dbPath = join(tmpdir(), `pai-paths-${process.pid}.db`);
const db = openDb(dbPath);
// The card tier is the one whose mock builder honours the spec's flags (see heal-test.mjs).
const cards = (spec) => ({ ...spec, tier: "cards", view: false, template: "app-template" });
const ctx = {
  db,
  specFromRequest: (...a) => cards(specFromRequest(...a)),
  specFromReport: (...a) => cards(specFromReport(...a)),
  pending: new Map(),
};
const installDir = (id) => join(TEST_WEB_APPS, id);
const fakeInstall = (id, text) => {
  mkdirSync(installDir(id), { recursive: true });
  writeFileSync(join(installDir(id), "app.js"), text);
};
const installed = (id) => (existsSync(join(installDir(id), "app.js")) ? readFileSync(join(installDir(id), "app.js"), "utf8") : null);

try {
  // ── B5: the snapshot helpers ──
  let snap = snapshotInstall("new-app");
  fakeInstall("new-app", "preview");
  restoreInstall(snap);
  check("a preview of a NEW app is removed when it is taken back", !existsSync(installDir("new-app")));
  dropSnapshot(snap);
  check("the snapshot's marker is gone once it is settled", !existsSync(snap.marker));

  fakeInstall("old-app", "published");
  snap = snapshotInstall("old-app");
  fakeInstall("old-app", "preview");
  restoreInstall(snap);
  check("a preview over an installed app puts the installed version back", installed("old-app") === "published");
  dropSnapshot(snap);

  // A preview that outlived its process is rolled back at start. No waiting request holds one any more (a
  // game used to wait at a try-out step with its preview installed).
  const orphan = snapshotInstall("orphan-app");
  fakeInstall("orphan-app", "preview");
  const rolled = rollbackOrphanPreviews();
  check(
    "start-up rolls back a preview left on the shell",
    rolled.join() === "orphan-app" && !existsSync(installDir("orphan-app")) && !existsSync(orphan.marker),
  );

  // ── B5: a request stored by a version that still had the try-out step (a preview installed while it
  // waited) is still finished properly: rejecting it takes the preview back ──
  fakeInstall("held-app", "published");
  const held = snapshotInstall("held-app");
  fakeInstall("held-app", "preview");
  ctx.pending.set(71, { kind: "checkpoint", spec: { id: "held-app" }, bundleHash: "h71", snap: held });
  const bad = finalizeApproval(ctx, 71, { decision: "reject", signature: "0.AAAA" }, device.publicKey);
  check("a rejection with a bad signature changes nothing", !bad.ok && installed("held-app") === "preview" && ctx.pending.has(71));
  const rej = finalizeApproval(ctx, 71, { decision: "reject", signature: deviceSign("71:h71:reject") }, device.publicKey);
  check(
    "rejecting such a request puts the previous version back",
    !rej.ok && installed("held-app") === "published" && !ctx.pending.has(71) && !existsSync(held.marker),
    rej.error,
  );
  const fresh = snapshotInstall("fresh-game");
  fakeInstall("fresh-game", "preview");
  ctx.pending.set(72, { kind: "checkpoint", spec: { id: "fresh-game" }, bundleHash: "h72", snap: fresh });
  finalizeApproval(ctx, 72, { decision: "reject", signature: deviceSign("72:h72:reject") }, device.publicKey);
  check("…and for a NEW game leaves nothing installed", !existsSync(installDir("fresh-game")));

  // ── B6: the game path runs the first-pass checks ──
  // A builder that is "an agent" (not the mock, so the scope check applies) and plants a build script.
  const planting = (spec, worktree, repo) => {
    mockBuilder(spec, worktree, repo);
    writeFileSync(join(worktree, "build.rs"), "fn main() {}\n");
  };
  const game = cards(specFromRequest({ kind: "create_app", text: "Danh sách thử", name: "thu-game" }, undefined));
  const scoped = await buildWithFeedback(ctx, game, planting, { rounds: 0 });
  check(
    "game path: a file outside the allowed set fails the build",
    scoped.ok === false && /build\.rs/.test(scoped.error || ""),
    scoped.error,
  );
  check("game path: a failed build leaves no preview installed", !existsSync(installDir(game.id)));

  // A modify that changes nothing is reported as no change, not shown as a new preview.
  const base = cards(specFromRequest({ kind: "create_app", text: "Danh sách gốc", name: "goc" }, undefined));
  const inst = await buildSignPublish(ctx, base, mockBuilder, "owner");
  check("fixture app installed", inst.ok, inst.error || "");
  const before = readFileSync(join(installDir(base.id), "SHA256SUMS"), "utf8");
  const prev = db.latestVersion(base.id);
  const same = cards(specFromRequest({ kind: "modify_app", app_id: base.id, text: "nothing really" }, prev));
  same.title = base.title;
  same.seedSrc = latestSource(base.id, prev);
  const noop = await buildWithFeedback(ctx, same, mockBuilder, { rounds: 0 });
  check(
    "game path: a modify that changes nothing is reported as no change",
    noop.ok === false && noop.noChange === true,
    JSON.stringify(noop).slice(0, 120),
  );
  check("game path: …and the installed version is untouched", readFileSync(join(installDir(base.id), "SHA256SUMS"), "utf8") === before);

  // A build that dies AFTER its preview went on the shell takes the preview back.
  const dying = cards(specFromRequest({ kind: "create_app", text: "Danh sách chết", name: "chet" }, undefined));
  let threw = false;
  await buildWithFeedback(ctx, dying, mockBuilder, {
    rounds: 0,
    onProgress: (p) => {
      if (p.phase === "review") throw new Error("boom after the preview");
    },
  }).catch(() => (threw = true));
  check("game path: a build that throws after installing its preview leaves nothing installed", threw && !existsSync(installDir(dying.id)));

  // A game build that PASSES hands back a bundle and nothing else: no preview stays on the shell and no
  // worktree is kept for a try-out step. What happens next is the caller's, as for any app.
  const passing = cards(specFromRequest({ kind: "create_app", text: "Danh sách qua", name: "qua" }, undefined));
  const passed = await buildWithFeedback(ctx, passing, mockBuilder, { rounds: 0 });
  check(
    "game path: a build that passes returns its bundle and leaves no preview installed",
    passed.ok === true &&
      existsSync(passed.bundleDir) &&
      !existsSync(installDir(passing.id)) &&
      !("worktree" in passed) &&
      !("snap" in passed),
    JSON.stringify(passed).slice(0, 160),
  );
  // The whole pipeline, for a new game: it ends installed or waiting for an ordinary approval — never at a
  // try-out step ("awaiting_feedback" with a refine box, which was a second chat).
  {
    const { process_ } = await import("../build/pipeline.mjs");
    process.env.PAI_POLISH_ROUNDS = "0";
    const rid = db.enqueue("create_app", "a small game: catch the falling stars", null);
    const res = await process_(ctx, { ...db.getRequest(rid), name: "sao-roi", surface: "canvas" }, mockBuilder);
    delete process.env.PAI_POLISH_ROUNDS;
    const waiting = ctx.pending.get(rid);
    check(
      "a new game ends like any app: installed, or waiting for an ordinary approval",
      res.spec?.canvas === true &&
        (res.status === "published" ||
          (res.status === "awaiting_approval" && waiting && !waiting.kind && !waiting.snap && !waiting.worktree)),
      `${res.status} ${res.error || ""}`,
    );
    check("…with no preview on the shell while an approval waits", res.status === "published" || !existsSync(installDir("sao-roi")));
  }

  // A later round of the agent may replace manifest.toml with a link. The orchestrator reads that file and, for
  // an app that had a schedule, appends the declaration to it, outside the cage: it used to follow the link and
  // append to whatever it pointed at. The later round is played here by the design round's reprompt.
  {
    const { buildVerify } = await import("../build/pipeline.mjs");
    const { symlinkSync, copyFileSync } = await import("node:fs");
    const dir = join(tmpdir(), `pai-link-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    const ownerFile = join(dir, "owner-file.txt");
    const prevDir = join(dir, "prev", "0.1.0");
    mkdirSync(join(prevDir, "src"), { recursive: true });
    writeFileSync(ownerFile, "OWNER\n");
    copyFileSync(new URL("../../template/app-template/src/lib.rs", import.meta.url), join(prevDir, "src", "lib.rs"));
    writeFileSync(
      join(prevDir, "manifest.toml"),
      'id = "linky"\nversion = "0.1.0"\ntier = "cards"\n[capabilities]\nstorage = "own"\n[capabilities.schedule]\nevery = "1h"\n',
    );
    const spec = {
      ...cards(specFromRequest({ kind: "create_app", text: "a list", name: "linky" }, undefined)),
      isModify: true,
      seedSrc: join(prevDir, "src", "lib.rs"),
    };
    const asAgent = (s, wt, repo) => mockBuilder(s, wt, repo); // not THE mock: the build treats it as an agent
    let linked = 0;
    const r = await buildVerify(spec, asAgent, {
      maxRounds: 3,
      design: async () => ({ ok: true, good: false, issues: ["nicer"] }),
      reprompt: async (worktree) => {
        rmSync(join(worktree, "manifest.toml"));
        symlinkSync(ownerFile, join(worktree, "manifest.toml"));
        linked++;
      },
    });
    check(
      "a manifest the agent turned into a link is refused, and nothing is written through it",
      linked === 1 && readFileSync(ownerFile, "utf8") === "OWNER\n" && r.ok === false && /link/.test(String(r.error)),
      `${r.ok} ${r.error || ""} | owner file: ${JSON.stringify(readFileSync(ownerFile, "utf8"))}`,
    );
    rmSync(dir, { recursive: true, force: true });
  }

  // ── B14: an app that uses bucket / player (and connector, context, location) is really fuzzed ──
  {
    const { buildVerify, fuzz } = await import("../build/pipeline.mjs");
    const { FUZZ_FAILS } = await import("../build/toolchain.ts");
    check(
      "an app that cannot be instantiated fails the fuzz gate",
      ["missing_import", "instantiation_error", "limit_error", "trap", "schema_error"].every((f) => FUZZ_FAILS.has(f)),
    );
    // The audio-library template imports `bucket` and `player`. Built as it is (the builder changes nothing).
    // Building a template untouched is what the no-change guard refuses, so it is off for these two builds.
    process.env.PAI_NOOP_GUARD = "off";
    const audio = {
      ...specFromRequest({ kind: "create_app", text: "audio", name: "audio-fixture" }, undefined),
      template: "audio-library",
      runtime: "rust",
    };
    const asIs = () => {};
    const built = await buildVerify(audio, asIs, { maxRounds: 1 });
    check("a bucket + player app builds and passes the gates", built.ok === true, String(built.error || "").slice(0, 200));
    if (built.ok) {
      const fz = await fuzz(built.bundleDir, 30);
      check(
        "…and the fuzzer really ran it (no missing import)",
        fz.ok && !(fz.faults || []).includes("missing_import"),
        JSON.stringify(fz.faults),
      );
    }
    // An app written in JavaScript: packaged for the app runtime, and checked before install by running it.
    const jsApp = {
      ...specFromRequest({ kind: "create_app", text: "js", name: "js-fixture" }, undefined),
      template: "js-template",
      runtime: "js",
    };
    const jsBuilt = await buildVerify(jsApp, asIs, { maxRounds: 1 });
    check("a JS app builds and is really fuzzed", jsBuilt.ok === true, String(jsBuilt.error || "").slice(0, 200));
    if (jsBuilt.ok) {
      // Packaged for the JS runtime (runtime/js-engine): the loader with the app's source, and the small engine.
      const web = join(jsBuilt.bundleDir, "web");
      const files = readdirSync(web).sort();
      const bytes = files.reduce((n, f) => n + statSync(join(web, f)).size, 0);
      check(
        "…as a package for the JS runtime: the loader and the small engine, under 1 MB, no engine of its own",
        files.includes("app.js") &&
          files.includes("quickjs.wasm") &&
          !files.some((f) => /^app\.core/.test(f)) &&
          bytes < 1024 * 1024 &&
          !existsSync(join(jsBuilt.bundleDir, "app.wasm")),
        `${files.join(",")} ${bytes} bytes`,
      );
      check("…with its source kept beside it for the next edit", existsSync(join(jsBuilt.bundleDir, "src", "app.js")));
    }
    // A source that does not parse never reaches the gates: the build says why, naming the line.
    const broken = {
      ...specFromRequest({ kind: "create_app", text: "js", name: "js-broken" }, undefined),
      template: "js-template",
      runtime: "js",
    };
    const breakIt = async (_spec, worktree) => writeFileSync(join(worktree, "src", "app.js"), "export function onEvent() { let x = ; }\n");
    const brokenBuilt = await buildVerify(broken, breakIt, { maxRounds: 1 });
    check(
      "a JS app whose source does not parse fails the build with the syntax error",
      brokenBuilt.ok === false && /SyntaxError/.test(String(brokenBuilt.error)),
      String(brokenBuilt.error || "").slice(0, 160),
    );
    delete process.env.PAI_NOOP_GUARD;

    // net::request — a compiled app sends a POST with its own header and a body, and shows the answer.
    // Built for real (the contract's new function through the packager, the import check and the pre-install check),
    // then run headless: the request the app made is what the driver saw.
    const booker = {
      ...specFromRequest({ kind: "create_app", text: "booker", name: "booker-fixture" }, undefined),
      template: "js-template",
      runtime: "js",
    };
    const writeBooker = async (_spec, worktree) => {
      writeFileSync(
        join(worktree, "src", "app.js"),
        [
          "import { present } from 'pai:os/view@0.1.0';",
          "import { request } from 'pai:os/net@0.1.0';",
          "let shown = 'idle';",
          "const render = () => present(JSON.stringify({ style: '', root: { t: 'div', txt: shown } }));",
          "export function init() {",
          "  request(JSON.stringify({ method: 'POST', url: 'https://api.example.com/orders', headers: { 'Example-Version': 'v2' }, body: JSON.stringify({ seat: '12A' }) }));",
          "  render();",
          "}",
          "export function onEvent(j) { let e; try { e = JSON.parse(j); } catch { return; } if (e.source === 'net') { shown = e.error ? 'failed: ' + e.error : 'booked ' + e.status + ' ' + e.body; } render(); }",
          "",
        ].join("\n"),
      );
      const mf = join(worktree, "manifest.toml");
      writeFileSync(mf, readFileSync(mf, "utf8").trimEnd() + '\n\n[capabilities.net]\nhosts = ["api.example.com"]\nwrite = true\n');
    };
    const bk = await buildVerify(booker, writeBooker, { maxRounds: 1 });
    check("an app that calls net::request builds and passes the gates", bk.ok === true, String(bk.error || "").slice(0, 300));
    check("…and its manifest grants sending", booker.capabilities?.net?.write === true, JSON.stringify(booker.capabilities?.net));
    if (bk.ok) {
      const { runPlaytest } = await import("../runtime/playtest.mjs");
      const pt = await runPlaytest({
        webDir: join(bk.bundleDir, "web"),
        caps: booker.capabilities,
        script: [{ expectText: "booked 201" }],
        mocks: { net: [{ match: "api.example.com/orders", status: 201, body: "ORDER-7" }] },
        timeoutMs: 20000,
      });
      check(
        "…and run headless, its request reaches the driver and the answer reaches the app",
        pt.ok === true && (pt.netCalls || []).includes("https://api.example.com/orders"),
        JSON.stringify({ ok: pt.ok, panic: pt.panic, calls: pt.netCalls, steps: (pt.steps || []).map((x) => x.detail) }).slice(0, 300),
      );
    }
  }

  // ── B22: what is hard-coded for Rust also works for a JS app ──
  {
    const { tickEnabledOf } = await import("../build/probes.ts");
    const { playtestFixInstruction } = await import("../build/fix-prompts.ts");
    const { snapshotSource, checkDiffScope, hardViolations } = await import("../build/diff-scope.mjs");
    const { sourceFileOf } = await import("../build/bundle.ts");
    const jsDir = join(tmpdir(), `pai-jsapp-${process.pid}`);
    mkdirSync(join(jsDir, "src"), { recursive: true });
    writeFileSync(join(jsDir, "manifest.toml"), 'id = "j"\nlang = "js"\n');
    writeFileSync(
      join(jsDir, "src", "app.js"),
      "export const onEvent = (e) => { if (e.source === 'timer' && e.event === 'tick') render(); };\n",
    );
    check("a JS app that consumes the timer tick is detected", tickEnabledOf(jsDir) === true);
    const fixJs = playtestFixInstruction([{ name: "f", reason: "r", trace: [] }], "js");
    const fixRs = playtestFixInstruction([{ name: "f", reason: "r", trace: [] }]);
    check(
      "a JS app's fix prompt names src/app.js, a Rust app's src/lib.rs",
      fixJs.includes("src/app.js") && !fixJs.includes("src/lib.rs") && fixRs.includes("src/lib.rs"),
    );
    check(
      "sourceFileOf follows the runtime",
      sourceFileOf({ runtime: "js" }) === "src/app.js" &&
        sourceFileOf({ runtime: "rust" }) === "src/lib.rs" &&
        sourceFileOf({}) === "src/lib.rs",
    );
    const baseSnap = snapshotSource(jsDir);
    rmSync(join(jsDir, "src", "app.js"));
    const gone = hardViolations(checkDiffScope(jsDir, baseSnap, { isModify: true }).violations);
    check("deleting a JS app's source is a hard violation", gone.length > 0, JSON.stringify(gone).slice(0, 120));
    rmSync(jsDir, { recursive: true, force: true });
  }

  // ── B23: a modify that only redraws the icon is a change ──
  {
    const { buildVerify } = await import("../build/pipeline.mjs");
    const prevRow = db.latestVersion(base.id);
    const iconOnly = cards(specFromRequest({ kind: "modify_app", app_id: base.id, text: "new icon" }, prevRow));
    iconOnly.title = base.title;
    iconOnly.seedSrc = latestSource(base.id, prevRow);
    const drawIcon = (spec, worktree, repo) => {
      mockBuilder(spec, worktree, repo);
      writeFileSync(
        join(worktree, "icon.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>',
      );
    };
    const r = await buildVerify(iconOnly, drawIcon, { maxRounds: 1 });
    check("an icon-only modify is built, not reported as no change", r.ok === true && !r.noChange, JSON.stringify(r).slice(0, 140));
  }

  // ── B17: no verdict is not "good" ──
  {
    const { parseVerdict } = await import("../build/improver.mjs");
    check("review: a failed call is no verdict", parseVerdict({ ok: false, error: "timeout" }) === null && parseVerdict(null) === null);
    check(
      "review: an answer without a verdict is no verdict",
      parseVerdict({ ok: true, text: "I could not open the image." }) === null &&
        parseVerdict({ ok: true, text: '{"issues":[]}' }) === null,
    );
    const good = parseVerdict({ ok: true, text: 'Sure: {"good": true, "issues": []}' });
    const bad = parseVerdict({ ok: true, text: '{"good": false, "issues": ["no empty state"]}' });
    check("review: a real verdict is read either way", good.good === true && bad.good === false && bad.issues[0] === "no empty state");
    const { visionCritique } = await import("../build/skin-builder.mjs");
    const none = await visionCritique(join(tmpdir(), "no-such-shot.png"), "glass");
    check("skin review: no screenshot is reported as not looked at", none.unchecked === true && none.issues.length === 0);
  }

  // ── B7: a self-repair is built like a modify of that app ──
  const row = (caps, extra = {}) => ({ app_id: "x", name: "X", version: "0.1.3", caps: JSON.stringify(caps), ...extra });
  const js = specFromReport({ app_id: "x", error: "boom" }, row({ runtime: "js" }));
  check(
    "repair of a JS app is a JS build",
    js.runtime === "js" && js.template === "js-template" && js.isModify,
    `${js.runtime} ${js.template}`,
  );
  const rs = specFromReport({ app_id: "x", error: "boom" }, row({}));
  check("repair of a Rust view app stays Rust", rs.runtime === "rust" && rs.template === "view-template");
  // ── the language of a NEW app or widget: JavaScript unless the owner asks for Rust; a game is always Rust ──
  {
    const { specFromRequest } = await import("../build/spec.ts");
    const was = process.env.PAI_VIEW_RUNTIME;
    const wasWidget = process.env.PAI_WIDGET_RUNTIME;
    const fresh = (surface) => specFromRequest({ kind: "create_app", text: "a notes app", name: "Notes", surface }, null);
    delete process.env.PAI_VIEW_RUNTIME;
    delete process.env.PAI_WIDGET_RUNTIME;
    const def = fresh("view");
    check(
      "a new view app is JavaScript by default",
      def.runtime === "js" && def.template === "js-template",
      `${def.runtime} ${def.template}`,
    );
    const jw = fresh("widget");
    check(
      "a new widget is JavaScript by default too",
      jw.runtime === "js" && jw.template === "js-template" && jw.widget === true,
      `${jw.runtime} ${jw.template}`,
    );
    check("a new game is Rust whatever the defaults", fresh("canvas").runtime === "rust");
    check(
      "editing a Rust app keeps it Rust under the JS default",
      specFromRequest({ kind: "modify_app", app_id: "x", text: "y" }, row({})).runtime === "rust",
    );
    process.env.PAI_WIDGET_RUNTIME = "rust";
    check(
      "PAI_WIDGET_RUNTIME=rust builds a new widget in Rust",
      fresh("widget").runtime === "rust" && fresh("widget").template === "view-template",
    );
    check("…and leaves a new view app JavaScript", fresh("view").runtime === "js");
    delete process.env.PAI_WIDGET_RUNTIME;
    process.env.PAI_VIEW_RUNTIME = "rust";
    check(
      "PAI_VIEW_RUNTIME=rust builds a new view app in Rust",
      fresh("view").runtime === "rust" && fresh("view").template === "view-template",
    );
    if (was === undefined) delete process.env.PAI_VIEW_RUNTIME;
    else process.env.PAI_VIEW_RUNTIME = was;
    // The JS prompt must say what a widget is.
    const { jsAuthoringPrompt } = await import("../prompts/build/prompts.ts");
    const jp = jsAuthoringPrompt(jw);
    check(
      "the JavaScript prompt tells a widget its tile, the env event and the timer tick",
      jp.includes("THIS IS A WIDGET") && jp.includes('{source:"env","widget":<bool>}') && jp.includes('"source":"timer"'),
    );
    if (wasWidget === undefined) delete process.env.PAI_WIDGET_RUNTIME;
    else process.env.PAI_WIDGET_RUNTIME = wasWidget;
  }
  const cv = specFromReport({ app_id: "x", error: "boom" }, row({ canvas: true }));
  check("repair of a game uses the game template", cv.canvas && cv.template === "canvas-template");
  check("repair keeps the app's name and bumps the version", js.title === "X" && js.version === "0.1.4" && js.buggy === false);
  const wd = specFromReport({ app_id: "x", error: "boom" }, row({}), { prevWidget: true, prevWidgetSize: "tall" });
  check(
    "repair of a widget stays a widget of the same size",
    wd.widget === true && wd.widgetSize === "tall",
    `${wd.widget} ${wd.widgetSize}`,
  );

  // A version above every one on disk (after a revert the DB's latest is an older number).
  mkdirSync(join(TEST_REGISTRY, base.id, "0.1.5"), { recursive: true });
  const h = await heal(
    { ...ctx, specFromReport: (...a) => ({ ...cards(specFromReport(...a)), quantity: true }) },
    { app_id: base.id, error: "trap A" },
    mockBuilder,
  );
  check(
    "repair never reuses a version that exists on disk",
    h.status === "healed" && h.version === "0.1.6",
    `${h.status} ${h.version || h.error}`,
  );

  // A "repair" that gains a permission is not installed.
  const at = db.latestVersion(base.id).version;
  const g = await heal(
    { ...ctx, specFromReport: (...a) => ({ ...cards(specFromReport(...a)), notify: true }) },
    { app_id: base.id, error: "trap B" },
    mockBuilder,
  );
  check(
    "repair that asks for a new permission is refused",
    g.status === "failed" && /permission/.test(g.error || "") && /notify/.test(g.error || "") && db.latestVersion(base.id).version === at,
    `${g.status} ${g.error || ""}`,
  );

  // One build per app at a time, and in the ledger.
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = async (spec, worktree, repo) => {
    await gate;
    mockBuilder(spec, worktree, repo);
  };
  const inflight = new Set();
  const builds = createBuildControl();
  const flow = createBuildFlow({
    db,
    ctx: { ...ctx, specFromReport: (...a) => ({ ...cards(specFromReport(...a)), quantity: false }) },
    builder: slow,
    useAgent: true, // `slow` stands in for a real agent: with the stand-in builder there is no self-repair at all
    inflight,
    builds,
    entities: {},
    broadcast: () => {},
    logActivity: () => {},
    sayDone: () => {},
    notifyOwner: () => {},
    tx: (k) => k,
  });
  const first = flow.healApp({ app_id: base.id, error: "trap C" });
  await new Promise((r) => setTimeout(r, 50));
  check("a repair is in the build ledger while it runs", builds.list().some((b) => b.id === base.id) && inflight.has(base.id));
  const second = await flow.healApp({ app_id: base.id, error: "trap C" });
  check("a second repair of the same app while one runs is turned away", second.status === "busy", second.status);
  release();
  const done = await first;
  check(
    "…and the first one finishes and leaves the ledger",
    ["healed", "failed"].includes(done.status) && !inflight.has(base.id) && !builds.list().length,
    done.status + " " + (done.error || ""),
  );

  // ── a create where the agent wrote nothing: not built, not installed; and what it was told about data ──
  {
    let told = null,
      toldLang = null;
    const idle = async (spec) => {
      told = spec.dataTypes; // changes nothing: the worktree stays the starter template
      toldLang = spec.lang;
    };
    const rows = { topic: { name: "Rust", repo: "rust-lang/rust", addedAt: 5 }, note: { text: "x" } };
    const flow2 = createBuildFlow({
      db,
      ctx: { ...ctx, lang: () => "en" },
      builder: idle,
      inflight: new Set(),
      builds: createBuildControl(),
      entities: {
        allTypes: () => [{ name: "note", json_schema: {} }],
        activeTypeCounts: () => [
          { type: "note", count: 1 },
          { type: "topic", count: 2 },
          { type: "utterance", count: 9 },
        ],
        query: ({ filter }) => ({ items: rows[filter.type] ? [{ data: rows[filter.type] }] : [] }),
      },
      broadcast: () => {},
      logActivity: () => {},
      sayDone: () => {},
      notifyOwner: () => {},
      tx: (k) => k,
    });
    const r = await flow2.handleRequest({ kind: "create_app", text: "a headlines widget", name: "untouched-starter" });
    check(
      "a create where the agent wrote nothing is reported as no change (it used to ship the starter template)",
      r.status === "no_change" && !db.latestVersion("untouched-starter") && installed("untouched-starter") === null,
      r.status + " " + (r.error || ""),
    );
    check(
      "the build is told about a type that has data but was never registered: its fields, not its content",
      /"topic" — fields: name \(string\), repo \(string\), addedAt \(number\)/.test(told || "") && !/rust-lang/.test(told || ""),
      String(told).slice(0, 200),
    );
    check("…and still not about the OS's own types", !/utterance/.test(told || ""));
    check(
      "…nor about the owner's memory type, of which a row used to be the sample",
      !/"note"/.test(told || ""),
      String(told).slice(0, 120),
    );

    // One build per app at a time: a repair the OS starts and a change the owner asks for must not overlap.
    let active = 0,
      most = 0;
    const busy = async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 120));
      active--;
    };
    const flow3 = createBuildFlow({
      db,
      ctx,
      builder: busy,
      inflight: new Set(),
      builds: createBuildControl(),
      entities: {},
      broadcast: () => {},
      logActivity: () => {},
      sayDone: () => {},
      notifyOwner: () => {},
      tx: (k) => k,
    });
    await Promise.all([
      flow3.handleRequest({ kind: "modify_app", app_id: base.id, text: "one change" }),
      flow3.handleRequest({ kind: "modify_app", app_id: base.id, text: "another change", internal: true }),
      flow3.handleRequest({ kind: "modify_app", app_id: base.id, text: "a third" }),
    ]);
    check("three builds of ONE app asked for at once run one after the other", most === 1, `${most} at the same time`);

    // The design review of a NEW app runs INSIDE its build, on the preview, before anything is published or put
    // up for approval — and never after. (It ran after the owner's approval and replaced the app they had
    // just accepted: first VM install.)
    {
      const calls = [];
      const agent = (spec, worktree, repo) => mockBuilder(spec, worktree, repo); // a builder that is not the mock itself
      const ctxD = {
        ...ctx,
        designReview: async (id) => {
          calls.push({ what: "review", preview: existsSync(installDir(id)), published: !!db.latestVersion(id) });
          return {
            ok: true,
            good: false,
            issues: ["The empty state has no icon. Add one."],
            theme: { bg: "#eef3fb", accent: "#0067C0", light: true },
          };
        },
        reprompt: async (worktree, text) => void calls.push({ what: "notes", text }),
      };
      const said = [];
      const flowD = createBuildFlow({
        db,
        ctx: ctxD,
        useAgent: true,
        builder: agent,
        inflight: new Set(),
        builds: createBuildControl(),
        entities: { workspaces: () => [] },
        broadcast: () => {},
        logActivity: () => {},
        sayDone: (t) => said.push(t),
        notifyOwner: () => {},
        statusText: (s) => s,
        tx: (k) => k,
        flowCheck: async () => ({ bad: false, ran: 0, failures: [] }),
      });
      const made = await flowD.handleRequest({ kind: "create_app", text: "a tally of laps", name: "lap tally" });
      const reviews = calls.filter((c) => c.what === "review"),
        notes = calls.filter((c) => c.what === "notes");
      check(
        "a new app's design is reviewed once, during its build",
        reviews.length === 1 && ["published", "awaiting_approval"].includes(made.status),
        `${reviews.length} reviews, ${made.status} ${made.error || ""}`,
      );
      check(
        "…on its installed preview, before any version is published or put up for approval",
        reviews[0]?.preview === true && reviews[0]?.published === false,
        JSON.stringify(reviews[0]),
      );
      check(
        "…and the builder gets the notes, with the rule to keep the OS's colours",
        notes.length === 1 && notes[0].text.includes("The empty state has no icon") && notes[0].text.includes("var(--accent)"),
        `${notes.length} rounds`,
      );
      const before = calls.length;
      await flowD.verifyAndReport(made.spec, made.spec.id, "lap tally");
      check(
        "after the install nothing reviews or restyles it again",
        calls.length === before && said.includes("done.created"),
        said.join(","),
      );
      await flowD.handleRequest({ kind: "modify_app", app_id: base.id, text: "add a reset button" });
      check("a change to an app gets no design review", calls.length === before, `${calls.length - before} more calls`);
    }

    // …and one round of post-install checks per app at a time: two rounds side by side each found the same
    // failing flow and each started its own repair (first VM install).
    {
      let on = 0,
        top = 0,
        repairs = 0;
      const flowV = createBuildFlow({
        db,
        ctx,
        useAgent: true,
        builder: async () => void repairs++,
        inflight: new Set(),
        builds: createBuildControl(),
        entities: { workspaces: () => [] },
        broadcast: () => {},
        logActivity: () => {},
        sayDone: () => {},
        notifyOwner: () => {},
        statusText: (s) => s,
        tx: (k) => k,
        // A flow that fails until the app has been repaired once — judged on what is installed when the check starts.
        flowCheck: async () => {
          const bad = repairs === 0;
          on++;
          top = Math.max(top, on);
          await new Promise((r) => setTimeout(r, 120));
          on--;
          return bad ? { bad: true, ran: 1, failures: [{ name: "f", reason: "r" }] } : { bad: false, ran: 1, failures: [] };
        },
      });
      const spec = { id: base.id, isModify: true };
      await Promise.all([flowV.verifyAndReport(spec, base.id, "A"), flowV.verifyAndReport(spec, base.id, "A")]);
      check("two rounds of checks of ONE app run one after the other", top === 1, `${top} at the same time`);
      check("…so one failing flow starts one repair, not one per round", repairs === 1, `${repairs} repairs`);
    }

    // A flow that could not run (the shell or the app never came up on a busy server) is not the app's fault: no
    // repair, and the log says it was not checked rather than "OK" (anh-hung-dai-viet, 2026-12-28: a repair
    // renamed a tab that worked).
    {
      let repairs = 0;
      const logged = [];
      const flowU = createBuildFlow({
        db,
        ctx,
        useAgent: true,
        builder: async () => void repairs++,
        inflight: new Set(),
        builds: createBuildControl(),
        entities: { workspaces: () => [] },
        broadcast: () => {},
        logActivity: (_kind, text) => logged.push(text),
        sayDone: () => {},
        notifyOwner: () => {},
        statusText: (s) => s,
        tx: (k) => k,
        flowCheck: async () => ({
          bad: false,
          ran: 2,
          failures: [],
          unchecked: [{ name: "opens a tab", reason: "the app showed nothing in 30 s" }],
        }),
      });
      await flowU.verifyAndReport({ id: base.id, isModify: true }, base.id, "A");
      check("a flow that could not run starts no repair", repairs === 0, `${repairs} repairs`);
      check("…and is logged as not checked, not as OK", logged.includes("flow.unchecked") && !logged.includes("flow.ok"), logged.join(","));
    }

    // The verdict on a flow from its runs: a failure is believed only when the app failed twice, and runs that
    // could not start count for nothing.
    {
      const { judgeFlowRuns } = await import("../build/probes.ts");
      const pass = { ok: true },
        step = { ok: false, steps: [{ step: '{"click":"Save"}', ok: false, detail: "no element shows this text" }] },
        unready = { ok: false, unready: true, error: "the shell was not ready in 30 s" };
      check("a flow that passes at once passes", judgeFlowRuns(pass, null).kind === "pass");
      check("a fail, then a pass, is flaky (no repair)", judgeFlowRuns(step, pass).kind === "flaky");
      check("two failed steps are a failure", judgeFlowRuns(step, step).kind === "failure");
      check(
        "one failed step and a run that could not start is not yet a failure (it takes two of the app's)",
        judgeFlowRuns(step, unready).kind === "unchecked" && judgeFlowRuns(unready, step).kind === "unchecked",
      );
      check(
        "…a third run decides it",
        judgeFlowRuns(step, unready, step).kind === "failure" && judgeFlowRuns(unready, step, pass).kind === "flaky",
      );
      check("runs whose shell never came up leave the flow unchecked", judgeFlowRuns(unready, unready, unready).kind === "unchecked");
      const crashed = { ok: false, error: "" };
      check(
        "the repair is told the failed step even when the other run failed without one",
        /no element shows this text/.test(judgeFlowRuns(step, crashed).reason),
        judgeFlowRuns(step, crashed).reason,
      );
      const noStart = { ok: false, startup: true, error: "the app did not start: Error" };
      check(
        "two runs that never got to a step are a failure of the app's start (the other flows are not run)",
        judgeFlowRuns(noStart, noStart).startup === true && !judgeFlowRuns(step, noStart).startup,
      );
      check("a flow that failed with no step for another reason does not stop the other flows", !judgeFlowRuns(crashed, crashed).startup);
      check("a run that could not start, then a pass, is a pass (not flaky)", judgeFlowRuns(unready, pass).kind === "pass");
      // One run of the runner is bounded: a frame stuck in a loop must not hold the build for good.
      const { run } = await import("../build/env.ts");
      const t0 = Date.now();
      const slowRun = await run("sh", ["-c", "sleep 20"], tmpdir(), {}, 300);
      check("a run past its time is killed and said so", slowRun.timedOut === true && Date.now() - t0 < 5000, JSON.stringify(slowRun));
    }

    // A flow that failed once and then passed starts no repair but is logged; a repair after which the flows could
    // not run is reported as still failing, not left at "fixing…".
    {
      let repairs = 0;
      const logged = [],
        said = [];
      const make = (flowCheck) =>
        createBuildFlow({
          db,
          ctx,
          useAgent: true,
          builder: async () => void repairs++,
          inflight: new Set(),
          builds: createBuildControl(),
          entities: { workspaces: () => [] },
          broadcast: () => {},
          logActivity: (_kind, text) => logged.push(text),
          sayDone: (t) => said.push(t),
          notifyOwner: () => {},
          statusText: (s) => s,
          tx: (k) => k,
          flowCheck,
        });
      await make(async () => ({ bad: false, ran: 1, failures: [], unchecked: [], flaky: [{ name: "f", reason: "r" }] })).verifyAndReport(
        { id: base.id, isModify: true },
        base.id,
        "A",
      );
      check("a flaky flow starts no repair and is logged", repairs === 0 && logged.includes("flow.flaky"), logged.join(","));
      await make(async () =>
        repairs === 0
          ? { bad: true, ran: 1, failures: [{ name: "f", reason: "r" }], unchecked: [], flaky: [] }
          : { bad: false, ran: 1, failures: [], unchecked: [{ name: "f", reason: "the shell was not ready" }], flaky: [] },
      ).verifyAndReport({ id: base.id, isModify: true }, base.id, "A");
      check(
        "a repair whose flows could not run afterwards is reported as still failing",
        repairs === 1 && said.includes("flow.stillBad"),
        `${repairs} repairs; ${said.join(",")}`,
      );
      said.length = 0;
      logged.length = 0;
      await make(async () =>
        repairs === 1
          ? { bad: true, ran: 1, failures: [{ name: "f", reason: "r" }], unchecked: [], flaky: [] }
          : { bad: false, ran: 1, failures: [], unchecked: [], flaky: [{ name: "f", reason: "r" }] },
      ).verifyAndReport({ id: base.id, isModify: true }, base.id, "A");
      check(
        "a repair after which the flow still fails once (flaky) is reported as still failing, not OK",
        repairs === 2 && said.includes("flow.stillBad") && !logged.includes("flow.ok"),
        `${repairs} repairs; ${said.join(",")}; ${logged.join(",")}`,
      );
    }
    most = 0;
    await Promise.all([
      flow3.handleRequest({ kind: "create_app", text: "x", name: "lock-a" }),
      flow3.handleRequest({ kind: "create_app", text: "y", name: "lock-b" }),
    ]);
    check("…while builds of DIFFERENT apps still run side by side", most === 2, `${most} at the same time`);
    check(
      "a build is told the OS language even when the request names none (it was always Vietnamese)",
      toldLang === "en",
      String(toldLang),
    );
    await flow2.handleRequest({ kind: "create_app", text: "another widget", name: "untouched-starter-2", lang: "vi" });
    check("…and the language the request carries wins", toldLang === "vi", String(toldLang));
  }

  // ── an app written under the protocol's old name is migrated when it is next changed ──
  {
    const { createWorktree } = await import("../build/worktree.ts");
    const old = join(tmpdir(), `pai-old-src-${process.pid}`);
    mkdirSync(join(old, "0.1.0", "src"), { recursive: true });
    writeFileSync(
      join(old, "0.1.0", "src", "app.js"),
      "import { present } from 'khoa:os/view@0.1.0';\nexport function init() { present(JSON.stringify({ style: '', root: { t: 'div', txt: 'old' } })); }\nexport function onEvent() {}\n",
    );
    writeFileSync(
      join(old, "0.1.0", "manifest.toml"),
      'id = "old-name-app"\nname = { en = "Old", vi = "Old" }\nversion = "0.1.0"\ntier = "view"\nlang = "js"\n\n[capabilities]\nstorage = "own"\n',
    );
    const legacy = {
      ...specFromRequest({ kind: "create_app", text: "old", name: "old-name-app" }, undefined),
      template: "js-template",
      runtime: "js",
      version: "0.1.1",
      isModify: true,
      seedSrc: join(old, "0.1.0", "src", "app.js"),
    };
    const wt = createWorktree(legacy);
    const seeded = readFileSync(join(wt, "src", "app.js"), "utf8");
    check(
      "a seed written under the old protocol name is rewritten to the new one",
      seeded.includes("'pai:os/view@0.1.0'") && !seeded.includes("khoa:os"),
      seeded.slice(0, 60),
    );
    rmSync(wt, { recursive: true, force: true });
    // …and it then builds and passes the gates like any other app (the builder changes one word).
    process.env.PAI_NOOP_GUARD = "off";
    const { buildVerify: bv2 } = await import("../build/pipeline.mjs");
    const builtOld = await bv2(legacy, async () => {}, { maxRounds: 1 });
    delete process.env.PAI_NOOP_GUARD;
    check("…and the migrated app builds against today's contract", builtOld.ok === true, String(builtOld.error || "").slice(0, 300));
    rmSync(old, { recursive: true, force: true });
  }

  // ── builds cut off by a restart are closed and said ──
  {
    const { closeInterruptedBuilds } = await import("../build/interrupted.ts");
    const stuck = db.enqueue("modify_app", "add a history of the last ten calculations", base.id);
    db.setStatus(stuck, "building");
    const fresh = db.enqueue("create_app", "a paddle and ball game", null);
    db.setStatus(fresh, "building");
    const said = [],
      logged = [];
    const closed = closeInterruptedBuilds({
      db,
      logActivity: (k, t) => logged.push(t),
      sayDone: (t) => said.push(t),
      tx: (k, v) => `${k}|${v?.name ?? ""}`,
    });
    check(
      "a build cut off by a restart is closed in the queue",
      db.getRequest(stuck).status === "failed" && db.getRequest(fresh).status === "failed" && db.buildingRequests().length === 0,
      `${db.getRequest(stuck).status}, ${db.getRequest(fresh).status}`,
    );
    check(
      "…and the owner is told, once per build, by the app's name",
      closed.length === 2 &&
        said.length === 2 &&
        said[0].startsWith("build.interrupted|") &&
        said[0].length > "build.interrupted|".length &&
        logged.length === 2,
      JSON.stringify(said),
    );
    check(
      "…and a second start finds nothing left to close",
      closeInterruptedBuilds({ db, logActivity: () => {}, sayDone: () => {}, tx: (k) => k }).length === 0,
    );
  }
} finally {
  db.close?.();
  rmSync(dbPath, { force: true });
  cleanupTestDirs();
}
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
