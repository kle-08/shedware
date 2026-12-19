// The static server (AUDIT.md S17): what it serves, what it refuses, and what of the Host header reaches
// the CSP.  node host-web/e2e/serve-test.mjs
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isServed, hostOf, cspFor } from "../serve.mjs";
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};

ok(
  ["/index.html", "/sw.js", "/js/app.js", "/css/shell.css", "/apps/registry.json", "/keys/owner.pub", "/system/config.json"].every(
    isServed,
  ),
  "the shell's own files are served",
);
ok(
  ![
    "/serve.mjs",
    "/README.md",
    "/e2e/run-all.mjs",
    "/node_modules/x/index.js",
    "/tsconfig.names.json",
    "/build.sh",
    "/.env",
    "/js/.hidden",
    "/keys/owner.key",
    "/keys/sub/owner.pub",
    "/",
  ].some(isServed),
  "tests, tools, notes, hidden files and anything but public keys are not served",
);
ok(
  hostOf("localhost:8787") === "localhost" &&
    hostOf("192.168.1.5") === "192.168.1.5" &&
    hostOf("[::1]:8787") === "[::1]" &&
    hostOf("box.tail1234.ts.net") === "box.tail1234.ts.net",
  "a plain host name or address is accepted",
);
ok(
  [undefined, "", "a b", "x; script-src *", "x'y", "evil.com/path", "a:b:c", "x\nscript-src *"].every((h) => hostOf(h) === null),
  "a Host header with anything else in it is refused",
);
const injected = cspFor("x; script-src * 'unsafe-eval'");
ok(
  !injected.includes("script-src *") && injected.includes("connect-src 'self' 'self'"),
  "a hostile Host header adds nothing to the policy",
);
ok(
  cspFor("localhost:8787").includes("connect-src 'self' http://localhost:* https://localhost:*"),
  "a normal Host header gives the same-host policy",
);
{
  const { createHash } = await import("node:crypto");
  const { FRAME_BOOT } = await import("../js/frame-boot.js");
  const scriptSrc = cspFor("localhost:8787")
    .split("; ")
    .find((d) => d.startsWith("script-src "));
  const hash = `'sha256-${createHash("sha256").update(FRAME_BOOT).digest("base64")}'`;
  ok(
    !scriptSrc.includes("'unsafe-inline'") && scriptSrc.includes(hash),
    "the shell page allows one inline script, the frame bootstrap, by hash",
  );
  const { readFileSync } = await import("node:fs");
  const sandbox = readFileSync(new URL("../js/sandbox.js", import.meta.url), "utf8");
  ok(
    sandbox.includes("<script>${FRAME_BOOT}</script>") && sandbox.split("<script>").length === 2,
    "the frame inlines exactly that text and nothing else (one byte more and the hash no longer matches)",
  );
  ok(cspFor("localhost:8787", { devPage: true }).includes("'unsafe-inline' 'wasm-unsafe-eval'"), "the dev pages keep their inline scripts");
}

// The running server: loopback only, and the refusals hold over HTTP.
const server = spawn("node", [fileURLToPath(new URL("../serve.mjs", import.meta.url)), "0"], { env: { ...process.env, HOST: "" } });
const port = await new Promise((resolve, reject) => {
  server.stdout.on("data", (d) => {
    const m = /localhost:(\d+)/.exec(String(d));
    if (m) resolve(Number(m[1]));
  });
  setTimeout(() => reject(new Error("the server did not start")), 8000);
});
try {
  const get = (p, headers) => fetch(`http://127.0.0.1:${port}${p}`, { headers });
  const index = await get("/");
  ok(
    index.status === 200 &&
      (index.headers.get("content-security-policy") || "").includes("default-src 'self'") &&
      index.headers.get("x-content-type-options") === "nosniff",
    "the page is served with its policy",
  );
  ok(
    (await get("/serve.mjs")).status === 404 && (await get("/e2e/run-all.mjs")).status === 404 && (await get("/README.md")).status === 404,
    "files that are not part of the shell answer 404",
  );
  ok((await get("/js/app.js")).status === 200, "the shell's scripts are served");
  ok(
    (await get("/%2e%2e/orchestrator/package.json")).status !== 200 && (await get("/js/%2e%2e/serve.mjs")).status === 404,
    "a path that climbs out is not served",
  );
  const { networkInterfaces } = await import("node:os");
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  if (lan) {
    const reached = await fetch(`http://${lan.address}:${port}/`, { signal: AbortSignal.timeout(2000) }).then(
      () => true,
      () => false,
    );
    ok(!reached, "by default the server does not answer on the network address");
  }
} finally {
  server.kill();
}

