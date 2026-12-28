// Shell side of the app sandbox. Launches an app in an opaque-origin iframe
// (sandbox="allow-scripts", CSP default-src 'none', connect-src 'none'), feeds
// it the trusted jco module + core wasm + a storage snapshot, and bridges the
// pai:os calls. The app never touches the network or the DOM; the only
// untrusted code is the WASM, sandboxed by its imports (spec §6).

import { loadAppStorage, storageName, writeKv } from "./store.js";
import { getLang, makeT } from "./lang.js";
import { bridgeRefusal } from "./bridge-guard.js";
import { FRAME_BOOT } from "./frame-boot.js";

// What an app is told when the shell has no handler for a capability it used, or the owner cancelled.
const t = makeT({
  unavailable: { vi: "{cap} không khả dụng", en: "{cap} is unavailable" },
  cancelled: { vi: "đã huỷ", en: "cancelled" },
});

const SDK_URL = new URL("sdk.js", import.meta.url);

// Iframe document: its one inline script (FRAME_BOOT) strips WebRTC (audit F1) before anything runs, then
// blob-imports the SDK. That script is a constant: the shell page's CSP allows exactly it, by hash. The only
// interpolation is `mediaOrigin` — a SHELL-provided, trusted OS origin (never app data). When set, the
// app's private media (img/video) can load from THAT origin only; connect-src stays 'none' (no fetch).
export const frameDoc = (mediaOrigin, netHosts, imgAny) => {
  // img-src = data: + the shell media origin + the app's image hosts. By default: the hosts the app declared in
  // [capabilities.net] and the owner approved (no hardcoded CDN) — PLUS their subdomains, since publisher image
  // CDNs usually live on cdn.<host>/media.<host>. If the app was granted the owner-approved `images = "any"`
  // broad-net opt-in, allow any https host (LOW risk, GET-only; see feedback-pai-os-broad-net-risk).
  const base = mediaOrigin ? `data: ${mediaOrigin}` : "data:";
  let img;
  if (imgAny) {
    img = `${base} https:`;
  } else {
    const hosts = (Array.isArray(netHosts) ? netHosts : [])
      .map((h) => String(h).trim())
      .filter((h) => /^[a-z0-9.-]+$/i.test(h))
      .flatMap((h) => [`https://${h}`, `https://*.${h}`])
      .join(" ");
    img = (base + (hosts ? " " + hosts : "")).trim();
  }
  const media = mediaOrigin ? mediaOrigin : "'none'";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; connect-src 'none'; style-src 'unsafe-inline'; img-src ${img}; media-src ${media}">
<style>html,body{touch-action:manipulation}</style>
<script>${FRAME_BOOT}</script></head><body></body></html>`;
};

/**
 * Fetch a file the shell is about to run or hand to a frame. A file that is not there must stop the launch
 * with its name: the server's answer to a missing file is a page of text, and that text used to be run as
 * the app's code (a graphics app opened by this launcher has no app.js: "SyntaxError: Unexpected identifier").
 * @param {string|URL} url
 * @returns {Promise<Response>}
 * @throws {Error} when the answer is not a success: the status and the end of the address
 */
export const fetched = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${String(url).split("?")[0].split("/").slice(-2).join("/")}`);
  return res;
};

/**
 * Read an app's code in the trusted shell (the opaque frame cannot fetch: connect-src 'none').
 * @param {Object} manifest
 * @param {string|URL} baseUrl directory URL of the app bundle
 * @param {string} bust cache-bust key (the app's version)
 * @returns {Promise<{appSource:string, cores:Object<string, ArrayBuffer>, sdkSource:string}>}
 */
const fetchBundle = async (manifest, baseUrl, bust) => {
  const q = bust ? `?b=${encodeURIComponent(bust)}` : "";
  const appSource = await (await fetched(new URL("app.js" + q, baseUrl))).text();
  const coreNames = [...appSource.matchAll(/getCoreModule\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]); // jco emits ' or " depending on version
  const cores = {};
  for (const name of coreNames) {
    cores[name] = await (await fetched(new URL(name + q, baseUrl))).arrayBuffer();
  }
  const sdkSource = await (await fetched(SDK_URL)).text();
  return { appSource, cores, sdkSource };
};

