// English mode in a real browser: with the OS language set to "en", no CHROME the shell draws may still be
// Vietnamese. Switches the language the way Settings does (a patch on the shell entity through /shell/commit),
// reloads, then walks the main surfaces — home, rail, top bar and its pop-ups, the chat panel, every Settings
// section, the apps list, the files grid, an app window, a design preview pane, the kernel's confirm dialog and
// safe mode — and scans the visible text + title / placeholder / aria-label / alt of the top document.
// Owner and seed DATA is not chrome: those elements are excluded by selector (DATA below) — the list to shrink
// as the server side learns the language. App content lives in sandboxed iframes and is never scanned.
// Throwaway orchestrator + temp DB.   Usage: node english-mode.mjs [--verbose] [--strict]
//   --verbose  list every offending string, not the first four
//   --strict   drop the DATA exclusions (the language's own name stays): shows what the seed / server still sends in Vietnamese
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8819,
  ORCH_PORT = 8820;
const DIR = mkdtempSync(join(tmpdir(), "pai-en-"));
const VERBOSE = process.argv.includes("--verbose"),
  STRICT = process.argv.includes("--strict");
const orchUrl = `http://localhost:${ORCH_PORT}`;

// Data, not chrome — each line says whose text it is. Everything this test seeds itself (files, a design
// draft) is given English names, so it needs no exclusion.
const DATA = [
  "#ws-name",
  "#rail .wsitem .wname", // workspace names (seeded by the server / typed by the owner)
  "#activity-latest",
  ".act-text", // activity lines, written by the server
  ".app-name",
  ".app-ic",
  ".pane-head .ttl",
  ".run-nm",
  ".ctx-label",
  ".ctx-opt:not(:first-child)",
  ".settings-box .modal-h", // app names from the registry (the app sheet's heading is one)
  ".turn.user .b",
  ".turn.os .b.os-text", // chat messages
  ".soft .s-label", // widget titles (panel titles from the server's seed)
  ".data-type-row .chips",
  ".vault-row .chips", // app / service names listed as readers of a data type or users of a key
];
// Elements whose OWN tooltip carries a data name, while their children are still chrome.
const DATA_SELF = [".app-card", ".run-chip"];
// Never chrome to translate: in the language choice, a language is listed under its own name.
const ALWAYS = ['.seg[data-setting="lang"] .seg-opt[data-value="vi"]'];

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    // The one box that starts in Vietnamese: it checks that switching TO English leaves no Vietnamese behind.
    PAI_FIRST_LANG: "vi",
    PORT: String(ORCH_PORT),
    PAI_DB: join(DIR, "t.db"),
    PAI_SKIN_STATE: DIR,
    PAI_ACTIVITY_LOG: join(DIR, "activity.log"),
    PAI_DESIGNS_DIR: join(DIR, "designs"),
    PAI_NO_SERVICES: "1",
    PAI_DEVICE_PUB: join(DIR, "device.pub"),
    PATH: `${JCO}/bin:${process.env.PATH}`,
  },
});
orch.stderr.on("data", () => {});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
  orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
});
const web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("web timeout")), 5000);
  web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
});

