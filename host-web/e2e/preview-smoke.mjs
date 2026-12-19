// M1 verify: launchPreview renders static view-tree+CSS screens (no WASM) and a click navigates screens.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const OUT1 = "/tmp/preview-screen1.png",
  OUT2 = "/tmp/preview-screen2.png";

const server = spawn("node", ["serve.mjs", "0"], { cwd: HOST_WEB });
const port = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("server timeout")), 5000);
  server.stdout.on("data", (d) => {
    const m = d.toString().match(/serving at http:\/\/localhost:(\d+)/);
    if (m) {
      clearTimeout(t);
      res(m[1]);
    }
  });
});

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 500, height: 700 }, deviceScaleFactor: 2 });
// This script needs only the web server. Point the shell at a port nothing listens on, so that it never talks
// to an orchestrator that happens to run on this machine (it used to pair itself with the owner's live one,
// and its frames got mixed up with that one's widgets).
await ctx.addInitScript(() => {
  try {
    localStorage.setItem("orchUrl", "http://127.0.0.1:9");
  } catch {}
});
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("PAGEERR", e.message));
let ok = false;
try {
  await page.goto(`http://localhost:${port}`, { waitUntil: "load" });
  await page.evaluate(async () => {
    const { launchPreview } = await import("/js/sandbox.js");
    const mount = document.createElement("div");
    mount.style.cssText = "position:fixed;inset:0";
    document.body.append(mount);
    const S = (title, action, label, color) => ({
      style: `.wrap{padding:40px;font:600 24px system-ui;color:#fff;height:100%;box-sizing:border-box}.btn{margin-top:24px;padding:12px 20px;background:${color};color:#07111f;border-radius:10px;cursor:pointer;display:inline-block;font-size:16px}`,
      root: {
        t: "div",
        c: "wrap",
        ch: [
          { t: "div", txt: title },
          { t: "button", c: "btn", x: { click: action }, txt: label },
        ],
      },
    });
    const preview = {
      start: "home",
      transitions: { go: "detail", back: "home" },
      screens: [
        { id: "home", doc: S("MÀN HOME (preview)", "go", "Đi tới chi tiết →", "#5b8dee") },
        { id: "detail", doc: S("MÀN CHI TIẾT ✓ (đã chuyển)", "back", "← Về home", "#06d6a0") },
      ],
    };
    window.__pv = await launchPreview({ id: "__preview__", capabilities: {} }, preview, { mount, theme: null });
  });
  const frame = () =>
    page
      .frames()
      .filter((f) => f !== page.mainFrame())
      .pop(); // the preview is the frame added last
  await page.waitForTimeout(600);
  await page.screenshot({ path: OUT1 });
  // Click the nav button INSIDE the sandboxed iframe → should switch to the detail screen.
  await frame().getByText("Đi tới chi tiết").click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: OUT2 });
  const onDetail = await frame().getByText("đã chuyển").count();
  ok = onDetail > 0;
  console.log(ok ? "PASS: click navigated to detail screen" : "FAIL: did not navigate");
} catch (e) {
  console.log("ERROR", String(e).split("\n")[0]);
} finally {
  await browser.close();
  server.kill();
}
console.log("shots:", OUT1, OUT2);
process.exit(ok ? 0 : 1);
