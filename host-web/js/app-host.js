// What the shell does for a running app: the handlers behind each capability a sandboxed app may call (network, AI, storage, files and uploads, media, bucket, connector, copy, location, context), canvas frames, and reporting a crash for self-repair. Every call is mediated here; the app never reaches the orchestrator itself.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { drawScene } from "./canvas.js";
import { t, getLang } from "./i18n.js";
import { OS } from "./kernel.js";
import { renderTree } from "./renderer.js";
import { S } from "./state.js";
import { appRef } from "./store.js";
import { hAppNotify } from "./activity.js";
import { api, isBadSignature, ORCH_URL, rePairDevice } from "./api.js";
import { $, copyText, el, stateView, toast } from "./dom.js";
import { inlineHtmlMedia } from "./files-ui.js";
import { dndEnd, dndMove, dndStart, openApp } from "./share-dnd.js";
import { themeVars } from "./shell-state.js";
import { appWins, closeWin, focusWin } from "./windows.js";
import { isGraphicsApp } from "./graphics/launch.js";

// Review capture: when the review harness opens an app (window.__openAppById(id,{capture:true})),
// record its net responses + logs + errors. This gives the agent the actual runtime DATA — enough
// to fix data/parse bugs (e.g. "you got current_weather_units, not current_weather"), not just the
// visual symptom from the screenshot.
const capPush = (e) => {
  if (S._reviewCap && S._reviewCap.length < 40) S._reviewCap.push(e);
};

// Host-mediated capability handlers — SHARED by the app-window path (appHandlers) AND the
// home-widget-tile path (mountWidgetApp). They used to be defined only on appHandlers, so a
// WIDGET on the home board got no net/ai/files mediation: a weather widget calling net got
// "net không khả dụng" back and sat at "--°" forever, while the SAME app opened as a window
// worked. Sharing them keeps the two paths from drifting again.
export const hNetGet = async (manifest, url) => {
  try {
    const r = await api("/net/get", { app_id: manifest.id, url });
    capPush({
      kind: "net",
      url: String(url).slice(0, 200),
      ok: !!r.ok,
      status: r.status,
      body: String(r.body ?? "").slice(0, 1200),
      error: r.error,
      ...(r.code ? { code: r.code } : {}),
    });
    return r.ok ? { status: r.status, body: r.body, headers: r.headers } : { error: r.error };
  } catch (e) {
    capPush({ kind: "net", url: String(url).slice(0, 200), error: String(e) });
    return { error: String(e) };
  }
};

// data::commit — the app's SDK has already applied the commit on screen; the store decides here. When the
// store REFUSES it (a record that does not fit the app's declared type, a missing grant, too many writes), the
// owner must hear it: what is on screen is not saved and will be gone at the next load. This result used to
// be ignored — a refused write was silent. One notice per app every 15 s (an app may commit in a loop).
const lastRefusal = new Map();
export const hDataCommit = async (manifest, ops) => {
  try {
    const r = await api("/data/commit", { app_id: manifest.id, ops });
    if (r && r.ok === false) {
      const why = String(r.error || "").slice(0, 200);
      capPush({ kind: "data", ok: false, error: why });
      console.warn(`[shell] the store refused a data commit of ${manifest.id}: ${why}`);
      const last = lastRefusal.get(manifest.id) || 0;
      if (Date.now() - last > 15000) {
        lastRefusal.set(manifest.id, Date.now());
        const name = (manifest.name && (manifest.name[getLang()] || manifest.name.en || manifest.name.vi)) || manifest.id;
        toast(t("data.refused", { name }), why);
      }
    }
  } catch (e) {
    console.warn("[shell] an app's data commit did not reach the orchestrator", e);
  }
};