/**
 * An app's stored keys, as the frame is given them. The orchestrator is the source of truth (shared across the
 * owner's devices); the local IndexedDB is a per-origin OFFLINE CACHE. Pull from the server and refresh the
 * cache. Server unreachable (offline) → the local cache.
 * @param {Object} manifest
 * @param {{loadStorage?: Function, writeStorage?: Function}} handlers
 * @returns {Promise<Object<string, any>>}
 */
export const syncedStorage = async (manifest, handlers) => {
  const name = storageName(manifest);
  const localKv = await loadAppStorage(name);
  const serverKv = handlers.loadStorage ? await handlers.loadStorage(manifest) : null;
  if (serverKv === null) return localKv; // offline → local cache only
  // Server is authoritative, BUT any key this device has locally that the server lacks is migrated up.
  // Per-key (not "only if server is entirely empty") so a device with data still seeds the server even
  // if an empty device opened the app first — no silent loss of keys another device never wrote.
  // (Same-key conflicts still resolve server-wins; true per-key conflict handling needs timestamps — later.)
  const storage = { ...serverKv };
  if (handlers.writeStorage) {
    for (const [k, v] of Object.entries(localKv))
      if (!(k in serverKv)) {
        storage[k] = v;
        handlers.writeStorage(manifest, k, v);
      }
  }
  try {
    for (const [k, v] of Object.entries(storage)) await writeKv(name, k, v);
  } catch {
    /* best effort: a failure here must not stop what follows */
  } // refresh offline cache
  return storage;
};

/**
 * A sandboxed app frame, not yet in the document.
 * @param {string} doc the frame's document (frameDoc)
 * @param {boolean} visible the frame is what the owner sees (a view), not a hidden compute host
 * @returns {HTMLIFrameElement}
 */
export const newAppFrame = (doc, visible) => {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.className = "app-frame" + (visible ? " view" : "");
  if (!visible) iframe.setAttribute("aria-hidden", "true");
  iframe.srcdoc = doc;
  return iframe;
};

/**
 * @param {Object} manifest app manifest { id, capabilities, ... }
 * @param {string|URL} baseUrl directory URL of the app bundle (ends with /)
 * @param {Object} handlers { onLaunched, onError, onRender, onNotify, onLog }
 * @returns {Promise<{sendEvent:Function, refreshData:Function, setTheme:Function, destroy:Function}>}
 */
