// The shared folder's grid shows PREVIEWS, not originals. In a throwaway box with its own local file store:
// an image uploaded through the shell gets a preview at once, and the grid then loads only that; an image
// that has none (uploaded before previews existed) is loaded in full once, and its preview is kept for the
// next visit; a preview that is unsigned or is not an image is refused; deleting the file removes it.
// Needs Chrome.   node host-web/e2e/file-thumb-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8851,
  ORCH_PORT = 8852;
const DIR = mkdtempSync(join(tmpdir(), "pai-file-thumb-"));
const O = `http://localhost:${ORCH_PORT}`;

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

let orch, web, browser;
try {
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, "t.db"),
      PAI_BLOB_DIR: join(DIR, "blobs"), // the box's own file store (its key folder has no bucket settings)
      PAI_DEVICE_PUB: join(DIR, "device.pub"),
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });

  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, O);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const seen = []; // "<METHOD> <path>" of every request to the orchestrator's file routes
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/file/") || u.pathname === "/upload") seen.push(`${r.method()} ${u.pathname}`);
  });
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });

  // A photo-like image made in the page: large enough that its preview is clearly smaller.
  const upload = (how) =>
    page.evaluate(
      async ({ how, O }) => {
        const cv = document.createElement("canvas");
        cv.width = 1600;
        cv.height = 1200;
        const g = cv.getContext("2d");
        for (let i = 0; i < 4000; i++) {
          g.fillStyle = `hsl(${(i * 37) % 360} 70% ${30 + (i % 50)}%)`;
          g.fillRect((i * 97) % 1600, (i * 61) % 1200, 60, 60);
        }
        const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
        const file = new File([blob], `${how}.png`, { type: "image/png" });
        if (how === "shell") {
          const { uploadFile } = await import("/js/files-ui.js");
          const r = await uploadFile(file);
          return { ...r, size: blob.size };
        }
        // As an image uploaded before previews existed: the bytes only, no preview sent.
        const { OS } = await import("/js/kernel.js");
        const buf = await file.arrayBuffer();
        const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
        const q = new URLSearchParams({ name: file.name, mime: file.type, sig: await OS.sign(`upload:${hash}`) });
        const r = await (
          await fetch(`${O}/upload?${q}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: buf })
        ).json();
        return { ...r, size: blob.size };
      },
      { how, O },
    );
  const thumbOf = (id) =>
    page.evaluate(
      async ({ id, O }) => {
        const r = await fetch(`${O}/file/thumb/${id}?v=t${Math.random()}`);
        return { status: r.status, type: r.headers.get("content-type"), size: (await r.arrayBuffer()).byteLength };
      },
      { id, O },
    );
  const waitThumb = async (id) => {
    for (let i = 0; i < 40; i++) {
      const t = await thumbOf(id);
      if (t.status === 200) return t;
      await page.waitForTimeout(150);
    }
    return thumbOf(id);
  };
  const showFolder = async () => {
    await page.evaluate(async () => (await import("/js/files-ui.js")).renderFiles());
    await page
      .locator("#files-grid canvas.file-thumb")
      .first()
      .waitFor({ state: "attached", timeout: 8000 })
      .catch(() => {});
    await page.waitForTimeout(600);
  };

  const a = await upload("shell");
  ok(a.ok === true && !!a.file_id, "an image is uploaded through the shell", JSON.stringify(a).slice(0, 200));
  const ta = await waitThumb(a.file_id);
  ok(ta.status === 200 && ta.type === "image/webp", "its preview is kept at once", JSON.stringify(ta));
  ok(
    ta.size > 0 && ta.size < a.size / 2 && ta.size < 200 * 1024,
    "the preview is a fraction of the original",
    `${ta.size} of ${a.size} bytes`,
  );

  // An SVG is still drawn as a picture, and opened by itself its script does not run on the orchestrator's address.
  const svg = await page.evaluate(async (O) => {
    const { OS } = await import("/js/kernel.js");
    const src =
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/><script>document.documentElement.setAttribute("data-ran","1")</` +
      `script></svg>`;
    const buf = new TextEncoder().encode(src);
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const q = new URLSearchParams({ name: "logo.svg", mime: "image/svg+xml", sig: await OS.sign(`upload:${hash}`) });
    const r = await (
      await fetch(`${O}/upload?${q}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: buf })
    ).json();
    const img = new Image();
    img.src = `${O}/file/blob/${r.file_id}`;
    await img.decode().catch(() => {});
    return { id: r.file_id, width: img.naturalWidth };
  }, O);
  ok(svg.width === 40, "an SVG file is drawn as a picture", JSON.stringify(svg));
  const alone = await ctx.newPage();
  await alone.goto(`${O}/file/blob/${svg.id}`);
  const root = await alone.evaluate(() => [document.documentElement.nodeName, document.documentElement.getAttribute("data-ran")]);
  ok(root[0] === "svg" && root[1] === null, "opened by itself, its script does not run", JSON.stringify(root));
  await alone.close();
  await page.evaluate(
    async ({ id, O }) => {
      const { OS } = await import("/js/kernel.js");
      await fetch(`${O}/file/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, sig: await OS.sign(`delete:${id}`) }),
      });
    },
    { id: svg.id, O },
  );

  await page.locator("#files-btn").click();
  seen.length = 0;
  await showFolder();
  ok((await page.locator("#files-grid canvas.file-thumb").count()) === 1, "the folder draws the image");
  ok(
    seen.includes(`GET /file/thumb/${a.file_id}`) && !seen.some((s) => s.startsWith("GET /file/blob/")),
    "…from its preview: the original is not downloaded",
    seen.join(", "),
  );

  // An image with no preview: shown from the original once, and its preview is kept for the next visit.
  const b = await upload("old");
  ok(
    b.ok === true && (await thumbOf(b.file_id)).status === 204,
    "an image stored without a preview has none",
    JSON.stringify(b).slice(0, 160),
  );
  seen.length = 0;
  await showFolder();
  ok(
    seen.includes(`GET /file/blob/${b.file_id}`) && seen.includes("POST /file/thumb"),
    "the first time it is shown the original is loaded and a preview is sent back",
    seen.join(", "),
  );
  ok((await waitThumb(b.file_id)).status === 200, "…and kept");
  seen.length = 0;
  await showFolder();
  ok(
    (await page.locator("#files-grid canvas.file-thumb").count()) === 2 && !seen.some((s) => s.startsWith("GET /file/blob/")),
    "the next visit loads no original at all",
    seen.join(", "),
  );

  // What is refused.
  const refused = await page.evaluate(
    async ({ id, O }) => {
      const { OS } = await import("/js/kernel.js");
      const hex = async (buf) =>
        [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((x) => x.toString(16).padStart(2, "0")).join("");
      const post = async (fid, buf, sig) =>
        (
          await fetch(`${O}/file/thumb?${new URLSearchParams({ id: fid, sig })}`, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: buf,
          })
        ).json();
      const text = new TextEncoder().encode("this is not an image").buffer;
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]).buffer;
      return {
        unsigned: await post(id, jpeg, "nope"),
        notImage: await post(id, text, await OS.sign(`thumb:${id}:${await hex(text)}`)),
        noFile: await post("ent_NOPE", jpeg, await OS.sign(`thumb:ent_NOPE:${await hex(jpeg)}`)),
      };
    },
    { id: a.file_id, O },
  );
  ok(
    refused.unsigned.ok === false && /signature/.test(refused.unsigned.error || ""),
    "a preview without the device's signature is refused",
    JSON.stringify(refused.unsigned),
  );
  ok(
    refused.notImage.ok === false && /image/.test(refused.notImage.error || ""),
    "bytes that are not an image are refused",
    JSON.stringify(refused.notImage),
  );
  ok(refused.noFile.ok === false, "a preview for a file that does not exist is refused", JSON.stringify(refused.noFile));
  ok((await thumbOf(a.file_id)).size === ta.size, "…and the stored preview is untouched");

  // Deleting the file removes its preview.
  const del = await page.evaluate(
    async ({ id, O }) => {
      const { OS } = await import("/js/kernel.js");
      const r = await fetch(`${O}/file/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, sig: await OS.sign(`delete:${id}`) }),
      });
      return r.json();
    },
    { id: a.file_id, O },
  );
  ok(
    del.ok === true && (await thumbOf(a.file_id)).status === 204,
    "deleting the file removes its preview",
    JSON.stringify(del).slice(0, 160),
  );
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  web?.kill();
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