const results = [],
  errors = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const post = async (path, body) =>
  (await fetch(orchUrl + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();

/**
 * Every piece of visible Vietnamese in the page's top document, outside the DATA selectors.
 * @param {import("playwright").Page} page
 * @returns {Promise<string[]>}
 */
const vietnamese = (page) =>
  page.evaluate(
    ({ data, self }) => {
      const VI = /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i;
      const isData = (el) => data.some((sel) => el.closest(sel));
      const shown = (el) => {
        const cs = getComputedStyle(el);
        return cs.visibility !== "hidden" && cs.display !== "none" && el.getClientRects().length > 0;
      };
      const where = (el) =>
        el.id
          ? "#" + el.id
          : el.tagName.toLowerCase() +
            (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "");
      const out = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        if (!el || !VI.test(n.nodeValue) || el.closest("script,style") || isData(el) || !shown(el)) continue;
        out.push(`${where(el)}: "${n.nodeValue.trim().slice(0, 60)}"`);
      }
      for (const el of document.body.querySelectorAll("[title],[placeholder],[aria-label],[alt]")) {
        if (isData(el) || self.some((sel) => el.matches(sel)) || !shown(el)) continue;
        for (const a of ["title", "placeholder", "aria-label", "alt"]) {
          const v = el.getAttribute(a);
          if (v && VI.test(v)) out.push(`${where(el)}[${a}]: "${v.slice(0, 60)}"`);
        }
      }
      return out;
    },
    { data: STRICT ? ALWAYS : [...DATA, ...ALWAYS], self: STRICT ? [] : DATA_SELF },
  );

const browser = await chromium.launch({ channel: "chrome", headless: true });
const newPage = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 820 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, orchUrl);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  return page;
};
const page = await newPage();
const clean = async (surface, p = page) => {
  const hits = await vietnamese(p);
  check(
    `no Vietnamese chrome: ${surface}`,
    hits.length === 0,
    (VERBOSE ? hits : hits.slice(0, 4)).join(" | ") + (!VERBOSE && hits.length > 4 ? ` (+${hits.length - 4} more, --verbose)` : ""),
  );
};
const soft = async (n, fn) => {
  try {
    await fn();
  } catch (e) {
    check(n, false, String(e).split("\n")[0].slice(0, 140));
  }
};
const booted = (p) => p.locator("#rail .wsitem").first().waitFor({ state: "attached", timeout: 12000 });

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await booted(page);
  await page.waitForTimeout(800);
  check(
    "starts in Vietnamese (the default)",
    (await page.locator("#say-input").getAttribute("placeholder")) === "Nói với máy…" &&
      (await page.locator("#tab-chat").innerText()) === "Hội thoại",
  );

  // Switch to English the way Settings → Configurations → Apply does, then reload like it does.
  const sid = (await post("/shell/query", { filter: { type: "shell", limit: 1 } })).items?.[0]?.id;
  const done = await post("/shell/commit", { ops: [{ kind: "patch", id: sid, patch: { lang: "en" } }] });
  check("the language setting is saved", !!sid && done.ok !== false, JSON.stringify(done).slice(0, 120));
  await page.reload({ waitUntil: "load" });
  await booted(page);
  await page.waitForTimeout(1200);

  // ---- home, rail, top bar, chat panel ----
  check("the page declares English", (await page.evaluate(() => document.documentElement.lang)) === "en");
  check(
    "chat panel is labelled in English",
    (await page.locator("#say-input").getAttribute("placeholder")) === "Message the assistant…" &&
      (await page.locator("#tab-chat").innerText()) === "Chat" &&
      (await page.locator("#may-status").innerText()) === "Idle" &&
      (await page.locator("#may .may-head .ttl").innerText()) === "Assistant",
  );
  check(
    "rail controls are labelled in English",
    (await page.locator("#rail .rail-add").getAttribute("title")) === "New workspace" &&
      (await page.locator("#rail .rail-settings").getAttribute("title")) === "Settings",
  );
  await clean("home (top bar, rail, stage, chat panel)");

  // ---- top bar pop-ups ----
  await soft("activity pop-up", async () => {
    await page.locator("#activity-chip").click();
    await page.locator("#activity-panel").waitFor({ state: "visible", timeout: 4000 });
    await clean("activity pop-up");
    await page.keyboard.press("Escape");
  });
  let appId = null;
  await soft("apps list", async () => {
    await page.locator("#apps-btn").click();
    await page.locator("#launcher-grid .app-card, #launcher-grid .launcher-empty").first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(300);
    await clean("apps list");
    if (await page.locator("#launcher-grid .app-card").count()) {
      appId = await page.locator("#launcher-grid .app-card").first().getAttribute("data-id");
      await page.locator("#launcher-grid .app-card").first().hover(); // the ⋯ button shows on hover
      await page.locator("#launcher-grid .app-card .app-del").first().click({ force: true });
      await page.locator(".sheet-box .ver-list").waitFor({ timeout: 6000 });
      await page.waitForTimeout(400);
      await clean("app sheet (versions)");
      await page.locator(".sheet-box .modal-row .modal-btn:not(.danger)").click();
    }
    await page.keyboard.press("Escape");
  });
  await soft("files grid", async () => {
    // Two mock file entities (one in a folder) so the grid, a folder heading and the "uncategorized" group all
    // draw. Real ones only come from an upload to the owner's storage, so the list query is answered here.
    const files = [
      {
        id: "ent_MOCKFILE1",
        type: "file",
        status: "active",
        created_at: "2026-01-02T00:00:00.000Z",
        data: { name: "report.txt", mime: "text/plain", size: 2048, folder: "Docs" },
      },
      {
        id: "ent_MOCKFILE2",
        type: "file",
        status: "active",
        created_at: "2026-01-01T00:00:00.000Z",
        data: { name: "notes.txt", mime: "text/plain", size: 120 },
      },
    ];
    await page.route(`${orchUrl}/shell/query`, (route) =>
      route.request().postDataJSON()?.filter?.type === "file"
        ? route.fulfill({ json: { ok: true, items: files }, headers: { "access-control-allow-origin": "*" } })
        : route.continue(),
    );
    await page.locator("#files-btn").click();
    await page.locator("#files-grid .file-cell, #files-grid .launcher-empty").first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(400);
    const cells = await page.locator("#files-grid .file-cell").count();
    const heads = await page.locator("#files-grid .file-folder-head").evaluateAll((hs) => hs.map((h) => h.firstChild?.nodeValue || ""));
    check(
      "files grid is drawn, with its folder groups",
      cells === 2 && heads.join(",") === "Docs,Uncategorized",
      `cells=${cells} heads=${heads.join(",")}`,
    );
    await clean("files grid");
    if (cells) {
      await page.locator("#files-grid .file-cell").last().click();
      await page.locator(".preview-box").waitFor({ timeout: 4000 });
      await clean("file preview");
      // Delete goes through the KERNEL's confirm dialog (owner gesture → signature): its two buttons are kernel text.
      await page.locator(".preview-box .modal-btn.danger").click();
      const cancel = page.getByRole("button", { name: "Cancel" });
      await cancel.waitFor({ timeout: 4000 });
      check("kernel confirm dialog is in English", (await page.getByRole("button", { name: "Confirm" }).count()) === 1);
      await clean("kernel confirm dialog");
      await cancel.click();
      await page.locator(".preview-box .icon-btn").click();
    }
    await page.unroute(`${orchUrl}/shell/query`);
    await page.keyboard.press("Escape");
  });

  // ---- chat panel: tabs, search, model picker ----
  await soft("chat panel", async () => {
    await page.locator("#tab-act").click();
    await page.waitForTimeout(200);
    await clean("chat panel — activity tab");
    await page.locator("#tab-chat").click();
    await page.locator("#may-search").click();
    await page.locator("#may-search-input").waitFor({ state: "visible", timeout: 3000 });
    check(
      "search box placeholder is English",
      (await page.locator("#may-search-input").getAttribute("placeholder")) === "Search the conversation…",
    );
    await clean("chat panel — search");
    await page.locator("#may-search").click();
    await page.locator("#may-settings").click();
    await page.locator(".modal-box .modal-sel").first().waitFor({ timeout: 4000 });
    const opts = await page.locator(".modal-box .modal-sel").first().locator("option").allInnerTexts();
    check(
      "model picker is in English",
      opts.some((o) => o.includes("fast, balanced")),
      opts.join(" / "),
    );
    await clean("model picker");
    await page.locator(".modal-box .modal-btn.ghost").click();
  });

  // ---- Settings: every section ----
  await soft("settings", async () => {
    await page.locator("#rail .rail-settings").click();
    await page.locator(".settings-box .settings-tab").first().waitFor({ timeout: 4000 });
    const tabs = await page.locator(".settings-box .settings-tab").allInnerTexts();
    check(
      "Settings sections are named in English",
      tabs.join(",") === "Memory,Configurations,Data,Keys,Notifications,Recurring tasks,Devices",
      tabs.join(","),
    );
    for (const id of ["mem", "cfg", "data", "keys"]) {
      await page.locator(`.settings-box .settings-tab[data-tab="${id}"]`).click();
      await page.locator(`.settings-pane[data-pane="${id}"] .set-head`).waitFor({ timeout: 6000 });
      await page.waitForTimeout(700); // the section loads its list from the server
      await clean(`Settings — ${id}`);
    }
    // The language choice itself: each language under its own name (the one Vietnamese word that stays).
    await page.locator('.settings-box .settings-tab[data-tab="cfg"]').click();
    const langs = await page.locator('.seg[data-setting="lang"] .seg-opt').allInnerTexts();
    check(
      "the language choice lists each language under its own name, English selected",
      langs.join(",") === "Tiếng Việt,English" && (await page.locator('.seg[data-setting="lang"]').getAttribute("data-value")) === "en",
      langs.join(","),
    );
    await page.locator(".settings-box .settings-close").click();
  });

  // ---- rail: new-workspace dialog + the workspace menu ----
  await soft("rail dialogs", async () => {
    await page.locator("#rail .rail-add").click();
    await page.locator(".confirm-box .ask-input").waitFor({ timeout: 4000 });
    await clean("new-workspace dialog");
    await page.keyboard.press("Escape");
    await page.locator("#rail .wsitem").first().click({ button: "right" });
    await page.locator(".ctx-menu").waitFor({ timeout: 4000 });
    await clean("workspace menu");
    await page.mouse.click(700, 500);
  });

  // ---- an app window (its controls are chrome; its name and content are not) ----
  await soft("app window", async () => {
    if (!appId) {
      console.log("      (no installed app in host-web/apps — app window not walked)");
      return;
    }
    await page.evaluate((id) => window.__openAppById(id), appId);
    await page.locator("#windows .app-pane").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(1500);
    const titles = await page.locator("#windows .app-pane .pane-ctrl .icon-btn").evaluateAll((bs) => bs.map((b) => b.title));
    check(
      "window controls are labelled in English",
      titles.join(",") === "Minimize (keeps running),Maximize / restore,Close",
      titles.join(","),
    );
    await clean("app window + context chip");
    await page.locator("#windows .app-pane .pane-ctrl .icon-btn").last().click();
  });

  // ---- a design preview pane, seeded like design-pane-shot.mjs (English mock, so only chrome can be Vietnamese) ----
  await soft("design pane", async () => {
    const doc = (title) => ({
      style: ".w{padding:24px;color:var(--fg,#e8eef7);font-family:system-ui,sans-serif}",
      root: { t: "div", c: "w", txt: title },
    });
    const screens = [
      { id: "list", label: "List", doc: doc("Expenses") },
      { id: "add", label: "Add", doc: doc("Add an expense") },
    ];
    const fresh = await post("/design/save", {
      name: "Expense book",
      spec: "an expense book",
      screens,
      transitions: {},
      start: "list",
      flow: [],
    });
    const pane = page.locator(".design-pane");
    await pane.waitFor({ state: "visible", timeout: 8000 });
    await pane.locator(".design-stage iframe.app-frame").waitFor({ state: "attached", timeout: 8000 });
    await page.waitForTimeout(600);
    check(
      "design pane: draft state and build button in English",
      (await pane.locator(".design-status").innerText()).trim() === "Draft" &&
        (await pane.locator('[data-act="build-design"]').innerText()).trim() === "Build app",
    );
    await clean("design pane — draft");
    await post("/design/save", { id: fresh.id, status: "promoted", ownerChanges: ["Drop the share button"] });
    await page.waitForTimeout(900);
    check(
      "design pane: built state in English",
      (await pane.locator(".design-status").innerText()).trim() === "Sent to build" &&
        (await pane.locator(".design-foot").innerText()).includes("Built with a change not drawn here"),
    );
    await clean("design pane — sent to build");
    await pane.locator(".pane-ctrl .icon-btn").last().click();
  });

  // ---- the kernel's safe mode (it reads the language it remembered; the presentation never loads) ----
  await soft("safe mode", async () => {
    await page.goto(`http://localhost:${WEB_PORT}/?safe`, { waitUntil: "load" });
    await page.getByText("Safe mode").first().waitFor({ timeout: 6000 });
    check(
      "safe mode is in English",
      (await page.getByRole("button", { name: "Use this version" }).count()) >= 1 && (await page.getByText("Original (dev)").count()) >= 1,
    );
    await clean("safe mode");
  });

  // ---- a browser that has never opened the OS: nothing remembered locally, the language comes from the server ----
  await soft("first boot of a new browser", async () => {
    const p2 = await newPage();
    await p2.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
    await booted(p2);
    await p2.waitForTimeout(1500);
    check(
      "a new browser ends up in English too (command bar, status, scroll button)",
      (await p2.locator("#say-input").getAttribute("placeholder")) === "Message the assistant…" &&
        (await p2.locator("#may-status").innerText()) === "Idle" &&
        (await p2.locator(".scroll-end-btn").getAttribute("title")) === "Jump to latest",
    );
    await clean("home in a new browser", p2);
    await p2.context().close();
  });

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 240));
} catch (e) {
  check("run completed", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
