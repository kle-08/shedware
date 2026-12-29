// Minimal static file server for the host-web PWA (no dependencies).
// Usage: node serve.mjs [port]   (default 8787)
// Listens on this machine only (127.0.0.1). For another device: `tailscale serve 8787` (HTTPS, and it reaches
// the loopback address), or HOST=0.0.0.0 to open the port on every interface.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { FRAME_BOOT } from "./js/frame-boot.js";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
// Pass "0" for an OS-assigned (ephemeral) port — the actual port is printed in the "serving
// at" line below, so callers can't collide with a stale server squatting a fixed port.
const PORT = process.argv[2] !== undefined ? Number(process.argv[2]) : 8787;
const HOST = process.env.HOST || "127.0.0.1";

// What the shell is made of — the only things served. The folder also holds tests, tools and notes that
// are not part of the page; they are answered 404 like anything else that is not listed.
const SERVED_FILES = new Set([
  "index.html",
  "favicon.ico",
  "manifest.webmanifest",
  "sw.js",
  "sandbox-probe.html",
  "sandbox-probe-worker.html",
]);
// "vendor": the copy of three.js that graphics apps import (tools/vendor-three.mjs).
const SERVED_DIRS = new Set(["apps", "css", "js", "icons", "keys", "system", "vendor"]);
// What the orchestrator writes for the shell — installed apps, the public keys they are signed with, the
// signed system config — lives where PAI_WEB_DIR says, as on the orchestrator's side (config/paths.ts
// `web`). A throwaway orchestrator (the skin gate, the browser tests) sets it to a folder of its own, so the
// shell it serves shows THAT box's apps and keys, never the ones installed on this machine.
const WEB_DIR = process.env.PAI_WEB_DIR || "";
const OS_WRITTEN = new Set(["apps", "keys", "system"]);
/** @param {string} path a decoded URL path, starting with "/" */
export const isServed = (path) => {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p.startsWith(".") || p.includes("\\"))) return false;
  if (parts.length === 1) return SERVED_FILES.has(parts[0]);
  if (!SERVED_DIRS.has(parts[0])) return false;
  if (parts[0] === "keys") return parts.length === 2 && parts[1].endsWith(".pub"); // public keys only
  return true;
};

/** The host name of a Host header when it is a plain name or address; null for anything else. */
export const hostOf = (hostHeader) => {
  const h = String(hostHeader || "").trim();
  const m = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(:\d{1,5})?$/.exec(h);
  return m ? m[1] : null;
};

