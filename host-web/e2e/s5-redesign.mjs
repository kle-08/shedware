// S5 Phase 3b end-to-end: a built skin is announced over SSE → the shell offers a preview →
// the owner previews it in an isolated iframe (real data) → signs to apply → the new skin
// becomes active after reload. Triggered via POST /redesign (bypasses the master LLM).
// Then a second device (a browser with empty storage): it takes the applied skin with no question, and follows
// when the first device goes back to the original (issue #55). Last, a skin is deleted from the list in Settings:
// it is gone from the orchestrator and from both devices, and the skin in use cannot be deleted (issue #95).
import { ISO_ENV } from "./iso.mjs";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
// The node that runs this script (its prefix also holds jco) — never a path from one machine.
const JCO = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8797,
  ORCH_PORT = 8892,
  DB = "/tmp/pai-s5-redesign.db";
rmSync(DB, { force: true });
const SKIN_STATE = "/tmp/pai-s5-redesign-skins";
rmSync(SKIN_STATE, { recursive: true, force: true });
mkdirSync(SKIN_STATE, { recursive: true });

const orch = spawn(`${JCO}/bin/node`, ["run.mjs"], {
  cwd: ORCH,
  env: {
    ...process.env,
    ...ISO_ENV,
    PORT: String(ORCH_PORT),
    PAI_DB: DB,
    PAI_NO_SERVICES: "1",
    PAI_SKIN_STATE: SKIN_STATE,
    PAI_ACTIVITY_LOG: "/tmp/pai-s5-redesign-activity.log",
    PAI_DEVICE_PUB: "/tmp/pai-s5-redesign.pub",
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

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
await ctx.addInitScript((u) => {
  try {
    localStorage.setItem("orchUrl", u);
  } catch {}
}, `http://localhost:${ORCH_PORT}`);
// Every event stream the page opens is kept, so a check can cut one (issue #105).
await ctx.addInitScript(() => {
  const Real = window.EventSource;
  window.__streams = [];
  window.EventSource = class extends Real {
    constructor(...args) {
      super(...args);
      window.__streams.push(this);
    }
  };
});
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => m.type() === "error" && logs.push("console: " + m.text()));
page.on("pageerror", (e) => logs.push("pageerror: " + e.message));

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 12000 });

  // Trigger a skin build on the orchestrator (bypasses the master).
  await fetch(`http://localhost:${ORCH_PORT}/redesign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "minimal" }),
  });

  // The shell receives the `skin` SSE event and offers a preview.
  const offer = page.getByRole("button", { name: "Preview" }).first();
  await offer.waitFor({ timeout: 15000 });
  check("shell offers a preview of the new skin", true);

  await offer.click();
  const frame = page.locator(".skin-preview iframe");
  await frame.waitFor({ timeout: 8000 });
  check("preview opens an isolated iframe shell", await page.locator(".skin-preview").isVisible());

  // The preview iframe boots the candidate skin against real data; its greeting carries the
  // mock skin's marker (✨ …), proving the preview shows the NEW look, not the current one.
  let previewMarked = false;
  try {
    const f = page.frameLocator(".skin-preview iframe");
    await f.locator(".hero .greet").waitFor({ timeout: 12000 });
    previewMarked = (await f.locator(".hero .greet").innerText()).includes("✨");
  } catch {}
  check("preview renders the candidate skin (marker greeting)", previewMarked);

  // Apply → the kernel confirm dialog (owner gesture → signature).
  await page.getByRole("button", { name: "Apply" }).click();
  const confirmBtn = page.getByRole("button", { name: "Confirm" });
  await confirmBtn.waitFor({ timeout: 6000 });
  check("Apply raises the kernel confirm (sign) dialog", true);
  await confirmBtn.click();
  await page.waitForTimeout(3500); // let sign + reload + reboot settle

  // After the signed apply + reload, the new skin is the active pointer and its marker shows.
  await page.locator("#stage.home .hero .greet").waitFor({ timeout: 15000 });
  const active = await page.evaluate(() => JSON.parse(localStorage.getItem("skin.active") || '"baseline"'));
  const vers = await page.evaluate(() => localStorage.getItem("skin.versions"));
  const applied = (await page.locator("#stage.home .hero .greet").innerText()).includes("✨");
  check(
    "signed apply makes the new skin active",
    active.startsWith("skin-") && applied,
    `active=${active} marked=${applied} vers=${vers} logs=${logs.slice(-4).join(" | ")}`,
  );

  // ---- a second device: the applied skin is the orchestrator's, so it follows with no question ----
  const served = await (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json();
  check("the orchestrator holds the applied skin", served.applied && served.applied.id === active, JSON.stringify(served.applied));
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 780 } });
  await ctx2.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  const page2 = await ctx2.newPage();
  page2.on("pageerror", (e) => logs.push("pageerror(2): " + e.message));
  let asked2 = false;
  const active2 = () => page2.evaluate(() => JSON.parse(localStorage.getItem("skin.active") || '"baseline"')).catch(() => "");
  const watchConfirm = setInterval(async () => {
    if (
      (await page2
        .getByRole("button", { name: "Confirm" })
        .count()
        .catch(() => 0)) > 0
    )
      asked2 = true;
  }, 200);
  await page2.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page2
    .waitForFunction((id) => JSON.parse(localStorage.getItem("skin.active") || '""') === id, active, { timeout: 15000 })
    .catch(() => {});
  await page2
    .locator("#stage.home .hero .greet")
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  await page2.waitForTimeout(1500);
  const marked2 = (
    await page2
      .locator("#stage.home .hero .greet")
      .innerText()
      .catch(() => "")
  ).includes("✨");
  check("a second device takes the applied skin", (await active2()) === active && marked2, `active=${await active2()} marked=${marked2}`);
  // The new browser asked to be paired; the first device shows the kernel's question about it. Not what is
  // checked here: answer no, so it does not cover the first device's screen.
  const pairAsk = page.getByText("Show the pairing code?");
  if (
    await pairAsk.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    )
  )
    await page.getByRole("button", { name: "Cancel" }).click();
  check(
    "…without being asked to approve it",
    !asked2 && (await page2.locator(`#may-thread .turn.skin-offer[data-skin="${active}"]`).count()) === 0,
  );

  // ---- one review at a time: the review frame is a whole shell, with its own offer card ----
  const redesign = (text) =>
    fetch(`http://localhost:${ORCH_PORT}/redesign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  const offerSkin = () => page.locator("#may-thread .turn.skin-offer").first().getAttribute("data-skin");
  const reviews = () => page.evaluate(() => document.querySelectorAll(".skin-preview").length);
  const reviewSrc = () => page.locator(".skin-preview iframe").getAttribute("src");
  const inner = page.frameLocator(".skin-preview iframe");
  await redesign("warm");
  await page.locator("#may-thread .turn.skin-offer").first().waitFor({ timeout: 15000 });
  const skinA = await offerSkin();
  await page.getByRole("button", { name: "Preview" }).first().click();
  await inner.locator("#may-thread .turn.skin-offer").first().waitFor({ timeout: 15000 });
  // Pressing "view" again from the chat INSIDE the review must not open a review in the review.
  await inner.getByRole("button", { name: "Preview" }).first().click();
  await page.waitForTimeout(600);
  const nested = await inner.locator(".skin-preview").count();
  check(
    "viewing the same skin from inside the review opens nothing",
    (await reviews()) === 1 && nested === 0,
    `top=${await reviews()} nested=${nested}`,
  );
  // A second skin arrives while the first is under review; viewing it from inside swaps the one review.
  await redesign("cool");
  await page.waitForFunction(
    (a) => {
      const t = document.querySelector("#may-thread .turn.skin-offer");
      return t && t.dataset.skin !== a;
    },
    skinA,
    { timeout: 15000 },
  );
  const skinB = await offerSkin();
  await inner.locator(`#may-thread .turn.skin-offer[data-skin="${skinB}"]`).waitFor({ timeout: 15000 });
  await inner.getByRole("button", { name: "Preview" }).first().click();
  await page
    .waitForFunction((b) => (document.querySelector(".skin-preview iframe")?.getAttribute("src") || "").includes(b), skinB, {
      timeout: 8000,
    })
    .catch(() => {});
  const src = await reviewSrc();
  check(
    "viewing another skin from inside the review swaps it (still one review)",
    (await reviews()) === 1 && String(src).includes(skinB) && (await inner.locator(".skin-preview").count()) === 0,
    `top=${await reviews()} src=${src}`,
  );
  // Dropping the skin under review, from the chat inside the review, closes the review.
  await inner.locator(`#may-thread .turn.skin-offer[data-skin="${skinB}"]`).waitFor({ timeout: 15000 });
  await inner.getByRole("button", { name: "Dismiss" }).first().click();
  await page.waitForFunction(() => !document.querySelector(".skin-preview"), null, { timeout: 8000 }).catch(() => {});
  const decided = await page.evaluate(
    (b) => JSON.parse(localStorage.getItem("skin.decisions") || "[]").some((d) => d.id === b && d.decision === "dismissed"),
    skinB,
  );
  check(
    "dropping the skin inside the review closes the review",
    (await reviews()) === 0 && decided,
    `top=${await reviews()} decided=${decided}`,
  );
  check(
    "the dropped offer is gone from the chat behind it",
    (await page.locator(`#may-thread .turn.skin-offer[data-skin="${skinB}"]`).count()) === 0,
  );
  // From the top shell: viewing a second skin while one is open replaces it.
  // The skin picker is opened from Settings → Configurations (no top-bar button).
  check("no skin or dock button on the top bar", (await page.locator("#skins-btn, #dock-cycle").count()) === 0);
  await page.locator(".rail-settings").click();
  await page.locator(".settings-tab").nth(1).click();
  const dockOpts = await page.locator('.seg[data-setting="dock"] .seg-opt').count();
  check("Settings offers the chat panel's four places", dockOpts === 4, `options=${dockOpts}`);
  await page.locator('.set-row[data-row="skins"] .set-btn').click();
  await page.locator(".skin-picker .skins-grid .set-btn").nth(1).waitFor({ timeout: 8000 });
  // Settings stays open under the picker: what was chosen there and not applied yet is not lost by a look at the skins.
  await page.keyboard.press("Escape");
  check(
    "the skins are picked in a dialog of their own; closing it leaves Settings as it was",
    (await page.locator(".skin-picker").count()) === 0 && (await page.locator(".settings-box").count()) === 1,
  );
  await page.locator('.set-row[data-row="skins"] .set-btn').click();
  await page.locator(".skin-picker .skins-grid .set-btn").nth(1).waitFor({ timeout: 8000 });
  await page.locator(".skin-picker .skins-grid .set-btn:not([disabled])").last().click();
  await page.locator(".skin-preview iframe").waitFor({ timeout: 8000 });
  check(
    "picking a skin opens one review and closes the picker and Settings",
    (await reviews()) === 1 && (await page.locator(".settings-box, .skin-picker").count()) === 0,
  );
  // "Use original" pressed inside the review hands the reload to the shell that owns the review.
  await inner.locator(".rail-settings").click();
  await inner.locator(".settings-tab").nth(1).click();
  await inner.locator('.set-row[data-row="skins"] .set-btn').click();
  await inner.locator(".skin-picker .skins-grid .set-btn").first().waitFor({ timeout: 8000 });
  await inner.locator(".skin-picker .skins-grid .set-btn").first().click();
  await page
    .waitForFunction(
      () => !document.querySelector(".skin-preview") && JSON.parse(localStorage.getItem("skin.active") || '""') === "baseline",
      null,
      { timeout: 12000 },
    )
    .catch(() => {});
  await page.locator("#stage.home .hero .greet").waitFor({ timeout: 15000 });
  const backToBase = !(await page.locator("#stage.home .hero .greet").innerText()).includes("✨");
  check("'use original' inside the review returns the whole shell to the original", (await reviews()) === 0 && backToBase);
  // The second device was open all along: it follows the first one back to the original.
  await page2
    .waitForFunction(() => JSON.parse(localStorage.getItem("skin.active") || '""') === "baseline", null, { timeout: 12000 })
    .catch(() => {});
  await page2
    .locator("#stage.home .hero .greet")
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  const base2 = !(
    await page2
      .locator("#stage.home .hero .greet")
      .innerText()
      .catch(() => "✨")
  ).includes("✨");
  const servedBase = (await (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json()).applied;
  check(
    "going back to the original is the orchestrator's choice too",
    servedBase && servedBase.id === "baseline",
    JSON.stringify(servedBase),
  );
  check(
    "the second device, left open, follows back to the original",
    (await active2()) === "baseline" && base2,
    `active=${await active2()}`,
  );
  // A device that chose its skin before skins were shared: its own pointer names a skin, the orchestrator
  // holds no signed choice. It signs for the skin it runs, with no question, and the other device follows.
  rmSync(`${SKIN_STATE}/active-skin.json`, { force: true });
  let asked1 = false;
  const watch1 = setInterval(async () => {
    if (
      (await page
        .getByRole("button", { name: "Confirm" })
        .count()
        .catch(() => 0)) > 0
    )
      asked1 = true;
  }, 200);
  await page.evaluate((id) => {
    localStorage.setItem("skin.active", JSON.stringify(id));
    localStorage.removeItem("skin.synced");
  }, active);
  // The second device will follow and reload: the GET /skins at the end of its boot says it has settled.
  const booted2 = page2
    .waitForResponse((r) => r.url().endsWith("/skins") && r.request().method() === "GET", { timeout: 30000 })
    .catch(() => null);
  await page.reload({ waitUntil: "load" });
  let old = null;
  for (let i = 0; i < 40 && !(old && old.id === active); i++) {
    await page.waitForTimeout(300);
    old = (await (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json()).applied;
  }
  clearInterval(watch1);
  check(
    "a skin chosen before skins were shared becomes the applied one, unasked",
    old && old.id === active && !asked1,
    JSON.stringify(old),
  );
  await page2
    .waitForFunction((id) => JSON.parse(localStorage.getItem("skin.active") || '""') === id, active, { timeout: 12000 })
    .catch(() => {});
  check("…and the other device follows it", (await active2()) === active, `active=${await active2()}`);

  // ---- deleting a skin (issue #95): asked for in the kernel's dialog, never the one in use, gone everywhere ----
  const known = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("skin.versions") || "[]").map((v) => v.id)).catch(() => []);
  const served2 = async () => (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json();
  const sourceStatus = async (id) => (await fetch(`http://localhost:${ORCH_PORT}/presentations/${id}/skin.js`)).status;
  // The skin that is deleted is the NEWEST build, and an older one stays that the second device never decided
  // on: were the deleted offer simply dropped, that older build would become "the newest" and be offered there.
  const GONE = skinB,
    KEPT = skinA;
  // The second device has to be past its boot: from here on, only the event can tell it about a deletion. A
  // mark on its page shows afterwards that it did not load again in between.
  await booted2;
  await page2.waitForTimeout(400);
  await page2.evaluate(() => (window.__stayed = true));
  const knewIt2 = (await known(page2)).includes(GONE); // it was open when that skin was built
  const offer2 = (id) => page2.locator(`#may-thread .turn.skin-offer${id ? `[data-skin="${id}"]` : ""}`);
  const offered2 = (await offer2(GONE).count()) === 1; // its boot offered the newest build, undecided there
  // Its load may have raised the pairing question on the first device again: answer no, it would cover the page.
  if (
    await page
      .getByText("Show the pairing code?")
      .waitFor({ timeout: 1500 })
      .then(
        () => true,
        () => false,
      )
  )
    await page.getByRole("button", { name: "Cancel" }).click();
  await page.locator(".rail-settings").click();
  await page.locator(".settings-tab").nth(1).click();
  await page.locator('.set-row[data-row="skins"] .set-btn').click();
  const row = (id) => page.locator(`.skin-picker .skins-grid .skin-card[data-skin="${id}"]`);
  await row(GONE).waitFor({ timeout: 8000 });
  const delButtons = async (id) => row(id).locator(".skin-del").count();
  check(
    "the skin in use and the original have no delete button; a skin not in use has one",
    (await delButtons(active)) === 0 && (await delButtons("baseline")) === 0 && (await delButtons(GONE)) === 1,
    `in use=${await delButtons(active)} original=${await delButtons("baseline")} other=${await delButtons(GONE)}`,
  );
  await row(GONE).locator(".skin-del").click();
  await page.getByRole("button", { name: "Confirm" }).waitFor({ timeout: 6000 });
  check("deleting a skin raises the kernel confirm (sign) dialog", true);
  await page.getByRole("button", { name: "Cancel" }).last().click();
  await page.waitForTimeout(500);
  check(
    "cancelling deletes nothing",
    (await row(GONE).count()) === 1 && (await served2()).stored.includes(GONE) && (await sourceStatus(GONE)) === 200,
  );
  await row(GONE).locator(".skin-del").click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await row(GONE)
    .waitFor({ state: "detached", timeout: 8000 })
    .catch(() => {});
  const afterDel = await served2();
  check(
    "a confirmed delete takes the skin out of the list, the offers and the orchestrator's store",
    (await row(GONE).count()) === 0 &&
      !afterDel.stored.includes(GONE) &&
      !afterDel.pending.some((p) => p.id === GONE) &&
      (await sourceStatus(GONE)) === 404 &&
      !(await known(page)).includes(GONE),
    `rows=${await row(GONE).count()} stored=${JSON.stringify(afterDel.stored)} source=${await sourceStatus(GONE)}`,
  );
  check(
    "the other skins stay: in the list and in the store",
    (await row(KEPT).count()) === 1 &&
      (await row(active).count()) === 1 &&
      afterDel.stored.includes(KEPT) &&
      afterDel.stored.includes(active),
  );
  const refused = await (
    await fetch(`http://localhost:${ORCH_PORT}/skin/delete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: KEPT, signature: "" }),
    })
  ).json();
  check("a delete with no signature is refused by the orchestrator", refused.ok === false && (await sourceStatus(KEPT)) === 200);
  await page2
    .waitForFunction((id) => !JSON.parse(localStorage.getItem("skin.versions") || "[]").some((v) => v.id === id), GONE, { timeout: 8000 })
    .catch(() => {});
  const stayed2 = await page2.evaluate(() => window.__stayed === true).catch(() => false);
  check(
    "the second device, left open, forgets the deleted skin on the event (no reload)",
    knewIt2 && stayed2 && !(await known(page2)).includes(GONE),
    `knew=${knewIt2} stayed=${stayed2}`,
  );
  check(
    "…and its card offering that skin is taken away",
    offered2 && (await offer2(GONE).count()) === 0,
    `offered before=${offered2} cards now=${await offer2(GONE).count()}`,
  );
  // A device that was away when the skin was deleted: its own list still names it. Its Settings do not, and its
  // boot does not take the build before the deleted one for a new skin.
  await page2.evaluate((id) => {
    const list = JSON.parse(localStorage.getItem("skin.versions") || "[]");
    list.push({ id, label: "cool", url: "gone", status: "proposed", origin: "master" });
    localStorage.setItem("skin.versions", JSON.stringify(list));
  }, GONE);
  const rebooted2 = page2
    .waitForResponse((r) => r.url().endsWith("/skins") && r.request().method() === "GET", { timeout: 30000 })
    .catch(() => null);
  await page2.reload({ waitUntil: "load" });
  await page2.locator("#stage.home .hero .greet").waitFor({ timeout: 15000 });
  await rebooted2; // the boot's own question about skins: offers are made right after its answer
  await page2.waitForTimeout(600);
  const served3 = await served2();
  check(
    "the orchestrator still names the deleted skin as the last build, and no longer offers it",
    served3.latest === GONE && !served3.pending.some((p) => p.id === GONE) && served3.pending[0]?.id === KEPT,
    `latest=${served3.latest} pending=${JSON.stringify(served3.pending.map((p) => p.id))}`,
  );
  check(
    "a device that was away is not offered the build before the deleted one as a new skin",
    (await offer2().count()) === 0,
    `cards=${await offer2().count()} for=${await offer2()
      .first()
      .getAttribute("data-skin", { timeout: 500 })
      .catch(() => "-")}`,
  );
  // A skin's small picture (the gate takes one when a real skin is built): shown on its card, when it has one.
  {
    const jpeg = await page2.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 48;
      c.height = 30;
      return c.toDataURL("image/jpeg").split(",")[1];
    });
    writeFileSync(join(ISO_ENV.PAI_DATA_DIR, "registry", "presentations", KEPT, "preview.jpg"), Buffer.from(jpeg, "base64"));
  }
  await page2.locator("#settings-btn").click();
  await page2.locator(".settings-tab").nth(1).click();
  await page2.locator('.set-row[data-row="skins"] .set-btn').click();
  const row2 = (id) => page2.locator(`.skin-picker .skins-grid .skin-card[data-skin="${id}"]`);
  await row2(KEPT).waitFor({ timeout: 8000 });
  const drawn = (id) =>
    row2(id)
      .locator(".skin-thumb img")
      .evaluateAll((imgs) => imgs.map((i) => i.complete && i.naturalWidth));
  await page2
    .waitForFunction(
      (id) => ["baseline", id].every((x) => document.querySelector(`.skin-card[data-skin="${x}"] .skin-thumb img`)?.naturalWidth > 0),
      KEPT,
      { timeout: 6000 },
    )
    .catch(() => {});
  {
    // The skins that come with the code: listed with nothing built, each with its picture and its name, none
    // with a delete button; the orchestrator serves their source.
    const bundled = (await (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json()).bundled || [];
    const first = bundled[0]?.id;
    const cards = await page2.evaluate(
      (list) =>
        list.map(({ id }) => {
          const card = document.querySelector(`.skin-picker .skin-card[data-skin="${id}"]`);
          return {
            title: card?.querySelector(".skin-card-title")?.textContent || "",
            del: card ? card.querySelectorAll(".skin-del").length : -1,
          };
        }),
      bundled,
    );
    await page2
      .waitForFunction((id) => document.querySelector(`.skin-card[data-skin="${id}"] .skin-thumb img`)?.naturalWidth > 0, first, {
        timeout: 6000,
      })
      .catch(() => {});
    check(
      "the skins that come with the code are listed under their names, with a picture, and cannot be deleted",
      bundled.length > 0 &&
        cards.every((c, i) => c.del === 0 && [bundled[i].name.en, bundled[i].name.vi].includes(c.title)) &&
        (await drawn(first)).join() === "480" &&
        (await sourceStatus(first)) === 200,
      JSON.stringify(cards),
    );
  }
  check(
    "a skin's card shows its picture when it has one (the built-in look has one too), and an empty frame when it has none",
    (await drawn(KEPT)).join() === "48" && (await drawn(active)).length === 0 && (await drawn("baseline")).join() === "480",
    `${await drawn(KEPT)} | ${await drawn(active)}`,
  );
  const fits = await page2.evaluate(() => {
    const strip = document.querySelector(".skin-picker .skin-strip");
    const cards = [...strip.querySelectorAll(".skin-card")].map((c) => c.getBoundingClientRect());
    const box = strip.getBoundingClientRect();
    return {
      inView: cards.filter((r) => r.left >= box.left - 1 && r.right <= box.right + 1).length,
      all: cards.length,
      slides: strip.scrollWidth > strip.clientWidth,
    };
  });
  check(
    "the cards are in one row, four in view at most, and the row slides when there are more",
    fits.inView >= 1 && fits.inView <= 4 && fits.slides === fits.all > fits.inView,
    JSON.stringify(fits),
  );
  check(
    "…and does not list the deleted skin, though its own storage still names it; the others are listed",
    (await known(page2)).includes(GONE) && (await row2(GONE).count()) === 0 && (await row2(active).count()) === 1,
    `kept in its own storage=${(await known(page2)).includes(GONE)} rows=${await row2(GONE).count()}`,
  );
  // The same row in the chat, when the assistant asks for it (its show_skins): it slides sideways, and changes nothing.
  await page2.keyboard.press("Escape"); // the picker
  await page2.keyboard.press("Escape"); // Settings under it
  const inChat = await page2.evaluate(async (kept) => {
    const { handleResult } = await import("/js/chat.js");
    await handleResult({ tool: "show_skins", status: "show_skins" });
    await handleResult({ tool: "show_skins", status: "show_skins" }); // asked twice: still one card
    const strip = document.querySelector("#may-thread .turn.skin-choices .skin-strip");
    for (let i = 0; i < 60 && !strip?.querySelector(".skin-card"); i++) await new Promise((r) => setTimeout(r, 100));
    const style = getComputedStyle(strip);
    const cards = [...strip.querySelectorAll(".skin-card")];
    const wide = cards.reduce((w, c) => w + c.getBoundingClientRect().width, 0);
    const chat = document.querySelector("#may").getBoundingClientRect();
    const got = {
      cards: document.querySelectorAll("#may-thread .turn.skin-choices").length,
      listed: !!strip.querySelector(`.skin-card[data-skin="${kept}"]`) && !!strip.querySelector('.skin-card[data-skin="baseline"]'),
      oneRow: style.display === "flex" && style.flexWrap === "nowrap" && /auto|scroll/.test(style.overflowX),
      top: new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top))).size,
      slides: strip.scrollWidth > strip.clientWidth,
      wider: wide > strip.clientWidth,
      inside: chat.width === 0 || strip.getBoundingClientRect().right <= chat.right + 1,
    };
    strip.querySelector(`.skin-card[data-skin="${kept}"] .set-btn`).click();
    return got;
  }, KEPT);
  check(
    "asked by the assistant, the skins are shown in the chat: one card, one row that slides sideways when it is too wide, inside the chat",
    inChat.cards === 1 && inChat.listed && inChat.oneRow && inChat.top === 1 && inChat.slides === inChat.wider && inChat.inside,
    JSON.stringify(inChat),
  );
  await page2
    .locator(".skin-preview iframe")
    .waitFor({ timeout: 8000 })
    .catch(() => {});
  check("picking one there opens its review", (await page2.locator(".skin-preview").count()) === 1);
  {
    // A bundled skin on a device that never saw it: the review runs that skin, not the built-in look under its name.
    const first = (await (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json()).bundled[0].id;
    await page2.evaluate((id) => document.querySelector(`#may-thread .skin-strip .skin-card[data-skin="${id}"] .set-btn`).click(), first);
    await page2
      .waitForFunction((id) => (document.querySelector(".skin-preview iframe")?.getAttribute("src") || "").includes(id), first, {
        timeout: 8000,
      })
      .catch(() => {});
    let ran = null;
    for (let i = 0; i < 80 && ran !== first; i++) {
      const frame = page2.frames().find((f) => f.url().includes(`skin=${first}`));
      ran = frame ? await frame.evaluate(async () => (await import("/js/state.js")).S._renderedSkinId).catch(() => null) : null;
      if (ran !== first) await page2.waitForTimeout(150);
    }
    check("the review of a bundled skin runs that skin", ran === first, String(ran));
  }
  clearInterval(watchConfirm);
  await ctx2.close();
  // ---- the card of a skin build (issue #101) ----
  // A skin is not an app: its build was on no list, so the chat's build card took it for finished and said
  // "Done" twenty seconds after it began.
  {
    const started = await (await redesign("named for the list")).json();
    check('a skin build is named "@skin" for the build card', started.app_id === "@skin", JSON.stringify(started));
    await page.locator("#may-thread .turn.skin-offer").first().waitFor({ timeout: 15000 });
    const listed = await (await fetch(`http://localhost:${ORCH_PORT}/building`)).json();
    check("once it is over it is on no list of what is building", !listed.building.includes("@skin"), JSON.stringify(listed));
    // The card as the chat draws it for that answer, then the question it asks every twenty seconds.
    const toasts = () => page.evaluate(() => [...document.querySelectorAll(".toasts > *")].map((n) => n.textContent).join(" | "));
    await page.evaluate(async (r) => {
      for (const n of document.querySelectorAll(".toasts > *")) n.remove();
      const { handleResult } = await import("/js/chat.js");
      await handleResult(r);
    }, started);
    const card = await page.evaluate(() => ({
      there: !!document.querySelector("#may-thread .build-card"),
      stop: !!document.querySelector("#may-thread .build-card .build-cancel"),
    }));
    check("the chat shows a build card for it, with no stop button", card.there && !card.stop, JSON.stringify(card));
    await page.evaluate(async () => (await import("/js/chat.js")).reconcileBuildCard());
    await page.waitForTimeout(400);
    check(
      'a skin build that is over takes its card away without a "Done"',
      (await page.locator("#may-thread .build-card").count()) === 0 && !/Done/.test(await toasts()),
      await toasts(),
    );
  }

  // ---- a skin built while the device was away (issue #105) ----
  // The live event is lost with the connection; the card must come when the connection is back, with no reload.
  {
    const waiting = async () => (await (await fetch(`http://localhost:${ORCH_PORT}/skins`)).json()).pending || [];
    const before = (await waiting())[0]?.id || null;
    await page.evaluate(() => (window.__noReload = true));
    // The stream is cut the way a phone's is when it leaves the browser: closed, with nothing said.
    await page.evaluate(() => window.__streams.at(-1).close());
    await redesign("built while away");
    let built = null;
    for (let i = 0; i < 60 && !built; i++) {
      await new Promise((res) => setTimeout(res, 500));
      const now = (await waiting())[0]?.id || null;
      if (now && now !== before) built = now;
    }
    await page.waitForTimeout(500);
    const missed = await page.locator(`#may-thread .turn.skin-offer[data-skin="${built}"]`).count();
    // …and found cut when the device is back: the kernel opens it again.
    await page.evaluate(() => window.__streams.at(-1).onerror());
    let offered = 0;
    for (let i = 0; i < 40 && !offered; i++) {
      await page.waitForTimeout(500);
      offered = await page.locator(`#may-thread .turn.skin-offer[data-skin="${built}"]`).count();
    }
    check(
      "a skin was built while the device was away, and its event did not arrive",
      !!built && missed === 0,
      `built=${built} missed=${missed}`,
    );
    check(
      "back in reach, the device offers that skin with no reload",
      offered === 1 && (await page.evaluate(() => window.__noReload === true)),
      `cards=${offered}`,
    );
    // Asked again (the page comes back on screen), the card is not drawn a second time.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(800);
    check("…and only once", (await page.locator(`#may-thread .turn.skin-offer[data-skin="${built}"]`).count()) === 1);
  }
  check("no page errors", logs.filter((l) => l.startsWith("pageerror")).length === 0, logs.slice(-3).join(" | "));
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  await browser.close();
  web.kill();
  orch.kill();
  rmSync(DB, { force: true });
  rmSync("/tmp/pai-s5-redesign.pub", { force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
