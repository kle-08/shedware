// S5 Phase 3b (orchestrator side): POST /redesign builds a skin, broadcasts a `skin` SSE
// event with its id, and GET /presentations/{id}/skin.js serves a valid self-contained skin.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { createOrchestrator } from "../server.mjs";
import { rmSync, writeFileSync } from "node:fs";
import { paths } from "../config/paths.ts";

const DB = "/tmp/pai-skin-build.db";
rmSync(DB, { force: true });
process.env.PAI_DB = DB;
process.env.PAI_DEVICE_PUB = "/tmp/pai-skin-build.pub";
process.env.PAI_SKIN_STATE = "/tmp"; // its mock offers must not land in the owner's pending-skins.json

const { server } = createOrchestrator({ useAgent: false });
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const base = `http://localhost:${port}`;

const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};

try {
  // Listen for the `skin` SSE event while we trigger a build.
  const skinEvent = new Promise(async (resolve) => {
    const res = await fetch(`${base}/events`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const pump = async () => {
      const { value, done } = await reader.read();
      if (done) return resolve(null);
      buf += dec.decode(value, { stream: true });
      for (const line of buf.split("\n")) {
        if (line.startsWith("data: ")) {
          try {
            const d = JSON.parse(line.slice(6));
            if (d.type === "skin") return resolve(d);
          } catch {}
        }
      }
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
      pump();
    };
    pump();
  });

  const r = await (
    await fetch(`${base}/redesign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "lịch kiểu lưới icon tối giản" }),
    })
  ).json();
  check("POST /redesign queues the build", r.status === "queued", JSON.stringify(r));

  const ev = await Promise.race([skinEvent, new Promise((res) => setTimeout(() => res(null), 8000))]);
  check("a `skin` SSE event announces the new version", ev && ev.id && ev.id.startsWith("skin-"), JSON.stringify(ev));

  if (ev?.id) {
    const text = await (await fetch(`${base}/presentations/${ev.id}/skin.js`)).text();
    check(
      "GET /presentations/{id}/skin.js serves the skin",
      text.includes("export const initSkin") && text.includes("globalThis.__PAI_SKIN"),
      `len=${text.length}`,
    );
    check(
      "the built skin is a valid module (node parse)",
      (() => {
        try {
          new Function(text.replace(/export const /g, "const "));
          return true;
        } catch {
          return false;
        }
      })(),
    );
    // A skin's small picture (the gate takes one when a real skin is built; the mock build has none).
    const listed = async () => (await (await fetch(`${base}/skins`)).json()).previews;
    check("a skin with no picture is not listed as having one", Array.isArray(await listed()) && !(await listed()).includes(ev.id));
    writeFileSync(paths.registry("presentations", ev.id, "preview.jpg"), "JPEG BYTES");
    check("one that has a picture is", (await listed()).includes(ev.id), JSON.stringify(await listed()));
    const pic = await fetch(`${base}/presentations/${ev.id}/preview.jpg`);
    check(
      "…and the picture is served as a picture, not as script",
      pic.status === 200 && pic.headers.get("content-type") === "image/jpeg" && pic.headers.get("x-content-type-options") === "nosniff",
      `${pic.status} ${pic.headers.get("content-type")}`,
    );
    // path traversal is rejected
    const bad = await fetch(`${base}/presentations/${ev.id}/..%2f..%2fsecrets`);
    check("path traversal on /presentations is rejected", bad.status === 404, `status=${bad.status}`);
  }
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  server.close();
  rmSync(DB, { force: true });
  rmSync("/tmp/pai-skin-build.pub", { force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
