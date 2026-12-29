// The skin gate must really load the skin it judges. It once served the candidate from a folder the web server
// no longer serves: the shell quietly fell back to the baseline look and EVERY skin passed, while the vision
// review saw no change (the freelance playthrough, AUDIT.md B56). Candidates: a working skin passes (it was
// fetched and drew), a skin with only one of the dark/light modes fails, a skin that does not parse fails, a
// skin that throws fails. The owner's wallpaper picture (AUDIT.md B65): a look that paints the page itself still
// shows it, a look that covers the picture layer fails. Needs Chrome. Run: node host-web/e2e/skin-gate-test.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "pai-skin-gate-test-"));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const gate = (name, code) => {
  const f = join(dir, name, "skin.js");
  spawnSync("mkdir", ["-p", dirname(f)]);
  writeFileSync(f, code);
  const r = spawnSync(process.execPath, [join(HERE, "skin-gate.mjs"), f], { encoding: "utf8", timeout: 170000 });
  try {
    return JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    return { ok: false, reason: "no verdict: " + String(r.stderr).slice(-200) };
  }
};

/** The check of the home's tile board under a skin (what a build runs after the gate: widget-board.mjs --quick). */
const board = (name, code) => {
  const f = join(dir, name, "skin.js");
  spawnSync("mkdir", ["-p", dirname(f)]);
  writeFileSync(f, code);
  const r = spawnSync(process.execPath, [join(HERE, "widget-board.mjs"), f, "--quick"], { encoding: "utf8", timeout: 170000 });
  try {
    return JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    return { ok: false, error: "no verdict: " + String(r.stderr).slice(-200) };
  }
};
const said = (v) => v.error || (v.failures || []).map((f) => `${f.name}: ${f.detail}`).join(" | ");

// The machine's own apps folder must come out exactly as it went in: the gate builds its widgets in its box.
const APPS = join(HERE, "..", "apps");
const appsPrint = () => {
  try {
    const names = readdirSync(APPS).sort().join("\n");
    const reg = existsSync(join(APPS, "registry.json")) ? readFileSync(join(APPS, "registry.json"), "utf8") : "";
    return createHash("sha256")
      .update(names + "\0" + reg)
      .digest("hex");
  } catch {
    return "none";
  }
};
const before = appsPrint();

