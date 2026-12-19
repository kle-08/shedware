// Deterministic tests for app icons: what the build agent is TOLD (per runtime, create vs modify) and what
// the installer ACCEPTS from a built bundle. Regression for "asked for an icon, the build said done, no icon":
// the JS prompt carried no icon instruction, so the agent guessed `icon = "data:image/svg+xml,…"` and the
// installer silently dropped it.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsAuthoringPrompt, agentArgv } from "../build/builder.mjs";
import { manifestIcon, bundleIcon } from "../build/pipeline.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};
const SVG = '<svg viewBox="0 0 24 24"><path d="M4 5h7v14H4z"/><path d="M13 5h7v14h-7z"/></svg>';
const spec = (o) => ({
  id: "doc-sach",
  version: "0.1.15",
  title: "Đọc sách",
  brief: "x",
  changeText: "x",
  runtime: "js",
  view: true,
  lang: "vi",
  ...o,
});

// ── What the agent is told ──────────────────────────────────────────────────────────────────────
{
  const create = jsAuthoringPrompt(spec({ isModify: false, brief: "app đọc sách" }));
  ok(
    "P1 JS create: told to write icon.svg (JS apps used to be born without an icon)",
    /icon\.svg/.test(create) && /viewBox="0 0 24 24"/.test(create),
  );
  const plain = jsAuthoringPrompt(spec({ isModify: true, changeText: "đổi màu nút nghe" }));
  ok("P2 JS modify unrelated to the icon: no icon instruction (the old icon is preserved)", !/APP ICON|icon\.svg/.test(plain));
  const want = jsAuthoringPrompt(spec({ isModify: true, changeText: "Tạo icon cho app Đọc sách (hiện chưa có icon)" }));
  ok(
    "P3 JS modify ABOUT the icon: told the exact manifest field + form",
    /APP ICON/.test(want) && want.includes(`icon = '<svg viewBox="0 0 24 24">`) && /NOT a data: URI/.test(want),
  );
  ok("P4 …and not told to write a file it has no tool to create", !/WRITE ONE EXTRA FILE/.test(want));
  ok(
    "P5 Vietnamese wording triggers it too",
    /APP ICON/.test(jsAuthoringPrompt(spec({ isModify: true, changeText: "đổi biểu tượng của app thành quyển sách" }))),
  );
  ok(
    "P6 'logo' triggers it; a word merely containing 'icon' does not",
    /APP ICON/.test(jsAuthoringPrompt(spec({ isModify: true, changeText: "làm lại logo" }))) &&
      !/APP ICON/.test(jsAuthoringPrompt(spec({ isModify: true, changeText: "thêm mục lexicon" }))),
  );
  ok(
    "P7 the icon rules say line-art, no colour, no background tile",
    /Do NOT set stroke, fill, or color/.test(want) && /No background square/.test(want),
  );
  const rustModify = agentArgv(
    { id: "a", version: "0.1.2", title: "A", isModify: true, seedSrc: "x", changeText: "sửa icon cho đẹp hơn", view: true },
    "/tmp/x",
  ).join(" ");
  ok("P8 Rust modify about the icon still writes icon.svg (it has Write)", /WRITE ONE EXTRA FILE named "icon\.svg"/.test(rustModify));
}

// ── What the installer accepts from manifest.toml ───────────────────────────────────────────────
{
  const head = 'id = "doc-sach"\nversion = "0.1.15"\n';
  ok("M1 single-quoted one-liner (the form the agent is taught)", manifestIcon(`${head}icon = '${SVG}'\ntier = "view"\n`) === SVG);
  ok("M2 triple double-quoted", manifestIcon(`${head}icon = """\n${SVG}\n"""\n`) === SVG);
  ok("M3 triple single-quoted", manifestIcon(`${head}icon = '''${SVG}'''\n`) === SVG);
  const enc = "data:image/svg+xml," + SVG.replace(/</g, "%3C").replace(/>/g, "%3E").replace(/"/g, "'").replace(/#/g, "%23");
  const got = manifestIcon(`${head}icon = "${enc}"\n`);
  ok(
    "M4 THE BUG: a percent-encoded data: URI is unwrapped, not dropped",
    !!got && got.startsWith("<svg") && got.includes("viewBox='0 0 24 24'"),
    String(got),
  );
  ok(
    "M5 a base64 data: URI is unwrapped",
    manifestIcon(`${head}icon = "data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}"\n`) === SVG,
  );
  ok(
    "M6 charset parameter before the data is fine",
    manifestIcon(`${head}icon = 'data:image/svg+xml;charset=utf-8,${encodeURIComponent(SVG)}'\n`) === SVG,
  );
  ok("M7 no icon line → null", manifestIcon(head) === null && manifestIcon("") === null && manifestIcon(null) === null);
  ok(
    "M8 a file path / emoji / png data URI is not an icon",
    manifestIcon(`${head}icon = "icon.svg"\n`) === null &&
      manifestIcon(`${head}icon = "📖"\n`) === null &&
      manifestIcon(`${head}icon = "data:image/png;base64,AAAA"\n`) === null,
  );
  ok(
    "M9 script / handlers / javascript: are refused, also inside a data: URI",
    manifestIcon(`${head}icon = '<svg viewBox="0 0 24 24"><script>x</script></svg>'\n`) === null &&
      manifestIcon(`${head}icon = '<svg viewBox="0 0 24 24" onload="x()"><path d="M0 0"/></svg>'\n`) === null &&
      manifestIcon(`${head}icon = "data:image/svg+xml,${encodeURIComponent('<svg><a href="javascript:x">y</a></svg>')}"\n`) === null,
  );
  ok(
    "M10 oversized markup is refused",
    manifestIcon(`${head}icon = '<svg viewBox="0 0 24 24">${'<path d="M0 0"/>'.repeat(700)}</svg>'\n`) === null,
  );
  ok("M11 broken percent-encoding doesn't throw", manifestIcon(`${head}icon = "data:image/svg+xml,%E0%A4%A"\n`) === null);
  ok("M12 an 'icon' key inside a later line is not picked up as the app icon", manifestIcon(`${head}note = "no icon = here"\n`) === null);
}

// ── Bundle: icon.svg file vs manifest field ─────────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), "pai-icon-"));
  writeFileSync(join(dir, "manifest.toml"), `id = "a"\nversion = "0.1.0"\n`);
  ok("B1 no icon anywhere → null", bundleIcon(dir) === null);
  writeFileSync(join(dir, "manifest.toml"), `id = "a"\nversion = "0.1.0"\nicon = '${SVG}'\n`);
  ok("B2 manifest field alone is used", bundleIcon(dir) === SVG);
  const other = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>';
  writeFileSync(join(dir, "icon.svg"), `\n  ${other}\n`);
  ok("B3 an icon.svg file wins over the manifest field (whitespace tidied)", bundleIcon(dir) === other);
  writeFileSync(join(dir, "icon.svg"), "not an svg");
  ok("B4 a bad icon.svg falls back to the manifest field", bundleIcon(dir) === SVG);
  ok("B5 a missing bundle dir → null (no throw)", bundleIcon(join(dir, "nope")) === null);
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
