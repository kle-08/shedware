// The shell's controls draw their picture as an SVG line icon (host-web/js/icons.js), never as a character or
// an emoji: a character takes the face of whatever font the device has, and an emoji takes its own colours.
// Pure (reads the shell's sources). Run: node orchestrator/tests/shell-icons-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, readdirSync } from "node:fs";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const WEB = new URL("../../host-web/", import.meta.url);
const read = (p) => readFileSync(new URL(p, WEB), "utf8");
// A symbol or a picture character (arrows, shapes, dingbats, emoji), or a lone dash or cross.
const GLYPH = /^[\s←-⯿\u{1F000}-\u{1FAFF}️–—×+-]+$/u;

// ── the page: every button's content is an SVG (or words), never a lone character ──
{
  const html = read("index.html");
  const bad = [];
  for (const m of html.matchAll(/<button\b([^>]*)>([^<]*)</g))
    if (m[2] && GLYPH.test(m[2])) bad.push(m[1].match(/id="([^"]+)"/)?.[1] || m[2]);
  ok(bad.length === 0, "no button of the page has a character as its picture", bad.join(", "));
  for (const id of ["tile-btn", "apps-btn", "files-btn", "settings-btn", "launcher-close", "files-close", "attach-clear"])
    ok(new RegExp(`<button id="${id}"[^>]*><svg `).test(html), `#${id} holds an SVG`);
}

// ── the scripts: no button is made with a character as its text ──
{
  const bad = [];
  for (const f of readdirSync(new URL("js/", WEB)).filter((x) => x.endsWith(".js"))) {
    const src = read("js/" + f);
    for (const m of src.matchAll(
      /el\(\s*"(?:button|span)"\s*,\s*"([^"]*(?:btn|rail-settings|rail-add-plus|run-x)[^"]*)"\s*,\s*"([^"]+)"\s*\)/g,
    ))
      if (GLYPH.test(m[2])) bad.push(`${f}: .${m[1]} "${m[2]}"`);
  }
  ok(bad.length === 0, "no script makes a control whose picture is a character", bad.join(" | "));
}

// ── the styles: no control gets its picture from a character in `content` ──
{
  const bad = [];
  for (const f of readdirSync(new URL("css/", WEB)).filter((x) => x.endsWith(".css"))) {
    const css = read("css/" + f);
    for (const m of css.matchAll(/([^{}]*btn[^{}]*)\{[^}]*content:\s*"([^"]+)"/g))
      if (GLYPH.test(m[2])) bad.push(`${f}: ${m[1].trim()} "${m[2]}"`);
  }
  ok(bad.length === 0, "no button gets its picture from a character in CSS", bad.join(" | "));
}

// ── the baseline skin: a workspace's picture in the rail is an SVG ──
{
  const skin = read("js/skin.js");
  ok(/wsIcon\(w\.kind\)/.test(skin) && !/"ic",\s*w\.kind/.test(skin), "the rail draws a workspace's picture as an SVG");
}

// ── the icon set is precached with the rest of the shell ──
ok(read("sw.js").includes('"js/icons.js"'), "the service worker precaches js/icons.js");

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