try {
  // A self-contained skin that serves both of the owner's modes: the OS's own look, registered the way a
  // built one is.
  const good = gate("good", readFileSync(join(HERE, "..", "js", "skin.js"), "utf8") + "\nglobalThis.__PAI_SKIN = initSkin;\n");
  ok(good.ok === true, "a working skin passes, and was fetched", good.reason);
  // …and gets a small picture of itself, which the owner picks a look by (look-preview.mjs).
  {
    const pic = good.preview && existsSync(good.preview) ? readFileSync(good.preview) : Buffer.alloc(0);
    /** The width a JPEG says it has (its start-of-frame segment), or 0. */
    const jpegWidth = (b) => {
      for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2))
        if (b[i + 1] === 0xc0 || b[i + 1] === 0xc2) return b.readUInt16BE(i + 7);
      return 0;
    };
    ok(
      pic[0] === 0xff && pic[1] === 0xd8 && jpegWidth(pic) === 480 && pic.length < 120000,
      "a skin that passes gets a small picture of itself",
      `${pic.length} bytes, ${jpegWidth(pic)} wide`,
    );
  }
  // A look with ONE mode (a "paper ledger" the OS built in a playthrough: light paper whatever the setting, as
  // the first look built on a real install was). It boots and draws; the owner's dark/light setting does nothing.
  const oneMode = gate("one-mode", readFileSync(join(HERE, "fixtures", "skin-ledger.js"), "utf8"));
  ok(
    oneMode.ok === false && /dark\/light setting changes nothing/.test(oneMode.reason),
    "a look that ignores the dark/light setting fails the gate, and is told why",
    oneMode.reason,
  );
  ok(/#os:not\(\.light\)/.test(oneMode.reason || ""), "the reason says how to give a look both modes");
  // A look that shows the apps as icons (a dock). The OS draws each icon; a look may restyle it.
  const base = readFileSync(join(HERE, "..", "js", "skin.js"), "utf8");
  const withDock = (css) =>
    base +
    `
const __base = initSkin;
globalThis.__PAI_SKIN = (core) => {
  const r = __base(core);
  const style = document.createElement("style");
  style.textContent = ${JSON.stringify(css)};
  const dock = document.createElement("div");
  dock.id = "gate-dock";
  dock.style.cssText = "position:fixed;left:50%;bottom:14px;display:flex;gap:10px;z-index:5";
  document.getElementById("os").append(style, dock);
  core.listApps().then((apps) => {
    for (const a of apps) {
      const ic = core.appIconEl(a);
      ic.title = a.label;
      dock.append(ic);
    }
  });
  return r;
};
`;
  const dock = gate("dock", withDock(""));
  const seen = [...(dock.modes?.dark.icons || []), ...(dock.modes?.light.icons || [])];
  ok(
    dock.ok === true && seen.length === 2,
    "a look with an app dock passes, and its icons were measured in both modes",
    dock.reason + " " + JSON.stringify(seen),
  );
  // …one that paints the icons its own pale colours: nothing to see on a light screen (the first real install).
  const pale = gate("pale-icons", withDock("#gate-dock .app-ic{color:#eef2fb!important;background:#f7f9ff!important}"));
  ok(
    pale.ok === false && /app's icon cannot be made out.*Gate Play/.test(pale.reason),
    "a look whose app icons cannot be seen fails the gate, and is told which",
    pale.reason,
  );
  // The owner's wallpaper picture. A look that paints the page itself (html, body) hid it behind one flat colour
  // on a real install, and its glass panels looked gone: the OS now clears the page too while a picture is chosen.
  const withCss = (css) =>
    base +
    `
const __plain = initSkin;
globalThis.__PAI_SKIN = (core) => {
  const r = __plain(core);
  const style = document.createElement("style");
  style.textContent = ${JSON.stringify(css)};
  document.getElementById("os").append(style);
  return r;
};
`;
  ok((good.wallpaper?.share ?? 0) > 0.2, "under the OS's own look a wallpaper picture shows", JSON.stringify(good.wallpaper));
  const paintsPage = gate("paints-page", withCss("html,body{background:var(--bg)}"));
  ok(
    paintsPage.ok === true && (paintsPage.wallpaper?.share ?? 0) > 0.2,
    "a look that paints html and body still shows the owner's wallpaper picture",
    paintsPage.reason + " " + JSON.stringify(paintsPage.wallpaper),
  );
  // …one that puts an opaque layer of its own above the picture: nothing the OS clears. The gate must say so.
  const covers = gate("covers-picture", withCss("#os .ws-body{background:var(--bg)}"));
  ok(
    covers.ok === false && /wallpaper picture is hidden/.test(covers.reason) && /has-bg-image/.test(covers.reason),
    "a look that covers the wallpaper picture fails the gate, and is told how to let it through",
    covers.reason,
  );
  // The home must not scroll sideways. A look may put a margin on the row of tiles (it decides where the board
  // sits): the board then stood out of the stage by that margin, on a real install, and the check saw nothing
  // because it measured the page, which never scrolls.
  const rowMargin = board("row-margin", withCss("#stage .soft-row{margin:10px 24px}"));
  ok(rowMargin.ok === true, "a look that puts a margin on the row of tiles does not make the home scroll sideways", said(rowMargin));
  // …and a look that does make the stage wider than its box is told which box, and what sticks out.
  const tooWide = board("too-wide", withCss("#stage.home::after{content:'';display:block;width:160vw;height:1px}"));
  ok(
    tooWide.ok === false && /scrolls sideways: main#stage\S* holds \d+px in a box of \d+px/.test(said(tooWide)),
    "a look whose home scrolls sideways fails the board check, which names the box",
    said(tooWide),
  );
  const broken = gate("broken", "export const initSkin = (core) => { this is not javascript");
  ok(broken.ok === false, "a skin that does not parse fails the gate", broken.reason);
  const throws = gate(
    "throws",
    'globalThis.__PAI_SKIN = () => { throw new Error("boom"); };\nexport const initSkin = globalThis.__PAI_SKIN;',
  );
  ok(throws.ok === false, "a skin that throws fails the gate", throws.reason);
  ok(appsPrint() === before, "the machine's apps folder is untouched (the gate's widgets live in its box)");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