export async function launchApp(manifest, baseUrl, handlers, bust = "") {
  // Held only until the frame has it (see "ready" below).
  let bundle = await fetchBundle(manifest, baseUrl, bust);
  const storage = await syncedStorage(manifest, handlers);
  // Entity snapshot (the app's granted read types), loaded from the orchestrator.
  const entities = handlers.fetchEntities ? await handlers.fetchEntities(manifest) : [];
  // Owner-approved context pack (only for apps that declare the context cap). Fetched from the OS;
  // "" if the owner never approved one. Travels in the load payload → the SDK's context::get().
  const context = manifest.capabilities?.context && handlers.fetchContext ? await handlers.fetchContext(manifest) : "";

  // For a "view" app the iframe IS the visible tile (the app renders its own
  // freestyle UI inside it); for cards/canvas it stays an invisible compute host
  // and the shell draws into the pane via onRender/onFrame.
  const viewTier = manifest.tier === "view";
  const iframe = newAppFrame(
    frameDoc(handlers.mediaOrigin, manifest.capabilities?.net?.hosts, manifest.capabilities?.net?.images === "any"),
    viewTier,
  );
  (viewTier && handlers.mount ? handlers.mount : document.body).append(iframe);

  const target = () => iframe.contentWindow;
  const refusedKinds = new Set(); // one console line per kind of refused message, not one per message

  const onMessage = (e) => {
    if (e.source !== target()) return; // identify the app by its window (spec §6)
    const m = e.data || {};
    // The frame's own SDK keeps the limits; the shell does not take its word for it (bridge-guard.js).
    const refused = bridgeRefusal(manifest, m);
    if (refused) {
      if (!refusedKinds.has(refused)) {
        refusedKinds.add(refused);
        console.warn(`[bridge] ${manifest.id}: dropped a message — ${refused}`);
      }
      return;
    }
    switch (m.type) {
      case "ready": {
        // The frame gets the code ONCE and the shell lets go of it: the wasm is MOVED to the frame (transfer,
        // not copy) and nothing is kept here. A JS app's engine is ~12MB of wasm — a copy held by the shell
        // for every open app was the largest part of the tab's memory. A frame that loads again (its element
        // was moved in the document) asks again, and the code is read again (the service worker has it).
        const held = bundle;
        bundle = null;
        Promise.resolve(held || fetchBundle(manifest, baseUrl, bust))
          .then((b) => {
            const win = target();
            if (win)
              win.postMessage(
                {
                  type: "load",
                  lang: getLang(),
                  ...b,
                  manifest,
                  storage,
                  entities,
                  context,
                  scratch: {},
                  widget: !!handlers.widget,
                  widgetSize: handlers.widgetSize || null,
                  capture: !!handlers.capture,
                  theme: handlers.theme || null,
                },
                "*",
                Object.values(b.cores),
              );
          })
          .catch((err) => handlers.onError && handlers.onError(String(err), "launch-error"));
        break;
      }
      case "launched":
        handlers.onLaunched && handlers.onLaunched();
        break;
      case "launch-error":
        handlers.onError && handlers.onError(m.message, "launch-error");
        break;
      case "app-error":
        handlers.onError && handlers.onError(m.message, "app-error");
        break;
      case "render":
        handlers.onRender && handlers.onRender(m.tree);
        break;
      case "view-text":
        handlers.onViewText && handlers.onViewText(m.text);
        break;
      case "frame":
        handlers.onFrame && handlers.onFrame(m.scene);
        break;
      case "notify":
        handlers.onNotify && handlers.onNotify(m);
        break;
      case "log":
        handlers.onLog && handlers.onLog(m);
        break;
      case "storage-write":
        writeKv(storageName(manifest), m.key, m.value ?? null); // local offline cache
        if (handlers.writeStorage) handlers.writeStorage(manifest, m.key, m.value ?? null); // server (shared across devices)
        break;
      case "data-commit":
        handlers.onDataCommit && handlers.onDataCommit(manifest, m.ops);
        break;
      case "export-doc":
        // App asked the platform to render a document (PDF/md) in the user's files. `m.html` (when present) is
        // the app's CURRENT view serialized to self-contained HTML → rendered verbatim (WYSIWYG = the preview),
        // no LLM. `m.etype` is kept as a fallback for the old entity→LLM path (e.g. md output).
        handlers.onExportDoc && handlers.onExportDoc(manifest, m.etype, m.format, m.html, m.fname);
        break;
      case "data-subscribe":
        break; // the shell drives refreshes from the orchestrator's data-change SSE
      case "ai-ask":
        Promise.resolve(handlers.onAiAsk ? handlers.onAiAsk(manifest, m.prompt) : { error: t("unavailable", { cap: "ai" }) }).then(
          (res) => {
            const win = target();
            if (win) win.postMessage({ type: "ai-result", id: m.id, text: res?.text, error: res?.error }, "*");
          },
        );
        break;
      case "net-get":
        Promise.resolve(handlers.onNetGet ? handlers.onNetGet(manifest, m.url) : { error: t("unavailable", { cap: "net" }) }).then(
          (res) => {
            const win = target();
            if (win)
              win.postMessage(
                { type: "net-result", id: m.id, status: res?.status, body: res?.body, headers: res?.headers, error: res?.error },
                "*",
              );
          },
        );
        break;
      case "net-request":
        Promise.resolve(handlers.onNetRequest ? handlers.onNetRequest(manifest, m.req) : { error: t("unavailable", { cap: "net" }) }).then(
          (res) => {
            const win = target();
            if (win)
              win.postMessage(
                { type: "net-result", id: m.id, status: res?.status, body: res?.body, headers: res?.headers, error: res?.error },
                "*",
              );
          },
        );
        break;
      case "file-op":
        Promise.resolve(handlers.onFileOp ? handlers.onFileOp(manifest, m) : { error: t("unavailable", { cap: "file" }) }).then((res) => {
          const win = target();
          if (win)
            win.postMessage(
              {
                type: "file-result",
                id: m.id,
                op: m.op,
                ok: res?.ok,
                content: res?.content,
                keys: res?.keys,
                items: res?.items,
                key: res?.key,
                name: res?.name,
                mime: res?.mime,
                size: res?.size,
                error: res?.error,
              },
              "*",
            );
        });
        break;
      case "file-pick":
        // The app frame picked (or cancelled) one or more device files. Device-sign + upload each in the
        // trusted shell, then deliver ONE files/upload event per file — the app's WASM never touches bytes.
        Promise.resolve(
          handlers.onFilePick ? handlers.onFilePick(manifest, m) : { results: [{ error: t("unavailable", { cap: "file" }) }] },
        ).then((res) => {
          const win = target();
          if (!win) return;
          const results = (res && res.results) || [];
          if (!results.length) {
            win.postMessage({ type: "file-result", id: m.id, op: "upload", ok: false, error: (res && res.error) || t("cancelled") }, "*");
            return;
          }
          // Every result carries the SAME request id the app got from request-upload — like every other
          // cap (net/ai/file-op), the app correlates on that id. Files are told apart by their distinct
          // key, not the id; a `-i` suffix here would break the app's exact id match and silently drop uploads.
          results.forEach((r) =>
            win.postMessage(
              {
                type: "file-result",
                id: m.id,
                op: "upload",
                ok: r.ok,
                key: r.key,
                name: r.name,
                mime: r.mime,
                size: r.size,
                error: r.error,
              },
              "*",
            ),
          );
        });
        break;
      case "media-url":
        Promise.resolve(handlers.onMediaUrl ? handlers.onMediaUrl(manifest, m.key) : { error: t("unavailable", { cap: "media" }) }).then(
          (res) => {
            const win = target();
            if (win) win.postMessage({ type: "media-url-result", id: m.id, url: res?.url, error: res?.error }, "*");
          },
        );
        break;
      case "bucket-op":
        Promise.resolve(handlers.onBucketOp ? handlers.onBucketOp(manifest, m) : { error: t("unavailable", { cap: "bucket" }) }).then(
          (res) => {
            const win = target();
            if (win)
              win.postMessage(
                {
                  type: "bucket-result",
                  id: m.id,
                  op: m.op,
                  ok: res?.ok,
                  body: res?.body,
                  keys: res?.keys,
                  items: res?.items,
                  key: res?.key,
                  prefix: res?.prefix,
                  error: res?.error,
                },
                "*",
              );
          },
        );
        break;
      case "picture-url":
        // One of the app's own pictures (docs/graphics.md): no capability, an app may always show what the OS
        // made for it. The OS answers only for this app's id and a plain name.
        Promise.resolve(
          handlers.onPictureUrl ? handlers.onPictureUrl(manifest, m.name) : { error: t("unavailable", { cap: "picture" }) },
        ).then((res) => {
          const win = target();
          if (win) win.postMessage({ type: "picture-url-result", id: m.id, url: res?.url, error: res?.error }, "*");
        });
        break;
      case "bucket-url":
        Promise.resolve(handlers.onBucketUrl ? handlers.onBucketUrl(manifest, m.key) : { error: t("unavailable", { cap: "bucket" }) }).then(
          (res) => {
            const win = target();
            if (win) win.postMessage({ type: "bucket-url-result", id: m.id, url: res?.url, error: res?.error }, "*");
          },
        );
        break;
      case "connector-op":
        Promise.resolve(
          handlers.onConnectorOp ? handlers.onConnectorOp(manifest, m) : { error: t("unavailable", { cap: "connector" }) },
        ).then((res) => {
          const win = target();
          if (win) win.postMessage({ type: "connector-result", id: m.id, ok: res?.ok, result: res?.result, error: res?.error }, "*");
        });
        break;
      // Cross-app drag source (docs/share): the app's grabbed element forwards iframe-local pointer coords;
      // the shell owns the cross-window ghost + hit-test + drop delivery (an iframe can't track a drag that
      // leaves its own frame). The shell is the only plane both app windows share.
      case "drag-start":
        handlers.onDragStart && handlers.onDragStart(manifest, m.payload);
        break;
      case "drag-move":
        handlers.onDragMove && handlers.onDragMove(manifest, m.x, m.y);
        break;
      case "drag-end":
        handlers.onDragEnd && handlers.onDragEnd(manifest, m.x, m.y);
        break;
      case "locate":
        Promise.resolve(handlers.onLocate ? handlers.onLocate(manifest) : { error: t("unavailable", { cap: "location" }) }).then((res) => {
          const win = target();
          if (win)
            win.postMessage(
              {
                type: "location-result",
                id: m.id,
                ok: !!res?.ok,
                lat: res?.lat,
                lon: res?.lon,
                accuracy: res?.accuracy,
                error: res?.error,
              },
              "*",
            );
        });
        break;
      // In-app copy: the app's view declared a copy control and the owner tapped it (sdk.js). The shell owns
      // the clipboard; the frame only names the text.
      case "copy":
        if (typeof m.text === "string" && m.text) handlers.onCopy && handlers.onCopy(manifest, m.text);
        break;
      case "pointer-down":
        handlers.onPointerDown && handlers.onPointerDown();
        break;
      // A tile's view declared "open the app here" and the owner tapped it (sdk.js). The shell opens the window.
      case "open-app":
        if (typeof m.item === "string") handlers.onOpenApp && handlers.onOpenApp(manifest, m.item.slice(0, 2000));
        break;
      case "scratch-write":
        break; // in-memory for now (E2); persistence is a later refinement
    }
  };
  window.addEventListener("message", onMessage);

  return {
    sendEvent(eventObj) {
      const win = target();
      if (win) win.postMessage({ type: "event", event: JSON.stringify(eventObj) }, "*");
    },
    async refreshData() {
      const ents = handlers.fetchEntities ? await handlers.fetchEntities(manifest) : [];
      const win = target();
      if (win) win.postMessage({ type: "data-refresh", entities: ents }, "*");
    },
    setTheme(theme) {
      const win = target();
      if (win) win.postMessage({ type: "theme", theme }, "*");
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      iframe.remove();
    },
  };
}