// net::request — a method, the app's own headers and a body, as one JSON string the orchestrator parses and
// judges (host allowlist, the write grant, the vault key). The capture keeps the method beside the URL.
export const hNetRequest = async (manifest, req) => {
  let what = "";
  try {
    const q = JSON.parse(req);
    what = `${String(q.method || "GET").toUpperCase()} ${String(q.url || "")}`.slice(0, 200);
  } catch {
    what = "(unreadable request)";
  }
  try {
    const r = await api("/net/request", { app_id: manifest.id, req });
    capPush({
      kind: "net",
      url: what,
      ok: !!r.ok,
      status: r.status,
      body: String(r.body ?? "").slice(0, 1200),
      error: r.error,
      ...(r.code ? { code: r.code } : {}),
    });
    return r.ok ? { status: r.status, body: r.body, headers: r.headers } : { error: r.error };
  } catch (e) {
    capPush({ kind: "net", url: what, error: String(e) });
    return { error: String(e) };
  }
};

export const hAiAsk = async (manifest, prompt) => {
  try {
    const r = await api("/ai/ask", { app_id: manifest.id, prompt });
    capPush({ kind: "ai", ok: !!r.ok, error: r.error });
    return r.ok ? { text: r.text } : { error: r.error };
  } catch (e) {
    capPush({ kind: "ai", error: String(e) });
    return { error: String(e) };
  }
};

// Server-backed app storage → the app's KV lives on the orchestrator, SHARED across the owner's devices.
// store.js (IndexedDB) stays as a per-origin OFFLINE CACHE; this is the source of truth, so a phone / new
// browser sees the same app state instead of starting blank. base64 is chunked because KV values can be MBs
// and spreading a big Uint8Array into fromCharCode overflows the call stack.
const bytesToB64 = (u8) => {
  let s = "";
  const C = 0x8000;
  for (let i = 0; i < u8.length; i += C) s += String.fromCharCode.apply(null, u8.subarray(i, i + C));
  return btoa(s);
};

const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export const hLoadStorage = async (manifest) => {
  try {
    const r = await api("/app/kv/get", appRef(manifest));
    if (!r || !r.ok) return null;
    const out = {};
    for (const k in r.kv) out[k] = b64ToBytes(r.kv[k]);
    return out;
  } catch {
    return null;
  } // null → caller keeps the local IndexedDB cache (offline / server unreachable)
};

export const hWriteStorage = async (manifest, key, value) => {
  try {
    await api("/app/kv/set", { ...appRef(manifest), key, value: value == null ? null : bytesToB64(value) });
  } catch (e) {
    console.warn("[shell] an app's storage write did not reach the orchestrator", e);
  }
};

