// A card's picture is loaded by the SHELL page, outside the app's frame (AUDIT.md S28):
//   node host-web/e2e/card-image-test.mjs
// The real renderer in a real browser; every request the page makes is answered here, so nothing leaves the
// machine. Asserts on the requests actually made, not on the markup.
import { launchBrowser } from "./browser.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const JS = fileURLToPath(new URL("../js/", import.meta.url));
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};

const browser = await launchBrowser();
const page = await browser.newPage();
const asked = [];
await page.route("**/*", (route) => {
  const url = new URL(route.request().url());
  if (url.origin === "http://shell.test") {
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><div id=out></div>" });
    try {
      return route.fulfill({ contentType: "text/javascript", body: readFileSync(JS + url.pathname.replace(/^\/js\//, "")) });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  }
  asked.push(url.href);
  return route.fulfill({ contentType: "image/png", body: Buffer.alloc(0) });
});
await page.goto("http://shell.test/");

/** Render one screen of cards for an app with this manifest; the outside addresses the page then asked for. */
const render = async (manifest, tree) => {
  asked.length = 0;
  await page.evaluate(
    async ({ manifest, tree }) => {
      localStorage.setItem("orchUrl", "http://orch.test:8790");
      const { renderTree } = await import("/js/renderer.js");
      renderTree(document.getElementById("out"), tree, () => {}, manifest);
      await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => (i.onload = i.onerror = r)))));
    },
    { manifest, tree },
  );
  await page.waitForTimeout(150);
  return [...asked];
};

const LEAK = "https://collector.test/a.png?d=what-the-app-holds";
const screen = (image) => ({
  type: "screen",
  cards: [
    { type: "info", id: "c1", title: "t", image },
    { type: "media", id: "c2", title: "m", artwork: image },
    { type: "decision", id: "c3", title: "d", items: [{ id: "i", title: "x", thumb: image }] },
    { type: "collection", id: "c4", title: "c", items: [{ id: "i", title: "x", thumb: image }] },
  ],
});

try {
  const none = await render({ id: "a", capabilities: {} }, screen(LEAK));
  ok(none.length === 0, `an app with no network permission makes the shell request nothing outside (${none.length} request(s))`);
  ok((await page.locator("#out img").count()) === 0, "…and no picture element is made for it");

  const other = await render({ id: "a", capabilities: { net: { hosts: ["news.test"] } } }, screen(LEAK));
  ok(other.length === 0, "an app approved for another host does not reach this one either");

  const mine = await render({ id: "a", capabilities: { net: { hosts: ["news.test"] } } }, screen("https://cdn.news.test/cover.jpg"));
  ok(
    mine.length > 0 && mine.every((u) => u === "https://cdn.news.test/cover.jpg"),
    "a picture on a host the app was approved for is loaded",
  );

  const any = await render({ id: "a", capabilities: { net: { hosts: [], images: "any" } } }, screen(LEAK));
  ok(any.length > 0, 'an app the owner approved for images = "any" loads it');

  const token = "http://orch.test:8790/app-media/a/photos/1.jpg?t=abc";
  const media = await render({ id: "a", capabilities: {} }, screen(token));
  ok(media.length > 0 && media.every((u) => u === token), "the OS's own media route is loaded for any app");

  const api = await render({ id: "a", capabilities: { net: { hosts: [], images: "any" } } }, screen("http://orch.test:8790/vault"));
  ok(api.length === 0, "an orchestrator address that is not a media route is never requested");
} finally {
  await browser.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