// S5 security: lock the shell's `connect-src` (and `script-src`) to the SAME HOST the
// browser loaded from — any port, http or https. This blocks a regenerated presentation
// (trusted code that can't be sandboxed) from exfiltrating data to an arbitrary host; the
// orchestrator (same host, port 8790) and master-built presentation versions (served from
// it, Phase 3b) still load. "Same host, any port" is deliberately port-agnostic so it
// survives dev/LAN/custom ports — the exfil threat is a DIFFERENT host, not another local
// port. (A localStorage orchUrl override to a different host would be blocked by design.)
// The Host header is the caller's text: only a plain host name or address goes into the policy (a value with
// spaces or ";" could add directives of its own); anything else gets the 'self'-only policy.
// The shell page allows ONE inline script — the app frame's bootstrap, by its hash — and no other. (It used
// to allow any: 'unsafe-inline'. With it, text that reached the page as markup could run as script.) The dev
// pages (sandbox-probe*.html) are written with inline scripts and keep the old allowance.
const FRAME_BOOT_HASH = `'sha256-${createHash("sha256").update(FRAME_BOOT).digest("base64")}'`;
export const cspFor = (hostHeader, { devPage = false } = {}) => {
  const host = hostOf(hostHeader);
  const sameHost = host ? `http://${host}:* https://${host}:*` : "'self'";
  return [
    "default-src 'self'",
    // THE lock: outbound connections only to self + same host (the orchestrator). A
    // regenerated presentation cannot exfiltrate to another host. This is the security win.
    `connect-src 'self' ${sameHost}`,
    // The app sandbox iframe uses srcdoc, which INHERITS this document's CSP; that iframe is already
    // self-isolated (default-src 'none', connect-src 'none' — see sandbox.js). So this policy must permit the
    // frame's inline bootstrap (by hash), the blob: module it imports, and wasm. The host allow-list still
    // blocks loading a script from a DIFFERENT host.
    `script-src 'self' ${sameHost} ${devPage ? "'unsafe-inline'" : FRAME_BOOT_HASH} 'wasm-unsafe-eval' blob:`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${sameHost} https:`, // same host (any port) → orchestrator photo wallpaper. `https:` is only a BROAD CEILING: the app iframe inherits this parent CSP, and its OWN srcdoc CSP (sandbox.js) tightens img-src to the exact hosts that app declared in [capabilities.net] + the owner approved — so each app can load images only from ITS approved hosts, no hardcoded CDN.
    `media-src 'self' blob: ${sameHost}`, // same host (any port) → the orchestrator Range-streams audio/video (bucket + file media); without this media falls back to default-src 'self' and cross-port (:8790) media is blocked. The srcdoc app iframe INHERITS this parent CSP, so media-src must be allowed here too, not only in sandbox.js.
    "font-src 'self' data:",
    "frame-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "base-uri 'self'",
    "object-src 'none'",
  ].join("; ");
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// The page's script policy carries a hash of the frame bootstrap, computed ONCE, here. A server that outlives
// a change to frame-boot.js (or to this file) keeps sending the old hash, and the browser then blocks the
// bootstrap of EVERY app frame without a visible error (2026-12-14: a server started before the protocol
// rename). So a changed file is noticed: the page says the web server must be restarted, instead of an OS
// whose apps silently do not start.
// PAI_SERVE_WATCH (tests only): watch this file instead, so a test never touches the real ones.
const WATCHED = process.env.PAI_SERVE_WATCH
  ? [process.env.PAI_SERVE_WATCH]
  : [new URL("./js/frame-boot.js", import.meta.url), new URL(import.meta.url)].map((u) => fileURLToPath(u));
const mtimeOf = (f) => {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};
const STARTED_WITH = WATCHED.map(mtimeOf);
let warned = false;
/** The watched files that changed since this server started (empty = it is current). */
export const staleSince = () => WATCHED.filter((f, i) => mtimeOf(f) !== STARTED_WITH[i]);
const STALE_PAGE = (files) =>
  `<!doctype html><meta charset="utf-8"><title>Restart the web server</title>` +
  `<body style="font:16px system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;line-height:1.5">` +
  `<h1 style="font-size:20px">The web server needs a restart</h1>` +
  `<p>${files.map((f) => f.split("/").slice(-2).join("/")).join(", ")} changed after this web server started, so the page it ` +
  `would send no longer matches its own security policy and no app could start. Restart <code>host-web/serve.mjs</code>, then reload.</p>`;

const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (path.endsWith("/")) path += "index.html";
    const top = normalize(path).split("/").filter(Boolean)[0];
    const base = WEB_DIR && OS_WRITTEN.has(top) ? join(WEB_DIR, "/") : ROOT;
    const full = join(base, normalize(path));
    if (!full.startsWith(base)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    if (!isServed(normalize(path))) {
      res.writeHead(404).end("not found");
      return;
    }
    const info = await stat(full).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404).end("not found");
      return;
    }
    const body = await readFile(full);
    const type = MIME[extname(full)] || "application/octet-stream";
    const headers = {
      "content-type": type,
      "cache-control": "no-cache",
      "service-worker-allowed": "/",
      "x-content-type-options": "nosniff",
    };
    // The shell page from a server that no longer matches its own files: say so instead.
    if (path.endsWith("/index.html")) {
      const stale = staleSince();
      if (stale.length) {
        if (!warned) console.error(`[serve] ${stale.join(", ")} changed since this server started — restart it`);
        warned = true;
        res.writeHead(503, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
        });
        res.end(STALE_PAGE(stale));
        return;
      }
    }
    // CSP governs the document (the shell page); set it on the HTML response.
    if (type.startsWith("text/html"))
      headers["content-security-policy"] = cspFor(req.headers.host, { devPage: !path.endsWith("/index.html") });
    res.writeHead(200, headers);
    res.end(body);
  } catch (e) {
    res.writeHead(500).end(String(e));
  }
});

// Imported by a test for isServed / hostOf / cspFor: only listen when run as the program.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.listen(PORT, HOST, () => {
    console.log(`host-web serving at http://localhost:${server.address().port}`);
  });
}
