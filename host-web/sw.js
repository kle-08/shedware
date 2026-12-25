// Offline-first service worker. Precaches the shell and runtime-caches app
// assets so an installed app keeps running in airplane mode (spec M2).
//
// Three caches, because three kinds of thing are kept (AUDIT.md B26 — it used to be one cache, wiped whole on
// every shell release, app bundles and wallpapers included):
//   SHELL — the shell's own files. Versioned: bump SHELL_VERSION when the shell changes; old ones are deleted.
//   APPS  — installed app bundles. Kept across shell releases; each request carries the app's version (?b=),
//           so a new build is a new entry. Oldest entries are dropped past APPS_MAX.
//   BLOBS — wallpapers and media fetched from the orchestrator. Kept, capped at BLOBS_MAX (it had no limit).
const SHELL_VERSION = "v353";
const SHELL = "pai-shell-" + SHELL_VERSION;
const APPS = "pai-apps";
const BLOBS = "pai-blobs";
// The copy of three.js graphics apps import (vendor/three). Not part of the versioned shell cache: that one is
// emptied at every shell release, and a graphics app then could not be opened offline until it had been
// opened online once more, while its own bundle was still there. Each file is asked for with the version of
// three.js in its address (js/graphics/launch.js), so an entry never goes stale.
const VENDOR = "pai-vendor";
const APPS_MAX = 600;
const BLOBS_MAX = 80;