// With PAI_WEB_DIR (a throwaway box), the OS-written folders (apps, keys, system) come from the box's folder,
// and the shell's own code still from the repo.
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const box = mkdtempSync(join(tmpdir(), "pai-serve-box-"));
  mkdirSync(join(box, "apps", "box-app"), { recursive: true });
  writeFileSync(join(box, "apps", "box-app", "manifest.json"), '{"id":"box-app"}');
  writeFileSync(join(box, "apps", "registry.json"), '[{"id":"box-app"}]');
  // The keys are written by the OS, so a fresh clone has none: the box brings its own, never the machine's.
  mkdirSync(join(box, "keys"), { recursive: true });
  writeFileSync(join(box, "keys", "owner.pub"), "box-public-key");
  writeFileSync(join(box, "keys", "owner.key"), "box-private-key");
  const boxed = spawn("node", [fileURLToPath(new URL("../serve.mjs", import.meta.url)), "0"], {
    env: { ...process.env, HOST: "", PAI_WEB_DIR: box },
  });
  const bport = await new Promise((resolve, reject) => {
    boxed.stdout.on("data", (d) => {
      const m = /localhost:(\d+)/.exec(String(d));
      if (m) resolve(Number(m[1]));
    });
    setTimeout(() => reject(new Error("the boxed server did not start")), 8000);
  });
  try {
    const get = (p) => fetch(`http://127.0.0.1:${bport}${p}`);
    const reg = await get("/apps/registry.json");
    ok(reg.status === 200 && (await reg.text()).includes("box-app"), "with PAI_WEB_DIR, apps come from the box's folder");
    ok(
      (await get("/apps/box-app/manifest.json")).status === 200 && (await get("/js/app.js")).status === 200,
      "…and the shell's code still from the repo",
    );
    const pub = await get("/keys/owner.pub");
    ok(pub.status === 200 && (await pub.text()) === "box-public-key", "…a public key is served from the box's folder");
    ok((await get("/keys/owner.key")).status === 404, "…and a private key beside it is not");
    ok((await get("/apps/%2e%2e/%2e%2e/etc/passwd")).status !== 200, "a path that climbs out of the box's folder is not served");
  } finally {
    boxed.kill();
    rmSync(box, { recursive: true, force: true });
  }
}
// A server that outlives a change to the frame bootstrap would send a stale hash and every app frame would be
// blocked without a word. It must notice and say so on the page. The server watches a stand-in file here
// (PAI_SERVE_WATCH), so the test never touches the real ones a running server may be watching.
{
  const { writeFileSync, utimesSync, statSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const tmp = mkdtempSync(join(tmpdir(), "pai-serve-watch-"));
  const watched = join(tmp, "frame-boot.js");
  writeFileSync(watched, "export const FRAME_BOOT = '';");
  const s2 = spawn("node", [fileURLToPath(new URL("../serve.mjs", import.meta.url)), "0"], {
    env: { ...process.env, HOST: "", PAI_SERVE_WATCH: watched },
  });
  const p2 = await new Promise((resolve, reject) => {
    s2.stdout.on("data", (d) => {
      const m = /localhost:(\d+)/.exec(String(d));
      if (m) resolve(Number(m[1]));
    });
    setTimeout(() => reject(new Error("the server did not start")), 8000);
  });
  try {
    const page = () => fetch(`http://127.0.0.1:${p2}/`);
    ok((await page()).status === 200, "a current server sends the page");
    const t = statSync(watched);
    utimesSync(watched, t.atimeMs / 1000, t.mtimeMs / 1000 + 5);
    const stale = await page();
    const text = await stale.text();
    ok(
      stale.status === 503 && /needs a restart/.test(text) && /frame-boot\.js/.test(text),
      "after the frame bootstrap changes, the page says the web server needs a restart",
    );
    ok((await fetch(`http://127.0.0.1:${p2}/js/app.js`)).status === 200, "…while the scripts are still served");
  } finally {
    s2.kill();
    rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