/**
 * Launch a DESIGN PREVIEW: render a set of static screens (view-tree + CSS) with NO WASM, in the same
 * sandboxed iframe the real apps use (so the mockup is medium-faithful + styled identically). Clicks
 * navigate screens via the preview's transition map. Used by the design-spec gate.
 * @param {Object} manifest minimal manifest { id, capabilities } (for media scoping only)
 * @param {Object} preview { screens:[{id, doc}], transitions:{action:screenId}, start:screenId }
 * @param {Object} handlers { mount, onLaunched, onError, onMediaUrl, mediaOrigin, theme }
 * @returns {Promise<{updatePreview:Function, gotoScreen:Function, setTheme:Function, destroy:Function}>}
 */
export async function launchPreview(manifest, preview, handlers) {
  const sdkSource = await (await fetched(SDK_URL)).text();
  const iframe = newAppFrame(frameDoc(handlers.mediaOrigin), true);
  (handlers.mount || document.body).append(iframe);
  const target = () => iframe.contentWindow;

  const onMessage = (e) => {
    if (e.source !== target()) return;
    const m = e.data || {};
    switch (m.type) {
      case "ready":
        target().postMessage(
          { type: "load", lang: getLang(), preview, sdkSource, manifest, widget: false, capture: false, theme: handlers.theme || null },
          "*",
        );
        break;
      case "launched":
        handlers.onLaunched && handlers.onLaunched();
        break;
      case "pointer-down":
        handlers.onPointerDown && handlers.onPointerDown();
        break;
      case "launch-error":
      case "app-error":
        handlers.onError && handlers.onError(m.message, m.type);
        break;
      case "media-url":
        Promise.resolve(handlers.onMediaUrl ? handlers.onMediaUrl(manifest, m.key) : { error: t("unavailable", { cap: "media" }) }).then(
          (res) => {
            const win = target();
            if (win) win.postMessage({ type: "media-url-result", id: m.id, url: res?.url, error: res?.error }, "*");
          },
        );
        break;
    }
  };
  window.addEventListener("message", onMessage);

  return {
    updatePreview(next) {
      const win = target();
      if (win) win.postMessage({ type: "preview-update", preview: next }, "*");
    },
    gotoScreen(id) {
      const win = target();
      if (win) win.postMessage({ type: "preview-goto", screen: id }, "*");
    },
    setTheme(theme) {
      const win = target();
      if (win) win.postMessage({ type: "theme", theme }, "*");
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      iframe.remove();
    },
  };
}