// Every file the shell is made of. host-web/e2e/sw-test.mjs fails when a file under js/ or css/ is missing
// here, or when an entry does not exist in a fresh clone (apps/registry.json was listed: it is generated, so
// on a fresh clone the whole install failed and the worker never started).
const PRECACHE = [
  ".",
  "index.html",
  "css/base.css",
  "css/windows.css",
  "css/widgets.css",
  "css/chat.css",
  "css/settings.css",
  "css/chat-cards.css",
  "css/phone.css",
  "js/boot.js",
  "js/app.js",
  "js/kernel.js",
  "js/activity.js",
  "js/api.js",
  "js/app-host.js",
  "js/app-sheet.js",
  "js/bridge-guard.js",
  "js/graphics/host.js",
  "js/graphics/launch.js",
  "js/graphics/modules.js",
  "js/graphics/pictures.js",
  "js/graphics/orbit.js",
  "js/graphics/running.js",
  "js/graphics/sound.js",
  "js/graphics/worker.js",
  "js/data-refresh.js",
  "js/canvas.js",
  "js/cards.js",
  "js/chat.js",
  "js/design-pane.js",
  "js/device.js",
  "js/devices-ui.js",
  "js/dom.js",
  "js/edge-resize.js",
  "js/files-ui.js",
  "js/frame-boot.js",
  "js/i18n.js",
  "js/icons.js",
  "js/lang.js",
  "js/region.js",
  "js/launcher.js",
  "js/picture-model.js",
  "js/push-ui.js",
  "js/rail.js",
  "js/reconcile.js",
  "js/renderer.js",
  "js/motion.js",
  "js/safe-url.js",
  "js/sandbox.js",
  "js/sdk.js",
  "js/session.js",
  "js/settings.js",
  "js/share-dnd.js",
  "js/shell-state.js",
  "js/skin.js",
  "js/stage.js",
  "js/state.js",
  "js/store.js",
  "js/tasks-ui.js",
  "js/theme.js",
  "js/verify.js",
  "js/voice.js",
  "js/chat-button.js",
  "js/chat-place.js",
  "js/keyboard.js",
  "js/widget-sizes.mjs",
  "js/widgets.js",
  "js/windows.js",
  "manifest.webmanifest",
  "favicon.ico",
];
// Made by make-icons.mjs, not part of a clone: cached when they are there, never required.
const GENERATED = ["icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(SHELL)
      // One file at a time: a file that cannot be fetched is reported and skipped, it does not stop the
      // worker from installing (addAll is all-or-nothing).
      .then((c) =>
        Promise.all([...PRECACHE, ...GENERATED].map((p) => c.add(p).catch((err) => console.warn("[sw] not precached:", p, String(err))))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  const keep = new Set([SHELL, APPS, BLOBS, VENDOR]);
  e.waitUntil(
    caches
      .keys()
      // Only this worker's own caches of an older version ("pai-os-v…" was the single cache before the split).
      .then((keys) => Promise.all(keys.filter((k) => !keep.has(k) && /^pai-(os|shell)-/.test(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Keep a cache under `max` entries: the oldest (first inserted) go first. */
const trim = async (name, max) => {
  const c = await caches.open(name);
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
};

// Strategy depends on what's being fetched:
//  - SHELL assets (own origin, not under /apps/): NETWORK-FIRST — always get the
//    latest shell when online, fall back to cache offline. This prevents a stale
//    cached shell from hiding updates (the bug where tiling/windows "disappeared").
//  - App bundles + cross-origin: CACHE-FIRST — once fetched, stay available offline.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  // three.js for graphics apps: kept like an app's bundle (cache-first, across shell releases), in its own cache.
  const isVendor = sameOrigin && url.pathname.includes("/vendor/");
  const isShell = sameOrigin && !url.pathname.includes("/apps/") && !isVendor;
  // App METADATA (registry.json + each app's manifest.json) is tiny but MUST be current, else the client
  // keeps a stale version number and never cache-busts to a freshly-published app build. Network-first it
  // (fall back to cache offline); the big bundle files stay cache-first, busted by the version it learns here.
  const isMeta = sameOrigin && (url.pathname.endsWith("/registry.json") || url.pathname.endsWith("/manifest.json"));
  // Wallpaper / media blobs live on the orchestrator origin (cross-origin) and are immutable per id: cached,
  // so the home background does not re-fetch from storage on every load.
  const isBlob = url.pathname.includes("/file/blob/");
  // The orchestrator API is the SAME host on ANOTHER port (it was matched by its default port number, so an
  // orchestrator on any other port fell into cache-first and went stale). Its answers must be fresh:
  // network-first, with the last answer as the offline fallback. Blobs (immutable per id) stay cache-first.
  const isOrchApi = !sameOrigin && url.hostname === self.location.hostname && !isBlob;
  const bucket = isBlob ? BLOBS : isVendor ? VENDOR : isShell || isMeta || isOrchApi ? SHELL : APPS;
  const save = (res) => {
    if (res && (isBlob || (res.ok && sameOrigin))) {
      const copy = res.clone();
      caches
        .open(bucket)
        .then((c) => c.put(req, copy))
        .then(() => (bucket === BLOBS ? trim(BLOBS, BLOBS_MAX) : bucket === APPS ? trim(APPS, APPS_MAX) : null))
        .catch(() => {});
    }
    return res;
  };
  if (isShell || isMeta || isOrchApi) {
    e.respondWith(
      fetch(req)
        .then(save)
        .catch(() => caches.match(req)),
    );
  } else {
    // App bundles, cross-origin assets, AND wallpaper blobs: cache-first → instant after the first load.
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req)
            .then(save)
            .catch(() => hit),
      ),
    );
  }
});

// Notifications from the orchestrator while no page is open (docs/push.md). The message arrives encrypted
// for this device; the browser has already decrypted it. An OS notice (approval waiting, build failed)
// that lands while an OS window is on screen is only flashed: the page already shows the card.
self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {}
  const title = String(d.title || "Shedware");
  const opts = {
    body: String(d.body || ""),
    tag: d.tag || undefined,
    data: { app: d.app || null },
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
  };
  e.waitUntil(
    (async () => {
      await self.registration.showNotification(title, opts);
      if (!d.os) return;
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (!wins.some((w) => w.visibilityState === "visible")) return;
      await new Promise((r) => setTimeout(r, 4000));
      for (const n of await self.registration.getNotifications(d.tag ? { tag: d.tag } : undefined)) if (n.title === title) n.close();
    })(),
  );
});

// A tap brings the OS forward (or opens it) and, for an app's notification, opens that app.
self.addEventListener("notificationclick", (e) => {
  const app = e.notification.data && e.notification.data.app;
  e.notification.close();
  e.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        if (app) win.postMessage({ type: "open-app", app });
        return;
      }
      await self.clients.openWindow(new URL(app ? "./?open=" + encodeURIComponent(app) : "./", self.registration.scope).href);
    })(),
  );
});