// The file picker now lives INSIDE the app frame (sdk.js owns a hidden <input>, clicked synchronously
// on the app's own tap so the native picker opens with no extra modal). The picked File arrives here as
// a "file-pick" message; the shell device-signs + uploads it. The app's WASM still never sees the bytes.
// hex SHA-256 of an ArrayBuffer (bounded to whatever slice we pass in).
export const sha256Hex = async (buf) => {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

// A big upload can take 10s+ on mobile; show a dismiss-proof progress overlay so it never looks frozen.
const uploadOverlay = () => {
  const ov = el("div", "modal-ov");
  const box = el("div", "modal-box");
  const h = el("div", "modal-h", t("up.title"));
  const sub = el("div", "modal-sub", t("up.prep"));
  box.append(h, sub);
  ov.append(box);
  document.body.append(ov);
  return {
    set: (pct, note) => {
      sub.textContent = note || `${pct}%`;
    },
    done: () => ov.remove(),
  };
};

const PART_SIZE = 8 * 1024 * 1024; // keep ≤ server PART_MAX

const UPLOAD_TOTAL_MAX = 300 * 1024 * 1024;

// Small file → one device-signed POST. Media shows via a media node (host-rendered, any size),
// so there is NO client downscale (that was only for the old base64-inline path).
const uploadSingle = async (manifest, file) => {
  const appId = manifest.id;
  const buf = await file.arrayBuffer();
  const hash = await sha256Hex(buf);
  const mime = file.type || "application/octet-stream";
  const send = async () => {
    const sig = await OS.sign(`upload-app:${appId}:${hash}`);
    const q = new URLSearchParams({ ...appRef(manifest), name: file.name, mime, sig });
    const r = await fetch(`${ORCH_URL}/file/upload-to-app?${q}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: buf,
    });
    return r.json();
  };
  let r = await send();
  if (isBadSignature(r)) {
    await rePairDevice(ORCH_URL);
    r = await send();
  }
  return r;
};

// Large file → chunked multipart, parts uploaded CONCURRENTLY. A single stream to R2 is latency-bound
// (~5 Mbps from the VM), but 4 parallel streams hit ~21 Mbps aggregate — a ~4× speedup — because the
// link isn't saturated, the round-trip is. Each ~8MB part is device-signed + retried independently, so
// a dropped connection costs one part, not the whole video. R2 is driven server-side (creds stay there).
const UPLOAD_CONCURRENCY = 4;

const uploadMultipart = async (manifest, file, ui) => {
  const appId = manifest.id;
  const mime = file.type || "application/octet-stream";
  const initSig = await OS.sign(`upload-init:${appId}:${file.name}:${mime}:${file.size}`);
  const init = await api("/file/upload-init", { ...appRef(manifest), name: file.name, mime, size: file.size, sig: initSig });
  if (!init.ok) return init;
  const uploadId = init.upload_id;
  const partSize = Math.min(PART_SIZE, init.part_size || PART_SIZE);
  const total = Math.ceil(file.size / partSize);

  const uploadOne = async (i) => {
    const buf = await file.slice(i * partSize, Math.min(file.size, (i + 1) * partSize)).arrayBuffer();
    const hash = await sha256Hex(buf);
    const sig = await OS.sign(`upload-part:${appId}:${uploadId}:${i + 1}:${hash}`);
    const q = new URLSearchParams({ upload_id: uploadId, part: String(i + 1), sig });
    let last = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await (
          await fetch(`${ORCH_URL}/file/upload-part?${q}`, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: buf,
          })
        ).json();
        if (r.ok) return;
        last = r;
      } catch (e) {
        last = { ok: false, error: String((e && e.message) || e) };
      }
    }
    throw new Error((last && last.error) || t("up.partfail", { n: i + 1 }));
  };

  // Pool of workers pulling the next part index until exhausted or one fails.
  let next = 0,
    done = 0,
    failed = null;
  const worker = async () => {
    while (failed === null) {
      const i = next++;
      if (i >= total) return;
      try {
        await uploadOne(i);
        done++;
        ui && ui.set(Math.round((done / total) * 100), t("up.parts", { done, total }));
      } catch (e) {
        if (failed === null) failed = e;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, total) }, worker));

  if (failed) {
    try {
      await api("/file/upload-abort", { upload_id: uploadId });
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    return { ok: false, error: String((failed && failed.message) || failed) };
  }
  const doneSig = await OS.sign(`upload-done:${appId}:${uploadId}:${file.size}`);
  return await api("/file/upload-complete", { upload_id: uploadId, total_parts: total, sig: doneSig });
};

// Upload a device file INTO an app's private namespace. ALWAYS resolves (never rejects) → the app
// never gets stuck waiting for a result. Returns {ok,key,name,mime,size}. `ui` (optional) is a shared
// progress overlay (batch upload passes one for all files); without it, a large file makes its own.
const uploadToApp = async (manifest, file, ui = null) => {
  let ownUi = null;
  try {
    if (file.size > UPLOAD_TOTAL_MAX) return { ok: false, error: t("up.toobig", { mb: Math.round(UPLOAD_TOTAL_MAX / 1048576) }) };
    if (file.size <= PART_SIZE) return await uploadSingle(manifest, file);
    if (!ui) {
      ownUi = uploadOverlay();
      ui = ownUi;
      ui.set(0, t("up.start"));
    }
    return await uploadMultipart(manifest, file, ui);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    if (ownUi) ownUi.done();
  }
};

export const hFileOp = async (manifest, m) => {
  const path = m.op === "put" ? "/file/put" : m.op === "get" ? "/file/get" : m.op === "delete" ? "/file/del" : "/file/list";
  try {
    return await api(path, { ...appRef(manifest), key: m.key, content: m.content, prefix: m.prefix });
  } catch (e) {
    return { error: String(e) };
  }
};

// The app frame picked device files (or cancelled). Device-sign + upload EACH into the app's private
// namespace; return one result per file → the shell delivers one files/upload event per file.
export const hFilePick = async (manifest, m) => {
  const files = Array.isArray(m.files) ? m.files : m.file ? [m.file] : [];
  if (!files.length) return { results: [] }; // cancelled → shell sends a single "đã huỷ"
  const multi = files.length > 1;
  const ui = multi || files.some((f) => f.size > PART_SIZE) ? uploadOverlay() : null;
  const results = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (ui) ui.set(Math.round((i / files.length) * 100), multi ? t("up.fileof", { i: i + 1, n: files.length, name: f.name }) : f.name);
      const r = await uploadToApp(manifest, f, ui);
      results.push(
        r.ok ? { ok: true, key: r.key, name: r.name, mime: r.mime, size: r.size } : { ok: false, error: r.error || t("up.fail") },
      );
    }
  } finally {
    if (ui) ui.done();
  }
  return { results };
};

// media-node: the app references a private key; mint a short-lived OS URL for its <img>/<video> src.
export const MEDIA_ORIGIN = (() => {
  try {
    return new URL(ORCH_URL).origin;
  } catch {
    return ORCH_URL;
  }
})();

export const hMediaUrl = async (manifest, key) => {
  try {
    const r = await api("/app-media-url", { ...appRef(manifest), key });
    return r.ok ? { url: ORCH_URL + r.url } : { error: r.error };
  } catch (e) {
    return { error: String(e) };
  }
};

// external-bucket: get/put/list on the owner-registered bucket the app declared (OS signs server-side).
export const hBucketOp = async (manifest, m) => {
  const path = m.op === "put" ? "/bucket/put" : m.op === "get" ? "/bucket/get" : "/bucket/list";
  try {
    const r = await api(path, { app_id: manifest.id, key: m.key, content: m.content, content_type: m.contentType, prefix: m.prefix });
    capPush({ kind: "bucket", op: m.op, key: m.key || m.prefix, ok: !!r.ok, error: r.error });
    return r;
  } catch (e) {
    return { error: String(e) };
  }
};

// connector op → the orchestrator routes to the registered backend (MCP / OAuth HTTP), enforces allow, holds creds.
export const hConnectorOp = async (manifest, m) => {
  try {
    const r = await api("/connector/op", { app_id: manifest.id, connector: m.connector, op: m.op });
    capPush({ kind: "connector", op: m.connector, ok: !!r.ok, error: r.error });
    return r;
  } catch (e) {
    return { error: String(e) };
  }
};

// owner-approved context pack → the pack the OWNER reviewed/edited/approved for this app (or "" if none).
// An app's copy control was tapped (sdk.js → sandbox.js). The frame is untrusted: copy only while the owner's
// tap is still fresh (a tap inside the frame counts for this page too), never on a message that arrives cold.
export const hCopy = async (_manifest, text) => {
  if (navigator.userActivation && !navigator.userActivation.isActive) return;
  toast((await copyText(String(text))) ? t("app.copied") : t("app.copyfail"));
};

// A home tile asked to open its app (docs/view-layer.md section 4). Like copy, only while the owner's tap is still
// fresh, so a tile cannot open windows on its own. It opens the tile's OWN app, never another one.
export const hOpenApp = async (manifest, item) => {
  if (navigator.userActivation && !navigator.userActivation.isActive) return;
  await openApp(manifest, "", item);
};

// Where the device is, for an app granted `location` (docs/device.md). The browser asks the owner once for
// this page; the app's own grant (approved at publish) decides whether it gets the exact spot or ~1 km.
const MOCK_PLACE = { lat: 21.03, lon: 105.85, accuracy: 1000 }; // headless gates: no prompt to hang on

export const hLocate = (manifest) =>
  new Promise((resolve) => {
    const grant = manifest.capabilities?.location;
    if (!grant) return resolve({ error: t("loc.nogrant") });
    if (navigator.webdriver) return resolve({ ok: true, ...MOCK_PLACE });
    if (!navigator.geolocation || !window.isSecureContext) return resolve({ error: t("loc.insecure") });
    const precise = !!grant.precise;
    const round = (n) => (precise ? n : Math.round(n * 100) / 100);
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          ok: true,
          lat: round(pos.coords.latitude),
          lon: round(pos.coords.longitude),
          accuracy: precise ? Math.round(pos.coords.accuracy) : Math.max(1000, Math.round(pos.coords.accuracy)),
        }),
      (err) =>
        resolve({ error: err && err.code === 1 ? t("loc.denied") : err && err.code === 3 ? t("loc.timeout") : t("loc.unavailable") }),
      { enableHighAccuracy: precise, timeout: 15000, maximumAge: 300000 },
    );
  });

export const hFetchContext = async (manifest) => {
  try {
    const r = await api("/context/get", appRef(manifest));
    return r && r.ok ? String(r.pack || "") : "";
  } catch {
    return "";
  }
};

// bucket media node → mint an OS streaming URL (Range passthrough) for the <video>/<img> src.
export const hBucketUrl = async (manifest, key) => {
  try {
    const r = await api("/bucket-media-url", { app_id: manifest.id, key });
    return r.ok ? { url: ORCH_URL + r.url } : { error: r.error };
  } catch (e) {
    return { error: String(e) };
  }
};

// One of the app's own pictures → the address the OS serves it at, with a token for that picture.
export const hPictureUrl = async (manifest, name) => {
  try {
    const r = await api("/app-picture-url", { app_id: manifest.id, name });
    return r.ok ? { url: ORCH_URL + r.url } : { error: r.error };
  } catch (e) {
    return { error: String(e) };
  }
};

// How many frames a second each open graphics app draws, shown in a small box when the page's address carries
// "gfxdebug" (…/#gfxdebug). Of the graphics apps that are open only one may draw (graphics/running.js); whether
// that holds on a device cannot be read from outside a phone's browser, so the shell can say it itself.
const gfxRates = new Map(); // window id → { name, fps }
const noteGfxRate = (win, fps) => {
  if (!/[?#&]gfxdebug\b/.test(location.href)) return;
  if (win.closed) gfxRates.delete(win.id);
  else gfxRates.set(win.id, { name: String(win.manifest?.id || win.id), fps });
  for (const id of [...gfxRates.keys()]) if (!appWins.has(id)) gfxRates.delete(id);
  let box = document.getElementById("gfx-debug");
  if (!box) {
    box = el("div", "");
    box.id = "gfx-debug";
    box.setAttribute(
      "style",
      "position:fixed;left:6px;top:calc(6px + env(safe-area-inset-top));z-index:99998;pointer-events:none;font:11px/1.35 ui-monospace,monospace;background:rgba(0,0,0,0.72);color:#fff;padding:4px 7px;border-radius:6px;white-space:pre",
    );
    document.body.append(box);
  }
  box.textContent = [...gfxRates.values()].map((g) => `${g.name}  ${g.fps} fps`).join("\n");
};

export const appHandlers = (win) => ({
  mount: win.body,
  theme: themeVars(),
  capture: S._reviewCap != null, // probe run → ask the view iframe to post its rendered text back
  onViewText: (t) => capPush({ kind: "view", text: String(t).slice(0, 2000) }),
  // A press inside the app (sdk.js): its window comes to the front, unless it is the one in front already.
  onPointerDown: () => {
    if (S.focusedId !== win.id && !win.minimized && !win.closed) focusWin(win);
  },
  onLaunched: () => {
    // A home tile opened this window at an item (share-dnd.js openApp): the app runs now, so it can be told.
    // After this turn, so the handle launchApp returns is in place.
    win.launched = true;
    if (win.openAt) {
      const item = win.openAt;
      win.openAt = "";
      setTimeout(() => win.handle?.sendEvent({ source: "open", item }), 0);
    }
    // view-tier or graphics app: the iframe is the tile — drop the "opening…" placeholder.
    if (win.manifest?.tier === "view" || isGraphicsApp(win.manifest)) {
      for (const c of [...win.body.children]) if (!c.classList.contains("app-frame")) c.remove();
    }
    // Give the freshly-opened window the keyboard — unless focus already moved on.
    if (S.focusedId === win.id)
      try {
        win.body.querySelector("iframe.app-frame")?.contentWindow?.focus();
      } catch {
        /* best effort: the browser may refuse this, and nothing depends on it */
      }
  },
  onError: (m, kind) => {
    capPush({ kind: "error", errorKind: kind, message: String(m).slice(0, 300) });
    if (kind === "app-error") reportAndHeal(win, m);
    else
      win.body.replaceChildren(
        stateView({
          kind: "error",
          title: t("app.err"),
          body: t("win.fail.body", { name: win.manifest.name?.[S.shell.lang] || win.manifest.name?.vi || win.id }),
          detail: m,
          actions: [
            { label: t("common.retry"), primary: true, onClick: () => openApp(win.manifest, String(Date.now())) },
            { label: t("common.close"), onClick: () => closeWin(win, true) },
          ],
        }),
      );
  },
  onRender: (treeStr) => {
    let obj;
    try {
      obj = JSON.parse(treeStr);
    } catch {
      return;
    }
    stopCanvas(win);
    win.body.replaceChildren();
    renderTree(win.body, obj, (cardId, actionId, itemId, values) => sendAction(win, cardId, actionId, itemId, values), win.manifest);
    if (S._reviewCap) capPush({ kind: "view", text: (win.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 2000) });
  },
  onFrame: (sceneStr) => drawFrame(sceneStr, win),
  onNotify: (m) => hAppNotify(win.manifest, m),
  onLog: (m) => {
    capPush({ kind: "log", level: m?.level, message: String(m?.message ?? "").slice(0, 300) });
  },
  onDataCommit: hDataCommit,
  onExportDoc: async (manifest, etype, format, html, fname) => {
    const fmt = String(format || "pdf").toLowerCase();
    toast(t("exp.busy"), `${etype || t("exp.doc")} → ${fmt.toUpperCase()}`);
    try {
      // WYSIWYG path: the app sent its CURRENT view as HTML → render it to PDF verbatim (no LLM). Only for
      // PDF; `md` output has no clean view→markdown path, so it keeps the entity route below.
      if (html && fmt === "pdf") {
        const inlined = await inlineHtmlMedia(html, manifest); // swap OS media URLs → data URIs (export chrome has net cut)
        // manifest.name is an i18n object {vi,en} (not a string) — pick the current language; fall back to the
        // entity type. Strip only filesystem-illegal chars so Vietnamese names stay intact (not \w which is ASCII).
        // Filename: the app's own name for the doc (export action's 4th part) wins — it knows the best name
        // (a form isn't named after the Form Builder APP). Else the i18n app name, else the entity type.
        const nm = manifest.name;
        const base =
          (fname && fname.trim()) || (typeof nm === "string" && nm) || nm?.[S.shell.lang] || nm?.vi || nm?.en || etype || "export";
        const name = `${
          String(base)
            .replace(/\.pdf$/i, "")
            .replace(/[\/\\:*?"<>|]+/g, "")
            .replace(/\s+/g, " ")
            .trim() || "export"
        }.pdf`;
        const r = await api("/export", { html: inlined, name });
        if (r && r.ok) toast(t("exp.done"), t("exp.done.body", { name: r.name }));
        else toast(t("exp.fail"), (r && r.error) || t("exp.fail.body"));
        return;
      }
      // Fallback (no view html, or md output): entity → LLM-authored document.
      const r = await api("/export/entity", { app_id: manifest.id, type: etype, format: fmt });
      if (r && r.ok) toast(t("exp.done"), t("exp.done.body", { name: r.name }));
      else toast(t("exp.fail"), (r && r.error) || t("exp.fail.body"));
    } catch (e) {
      toast(t("exp.fail"), String((e && e.message) || e));
    }
  },
  fetchEntities: async (manifest) => {
    const types = manifest.capabilities?.data?.read || [];
    const out = [];
    for (const t of types) {
      try {
        const r = await api("/data/query", { app_id: manifest.id, filter: { type: t } });
        if (r.ok) out.push(...r.items);
      } catch {
        /* the orchestrator is unreachable or refused: what is on screen stays as it is */
      }
    }
    return out;
  },
  onAiAsk: hAiAsk,
  onNetGet: hNetGet,
  onNetRequest: hNetRequest,
  onFileOp: hFileOp,
  onFilePick: hFilePick,
  onMediaUrl: hMediaUrl,
  onBucketOp: hBucketOp,
  onConnectorOp: hConnectorOp,
  onBucketUrl: hBucketUrl,
  onPictureUrl: hPictureUrl,
  onStats: (st) => noteGfxRate(win, st.fps), // a graphics app's frames a second (js/graphics/)
  fetchContext: hFetchContext,
  onCopy: hCopy,
  onLocate: hLocate,
  loadStorage: hLoadStorage,
  writeStorage: hWriteStorage,
  onDragStart: dndStart,
  onDragMove: dndMove,
  onDragEnd: dndEnd,
  mediaOrigin: MEDIA_ORIGIN,
});

const sendAction = (win, cardId, actionId, itemId, values) => {
  win.recent.push({ card_id: cardId, action_id: actionId, item_id: itemId ?? null });
  if (win.recent.length > 20) win.recent.shift();
  win.handle?.sendEvent({
    card_id: cardId,
    action_id: actionId,
    item_id: itemId ?? null,
    values: values ?? null,
    ts: new Date().toISOString(),
  });
};

const drawFrame = (sceneStr, win) => {
  if (win.canvasSession) {
    win.canvasSession.draw(sceneStr);
    return;
  }
  let scene;
  try {
    scene = JSON.parse(sceneStr);
  } catch {
    return;
  }
  win.body.replaceChildren();
  const cv = el("canvas", "game-canvas");
  cv.width = scene.w;
  cv.height = scene.h;
  win.body.append(cv);
  const ctx = cv.getContext("2d");
  const emit = (ev, phase) => {
    ev.preventDefault();
    const r = cv.getBoundingClientRect();
    // object-fit:contain letterboxes the bitmap — map the pointer through the fit.
    const scale = Math.min(r.width / scene.w, r.height / scene.h) || 1;
    const ox = (r.width - scene.w * scale) / 2;
    const oy = (r.height - scene.h * scale) / 2;
    const x = Math.max(0, Math.min(scene.w, Math.round((ev.clientX - r.left - ox) / scale)));
    const y = Math.max(0, Math.min(scene.h, Math.round((ev.clientY - r.top - oy) / scale)));
    win.handle?.sendEvent({ source: "canvas", event: "pointer", phase, x, y });
  };
  // Stream the FULL pointer sequence — down → move (while pressed) → up — so apps can do smooth freehand
  // drawing + drag, not just discrete taps. (Previously only "down" was sent, which made a whiteboard draw a
  // line to each tap instead of following the drag.) Pointer-capture keeps move/up flowing off-canvas.
  let drawing = false;
  cv.addEventListener("pointerdown", (ev) => {
    drawing = true;
    try {
      cv.setPointerCapture(ev.pointerId);
    } catch {
      /* best effort: the browser may refuse this, and nothing depends on it */
    }
    emit(ev, "down");
  });
  cv.addEventListener("pointermove", (ev) => {
    if (drawing) emit(ev, "move");
  });
  const end = (ev) => {
    if (!drawing) return;
    drawing = false;
    emit(ev, "up");
  };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
  const timer = setInterval(() => win.handle?.sendEvent({ source: "timer", event: "tick", ms: 33 }), 33);
  win.canvasSession = {
    draw: (s) => drawScene(ctx, s),
    stop: () => {
      clearInterval(timer);
      cv.remove();
    },
  };
  drawScene(ctx, sceneStr);
};

export const stopCanvas = (win) => {
  if (win.canvasSession) {
    win.canvasSession.stop();
    win.canvasSession = null;
  }
};

const reportAndHeal = (win, message) => {
  api("/reports", { app_id: win.manifest.id, version: win.manifest.version, error: message, events: win.recent.slice(-20) }).catch(
    () => {},
  );
};
