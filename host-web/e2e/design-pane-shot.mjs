// The design-preview pane in a real browser: a throwaway orchestrator (own DB + own designs folder, so the
// owner's drafts are never touched) gets a mock draft → the shell opens the pane → checks + screenshots.
// Usage: [SKIN=<skin.js>] node design-pane-shot.mjs [outDir]   (screenshots only when outDir is given)
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8817,
  ORCH_PORT = 8818;
const DIR = mkdtempSync(join(tmpdir(), "pai-dsg-"));
const OUT = process.argv[2] || "";
if (OUT) mkdirSync(OUT, { recursive: true });
const orchUrl = `http://localhost:${ORCH_PORT}`;

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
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

// A mock "expense book" draft: three screens of an ordinary app, drawn with the view-tree the designer emits.
const CSS = `.w{padding:22px 24px;color:var(--fg,#e8eef7);font-family:system-ui,sans-serif}.top{display:flex;justify-content:space-between;align-items:center}
.h{font-size:21px;font-weight:750}.sub{font-size:12.5px;opacity:.6;margin-top:3px}.btn{padding:8px 14px;border-radius:10px;background:var(--accent,#5b8dee);color:#07111f;font-weight:650;font-size:13px}
.sum{margin-top:18px;padding:18px;border-radius:14px;background:rgba(127,127,127,.12)}.big{font-size:30px;font-weight:800;margin-top:4px}
.row{display:flex;justify-content:space-between;padding:13px 2px;border-bottom:1px solid rgba(127,127,127,.2);font-size:14px}.amt{font-weight:650}
.f{margin-top:16px}.lab{font-size:12px;opacity:.6;margin-bottom:6px}.inp{padding:11px 12px;border-radius:10px;border:1px solid rgba(127,127,127,.3);font-size:14px}
.bars{display:flex;gap:14px;align-items:flex-end;height:150px;margin-top:22px}.bar{flex:1;border-radius:8px 8px 0 0;background:var(--accent,#5b8dee)}
.b1{height:28%}.b2{height:60%}.b3{height:44%}.b4{height:90%}.b5{height:72%}.b6{height:38%}`;
const txt = (c, s) => ({ t: "div", c, txt: s });
const row = (a, b) => ({ t: "div", c: "row", ch: [txt("", a), txt("amt", b)] });
const screens = [
  {
    id: "list",
    label: "Danh sách",
    doc: {
      style: CSS,
      root: {
        t: "div",
        c: "w",
        ch: [
          { t: "div", c: "top", ch: [{ t: "div", ch: [txt("h", "Sổ chi tiêu"), txt("sub", "Tháng 12")] }, txt("btn", "+ Thêm khoản chi")] },
          { t: "div", c: "sum", ch: [txt("sub", "Đã chi tháng này"), txt("big", "4.280.000 ₫")] },
          row("Đi chợ", "320.000 ₫"),
          row("Xăng xe", "150.000 ₫"),
          row("Cà phê", "45.000 ₫"),
          row("Tiền điện", "780.000 ₫"),
        ],
      },
    },
  },
  {
    id: "add",
    label: "Thêm khoản chi",
    doc: {
      style: CSS,
      root: {
        t: "div",
        c: "w",
        ch: [
          txt("h", "Thêm khoản chi"),
          { t: "div", c: "f", ch: [txt("lab", "Số tiền"), txt("inp", "120.000 ₫")] },
          { t: "div", c: "f", ch: [txt("lab", "Nhóm"), txt("inp", "Ăn uống")] },
          { t: "div", c: "f", ch: [txt("lab", "Ghi chú"), txt("inp", "Bữa trưa")] },
          { t: "div", c: "f", ch: [txt("btn", "Lưu khoản chi")] },
        ],
      },
    },
  },
  {
    id: "stats",
    label: "Thống kê",
    doc: {
      style: CSS,
      root: {
        t: "div",
        c: "w",
        ch: [
          { t: "div", c: "top", ch: [txt("h", "Thống kê"), txt("btn", "Chia sẻ")] },
          { t: "div", c: "bars", ch: [1, 2, 3, 4, 5, 6].map((n) => ({ t: "div", c: "bar b" + n })) },
          row("Ăn uống", "1.920.000 ₫"),
          row("Đi lại", "860.000 ₫"),
          row("Hoá đơn", "1.500.000 ₫"),
        ],
      },
    },
  },
];

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1300, height: 820 }, deviceScaleFactor: 1 });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, orchUrl);
if (process.env.SKIN) {
  // Run under a built skin: register + activate it the way an applied skin is (source cached locally).
  await ctx.addInitScript(
    (src) => {
      try {
        if (!localStorage.getItem("skin.active")) {
          localStorage.setItem(
            "skin.versions",
            JSON.stringify([{ id: "skin-under-test", label: "t", url: "x", status: "good", origin: "master" }]),
          );
          localStorage.setItem("skin.src.skin-under-test", src);
          localStorage.setItem("skin.active", JSON.stringify("skin-under-test"));
        }
      } catch {}
    },
    readFileSync(process.env.SKIN, "utf8"),
  );
}
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
const shot = async (name) => {
  if (OUT) await page.screenshot({ path: join(OUT, name + ".png") });
};
const pane = page.locator(".design-pane");
const build = pane.locator('[data-act="build-design"]');
const soft = async (n, fn) => {
  try {
    check(n, await fn());
  } catch (e) {
    check(n, false, String(e).split("\n")[0].slice(0, 120));
  }
};

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator("#rail .wsitem").first().waitFor({ state: "attached", timeout: 12000 });
  await page.waitForTimeout(800); // SSE connected

  // 1) a from-scratch draft → the pane opens by itself
  const fresh = await post("/design/save", {
    name: "Sổ chi tiêu",
    spec: "app sổ chi tiêu",
    screens,
    transitions: {},
    start: "list",
    flow: [],
  });
  await pane.waitFor({ state: "visible", timeout: 8000 });
  await pane.locator(".design-stage iframe.app-frame").waitFor({ state: "attached", timeout: 8000 });
  await page.waitForTimeout(700);
  check("pane opens with the mock rendered", (await pane.count()) === 1);
  await soft(
    "one tab per screen, first one active",
    async () =>
      (await pane.locator(".design-tab").count()) === 3 && (await pane.locator(".design-tab.active").innerText()).includes("Danh sách"),
  );
  await soft(
    "build button is a styled control with a plain label",
    async () =>
      (await build.count()) === 1 &&
      !/\bok\b/i.test(await build.innerText()) &&
      (await build.evaluate(
        (b) => getComputedStyle(b).borderRadius !== "0px" && getComputedStyle(b).backgroundColor !== "rgb(239, 239, 239)",
      )),
  );
  await soft(
    "status says it is a draft",
    async () =>
      (await pane.locator(".design-status").count()) === 1 && (await pane.locator(".design-status").innerText()).trim().length > 0,
  );
  await shot("1-draft");
  await pane.locator(".design-tab").nth(2).click();
  await page.waitForTimeout(500);
  await soft("clicking a tab switches the screen", async () => (await pane.locator(".design-tab.active").innerText()).includes("Thống kê"));
  await shot("2-third-screen");
  await soft("bars stay inside the pane", () =>
    pane.evaluate((p) => {
      const r = p.getBoundingClientRect();
      const xs = [...p.querySelectorAll(".design-bar, .design-foot")];
      return (
        xs.length === 2 &&
        xs.every((x) => {
          const b = x.getBoundingClientRect();
          return b.left >= r.left - 1 && b.right <= r.right + 1 && x.scrollWidth <= x.clientWidth + 1;
        })
      );
    }),
  );

  // 2) built from chat with a change riding along → the pane says so
  await post("/design/save", { id: fresh.id, status: "promoted", ownerChanges: ["Bỏ nút chia sẻ ở màn thống kê"] });
  await page.waitForTimeout(900);
  await soft("a built draft shows the change it was built with", async () =>
    (await pane.locator(".design-foot").innerText()).includes("Bỏ nút chia sẻ ở màn thống kê"),
  );
  await soft(
    "a built draft is marked as built",
    async () => (await pane.locator(".design-status.ok").count()) === 1 && (await build.getAttribute("data-kind")) === "again",
  );
  await shot("3-built-with-change");
  await pane.locator(".pane-ctrl .icon-btn").last().click();

  // 3) a change drawn on top of an installed app → changed screens are marked, the button says update
  await post("/design/save", {
    name: "Sổ chi tiêu",
    spec: "thêm màn thống kê",
    targetAppId: "so-chi-tieu",
    basedOn: "0.1.4",
    changed: ["stats"],
    screens,
    transitions: {},
    start: "list",
    flow: [],
  });
  await page.locator(".design-pane .design-tab.changed").waitFor({ state: "visible", timeout: 8000 });
  await page.waitForTimeout(700);
  await soft("changed screens are marked", async () => (await pane.locator(".design-tab.changed").count()) === 1);
  await soft("a change to an app is labelled as an update", async () => (await build.getAttribute("data-kind")) === "update");
  await shot("4-change-to-app");

  // 4) narrow pane: nothing spills
  await pane.evaluate((p) => {
    p.style.width = "380px";
  });
  await page.waitForTimeout(600);
  await soft(
    "narrow: the pane really is narrow and the status label gives way",
    async () => (await pane.evaluate((p) => p.getBoundingClientRect().width)) <= 381 && !(await pane.locator(".design-status").isVisible()),
  );
  await soft("narrow: tabs scroll instead of pushing the bar wider", () =>
    pane.evaluate((p) => {
      const b = p.querySelector(".design-bar");
      return b.scrollWidth <= b.clientWidth + 1;
    }),
  );
  await soft("narrow: the build button stays inside the pane", () =>
    pane.evaluate((p) => {
      const r = p.getBoundingClientRect();
      const b = p.querySelector('[data-act="build-design"]').getBoundingClientRect();
      return b.right <= r.right + 1 && b.left >= r.left - 1;
    }),
  );
  await shot("5-narrow");
  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 200));
} catch (e) {
  check("run completed", false, String(e).split("\n")[0]);
  await shot("error");
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DIR, { recursive: true, force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
