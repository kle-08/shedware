// The HTTP server of the orchestrator: CORS, the reverse proxy to service containers, and every route.
// Each route only unpacks the request and calls a handler that lives in its own module.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3). docs/routes.md lists the routes and what each checks.
import { modelStatus } from "../llm/model-status.ts";
import type { createActivity } from "../activity/log.ts";
import type { createApprovals } from "../approvals/approvals.ts";
import type { createAppAdmin } from "../apps/admin.ts";
import type { createBuildFlow } from "../build/flow.ts";
import type { createModelSettings } from "../config/model-settings.ts";
import type { createProviderSetting } from "../llm/provider-setting.ts";
import type { createPictureMaker } from "../integrations/picture-maker.ts";
import type { createSpeech } from "../integrations/speech.ts";
import type { createAppData } from "../data/app-data.ts";
import type { createDesignDrafts } from "../design/drafts.ts";
import type { createFileOps } from "../files/ai-ops.ts";
import type { createAppMedia } from "../files/app-media.ts";
import type { createAppPictures } from "../files/app-pictures.ts";
import type { createUploads } from "../files/uploads.ts";
import type { createBucketMedia } from "../integrations/bucket-media.ts";
import type { createBucketAccess } from "../integrations/bucket.ts";
import type { createConnectors } from "../integrations/connectors.ts";
import type { createMasterTurn } from "../master/turn.ts";
import type { createNotifications } from "../notify/notifications.ts";
import type { createCapHandlers } from "../runtime/cap-handlers.ts";
import type { createScheduleSweep } from "../runtime/schedule-sweep.ts";
import type { createServices } from "../services/services.ts";
import type { createShellLayout } from "../shell/layout.ts";
import type { createSkins } from "../skins/skins.ts";
import { isBundledSkin } from "../skins/bundled.ts";
import type { createBrowser } from "../browser/browser.ts";
import type { createBrowserAgent } from "../browser/agent.ts";
import type { CoreDeps } from "../types/os.ts";
import { storageFor } from "../lib/app-storage.ts";
import {
  authRequired,
  dropSessionsOf,
  newChallenge,
  openSession,
  sessionDevice,
  sessionFromOrigin,
  sessionValid,
  tokenOf,
} from "../security/sessions.ts";
import { issueLocalToken, localTokenValid } from "../security/local-token.ts";
import { announceOnRequest, pairingCode } from "../security/pairing.ts";
import { deviceId, isPaired, pairDevice, pairedDevices, removeDevice, verifyDevice } from "../security/devices.ts";
import { settings } from "../config/settings.ts";
import { createSayResults, keepingAnswer } from "./say-results.ts";
import { fromOwnPage, hostAllowed, originAllowed, parseAllowed } from "./origin.ts";
import { log } from "../lib/log.ts";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { isUtf8 } from "node:buffer";
import { paths } from "../config/paths.ts";
import { applyMemoryOps, currentMemory } from "../master/distill.mjs";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { runFuzzScan, scanCandidates, staleApps } from "../build/improver.mjs";
import { revertApp } from "../build/pipeline.mjs";
import { pendingList } from "../approvals/approvals.ts";
import { loadR2, del as r2del, getBytes as r2getBytes } from "../storage/r2.mjs";
import { THUMB_MAX, dropThumbs, getThumb, handleThumbPut } from "../files/thumbs.ts";
import { SPEECH_MAX_BYTES } from "../integrations/speech.ts";
import { getService, listServices, statusService, stopService } from "../runtime/services.mjs";
import { BAD_SIGNATURE_TEXT, badSignature } from "../lib/fail.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx"> & {
  ctx: any;
  contextStore: any;
  builder: any;
  sseClients: any;
  push: ReturnType<typeof createNotifications>["push"];
  setPresence: ReturnType<typeof createNotifications>["setPresence"];
  notifyTiming: ReturnType<typeof createNotifications>["notifyTiming"];
  setNotifyTiming: ReturnType<typeof createNotifications>["setNotifyTiming"];
  notifySources: ReturnType<typeof createNotifications>["notifySources"];
  setNotifySource: ReturnType<typeof createNotifications>["setNotifySource"];
  notifState: ReturnType<typeof createNotifications>["notifState"];
  markNotifsRead: ReturnType<typeof createNotifications>["markNotifsRead"];
  notifyOwner: ReturnType<typeof createNotifications>["notifyOwner"];
  handleAppNotify: ReturnType<typeof createNotifications>["handleAppNotify"];
  activityRing: ReturnType<typeof createActivity>["activityRing"];
  handleGetModels: ReturnType<typeof createModelSettings>["handleGetModels"];
  handleSetModels: ReturnType<typeof createModelSettings>["handleSetModels"];
  handlePictureUrl: ReturnType<typeof createAppPictures>["handlePictureUrl"];
  handlePicture: ReturnType<typeof createAppPictures>["handlePicture"];
  handleIconUrls: ReturnType<typeof createAppPictures>["handleIconUrls"];
  handleGetProvider: ReturnType<typeof createProviderSetting>["handleGetProvider"];
  handleSetProvider: ReturnType<typeof createProviderSetting>["handleSetProvider"];
  handleCheckProvider: ReturnType<typeof createProviderSetting>["handleCheckProvider"];
  handleTryProvider: ReturnType<typeof createProviderSetting>["handleTryProvider"];
  handleGetPictures: ReturnType<typeof createPictureMaker>["handleGetPictures"];
  handleSetPictures: ReturnType<typeof createPictureMaker>["handleSetPictures"];
  handleGetPictureModels: ReturnType<typeof createPictureMaker>["handleGetPictureModels"];
  handleSpeechState: ReturnType<typeof createSpeech>["handleSpeechState"];
  handleTranscribe: ReturnType<typeof createSpeech>["handleTranscribe"];
  runBackup: any;
  builds: any;
  runNightly: any;
  runDistill: any;
  shellState: ReturnType<typeof createShellLayout>["shellState"];
  handleShellCommit: ReturnType<typeof createShellLayout>["handleShellCommit"];
  patchShell: ReturnType<typeof createShellLayout>["patchShell"];
  workspaceOp: ReturnType<typeof createShellLayout>["workspaceOp"];
  buildingList: ReturnType<typeof createBuildFlow>["buildingList"];
  /** Skin builds under way (skins.ts): counted with the builds in the health answer. */
  skinJobs: () => string[];
  trackedRequest: ReturnType<typeof createBuildFlow>["trackedRequest"];
  importApp: ReturnType<typeof createBuildFlow>["importApp"];
  healApp: ReturnType<typeof createBuildFlow>["healApp"];
  cancelBuild: ReturnType<typeof createBuildFlow>["cancelBuild"];
  amendBuild: ReturnType<typeof createBuildFlow>["amendBuild"];
  pendingSkins: ReturnType<typeof createSkins>["pendingSkins"];
  readActiveSkin: ReturnType<typeof createSkins>["readActiveSkin"];
  appliedSkin: ReturnType<typeof createSkins>["appliedSkin"];
  storedSkins: ReturnType<typeof createSkins>["storedSkins"];
  skinPreviews: ReturnType<typeof createSkins>["skinPreviews"];
  bundledSkins: ReturnType<typeof createSkins>["bundledSkins"];
  applySkin: ReturnType<typeof createSkins>["applySkin"];
  handleSkinDelete: ReturnType<typeof createSkins>["handleSkinDelete"];
  startRedesign: ReturnType<typeof createSkins>["startRedesign"];
  startRepair: ReturnType<typeof createSkins>["startRepair"];
  handleExportEntity: ReturnType<typeof createAppData>["handleExportEntity"];
  handleDataDelete: ReturnType<typeof createAppData>["handleDataDelete"];
  handleDataCatalog: ReturnType<typeof createAppData>["handleDataCatalog"];
  handleDataList: ReturnType<typeof createAppData>["handleDataList"];
  handleDataRestore: ReturnType<typeof createAppData>["handleDataRestore"];
  handleDataItem: ReturnType<typeof createAppData>["handleDataItem"];
  handleAppKvGet: ReturnType<typeof createAppData>["handleAppKvGet"];
  handleAppKvSet: ReturnType<typeof createAppData>["handleAppKvSet"];
  handleOrganizeFiles: ReturnType<typeof createAppData>["handleOrganizeFiles"];
  handleData: ReturnType<typeof createAppData>["handleData"];
  handleDesignSave: ReturnType<typeof createDesignDrafts>["handleDesignSave"];
  handleDesignGet: ReturnType<typeof createDesignDrafts>["handleDesignGet"];
  handleDesignList: ReturnType<typeof createDesignDrafts>["handleDesignList"];
  handleDesignDelete: ReturnType<typeof createDesignDrafts>["handleDesignDelete"];
  handleDesignGenerate: ReturnType<typeof createDesignDrafts>["handleDesignGenerate"];
  handleDesignPromote: ReturnType<typeof createDesignDrafts>["handleDesignPromote"];
  handleAiAsk: ReturnType<typeof createCapHandlers>["handleAiAsk"];
  handleNetGet: ReturnType<typeof createCapHandlers>["handleNetGet"];
  handleNetPost: ReturnType<typeof createCapHandlers>["handleNetPost"];
  handleNetRequest: ReturnType<typeof createCapHandlers>["handleNetRequest"];
  handleFileOp: ReturnType<typeof createCapHandlers>["handleFileOp"];
  TASK_RUN_USD: any;
  tasks: any;
  decideTask: any;
  setTask: any;
  handleUpload: ReturnType<typeof createUploads>["handleUpload"];
  handleUploadToApp: ReturnType<typeof createUploads>["handleUploadToApp"];
  handleUploadInit: ReturnType<typeof createUploads>["handleUploadInit"];
  handleUploadPart: ReturnType<typeof createUploads>["handleUploadPart"];
  handleUploadComplete: ReturnType<typeof createUploads>["handleUploadComplete"];
  handleUploadAbort: ReturnType<typeof createUploads>["handleUploadAbort"];
  handleAppMediaUrl: ReturnType<typeof createAppMedia>["handleAppMediaUrl"];
  handleAppMedia: ReturnType<typeof createAppMedia>["handleAppMedia"];
  handleBucketOp: ReturnType<typeof createBucketAccess>["handleBucketOp"];
  listConnectors: ReturnType<typeof createConnectors>["listConnectors"];
  handleConnectorRegister: ReturnType<typeof createConnectors>["handleConnectorRegister"];
  handleConnectorTools: ReturnType<typeof createConnectors>["handleConnectorTools"];
  handleConnectorRemove: ReturnType<typeof createConnectors>["handleConnectorRemove"];
  handleConnectorOp: ReturnType<typeof createConnectors>["handleConnectorOp"];
  handleConnectorTry: ReturnType<typeof createConnectors>["handleConnectorTry"];
  runner: ReturnType<typeof createScheduleSweep>["runner"];
  handleBucketMediaUrl: ReturnType<typeof createBucketMedia>["handleBucketMediaUrl"];
  handleBucketMedia: ReturnType<typeof createBucketMedia>["handleBucketMedia"];
  handleBucketRegister: ReturnType<typeof createBucketMedia>["handleBucketRegister"];
  startExport: ReturnType<typeof createFileOps>["startExport"];
  serviceState: ReturnType<typeof createServices>["serviceState"];
  vaultItems: ReturnType<typeof createServices>["vaultItems"];
  handleSecretSet: ReturnType<typeof createServices>["handleSecretSet"];
  handleSecretDelete: ReturnType<typeof createServices>["handleSecretDelete"];
  restartService: ReturnType<typeof createServices>["restartService"];
  handleDelete: ReturnType<typeof createAppAdmin>["handleDelete"];
  handlePurge: ReturnType<typeof createAppAdmin>["handlePurge"];
  handleTrashList: ReturnType<typeof createAppAdmin>["handleTrashList"];
  handleRestore: ReturnType<typeof createAppAdmin>["handleRestore"];
  handlePurgeApp: ReturnType<typeof createAppAdmin>["handlePurgeApp"];
  handleSay: ReturnType<typeof createMasterTurn>["handleSay"];
  handleApproval: ReturnType<typeof createApprovals>["handleApproval"];
  browser: ReturnType<typeof createBrowser>;
  /** The assistant's browser and the agent that drives it (browser/agent.ts). */
  masterBrowser: ReturnType<typeof createBrowser>;
  browserAgent: ReturnType<typeof createBrowserAgent>;
};

const MB = 1024 * 1024;
const JSON_BODY_MAX = 8 * MB;
/**
 * The request headers a proxied service receives: the caller's, minus the session token and cookie (those are
 * for the orchestrator), with the service's own host.
 */
/**
 * What a service's page is allowed to be: a page with an origin of its own. It is answered from the API's
 * address, and without this it IS the API's origin to the browser: it could open an API route in a frame or a
 * popup (by way of a redirect on another site, which hides where the request came from), read the answer, and
 * register a service worker over the whole API. `sandbox` without `allow-same-origin` gives the page an origin
 * nothing else has. The cost: the page's own scripts cannot call its service through /svc/ with the owner's
 * session (the browser sends no cookie from such a page); links and plain page loads still work.
 */
export const SERVICE_PAGE_POLICY = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

/**
 * The response headers of a proxied service, as the browser gets them: its own, minus any cookie named like the
 * orchestrator's session (a service answers from the API's origin, so it could otherwise replace the owner's),
 * minus the header that would let its page register a service worker above its own path, and with
 * SERVICE_PAGE_POLICY added beside whatever policy the service sent (a browser applies every policy it is
 * given, so the service cannot take this one back).
 */
export const serviceResponseHeaders = (headers: Record<string, any>) => {
  const out: Record<string, any> = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const n = name.toLowerCase();
    if (n === "service-worker-allowed") continue;
    out[n] = value;
  }
  const own = out["content-security-policy"];
  out["content-security-policy"] = [SERVICE_PAGE_POLICY, ...(own === undefined ? [] : Array.isArray(own) ? own : [own])];
  const cookies = out["set-cookie"];
  if (cookies) {
    const kept = (Array.isArray(cookies) ? cookies : [cookies]).filter((c) => !/^\s*pai_session\s*=/i.test(String(c)));
    if (kept.length) out["set-cookie"] = kept;
    else delete out["set-cookie"];
  }
  return out;
};

export const forwardedHeaders = (headers: Record<string, any>, hostPort: number) => {
  const out: Record<string, any> = { ...headers, host: `127.0.0.1:${hostPort}` };
  if (/^bearer\s/i.test(String(out.authorization || ""))) delete out.authorization;
  if (out.cookie) {
    const rest = String(out.cookie)
      .split(";")
      .map((c) => c.trim())
      .filter((c) => c && !/^pai_session=/i.test(c));
    if (rest.length) out.cookie = rest.join("; ");
    else delete out.cookie;
  }
  return out;
};

/**
 * The content type a stored file is served with. Text without a charset is said to be UTF-8, which is how the OS
 * writes text: a browser left to guess reads it as Latin-1, and Vietnamese turns into "Ä\u0091áº¡i" (seen with a
 * book the browser agent saved, opened from the Files folder).
 */
export const blobType = (mime: unknown, bytes?: Uint8Array): string => {
  const m = String(mime || "").trim() || "application/octet-stream";
  const textual = /^text\//i.test(m) || /^application\/(json|xml|javascript)\b/i.test(m) || /\+(json|xml)\b/i.test(m);
  // Only text that IS UTF-8 is said to be: an older file in another encoding (Windows-1258, VNI) is left for the
  // browser to guess, as before, rather than shown as "�".
  if (bytes && !isUtf8(bytes)) return m;
  return textual && !/;\s*charset=/i.test(m) ? `${m}; charset=utf-8` : m;
};

/**
 * The headers a stored file is served with at /file/blob/. The file may come from anywhere: the owner's upload,
 * or a page the browser agent saved. Served from the orchestrator's own address, a page or a picture that runs a
 * script would run it there, with the owner's cookie. So nothing is sniffed into another type; a page (HTML,
 * XHTML, XML) or a script is only downloaded, never shown; and everything else shown runs in a sandbox with no
 * script and an origin of its own, except a PDF (a browser does not show a PDF in a sandbox; its viewer runs no
 * page script), and except sound and video (they run no script either). An SVG keeps its type, or no <img> would draw it: in an <img> a picture runs no script, and
 * opened by itself it is in the sandbox.
 */
export const blobHeaders = (mime: unknown, name: unknown, bytes?: Uint8Array): Record<string, string> => {
  // One plain type: a browser takes the last of several ("application/pdf;,text/html" is shown as a page).
  const one = /^[\w.+-]+\/[\w.+-]+(\s*;\s*charset=[\w-]+)?$/i.test(String(mime || "").trim());
  const type = one ? blobType(mime, bytes) : "application/octet-stream";
  const bare = type.split(";")[0].trim().toLowerCase();
  const active =
    bare !== "image/svg+xml" &&
    (/^(text\/html|text\/xml|application\/xml|text\/javascript|application\/javascript)$/.test(bare) || /\+xml$/.test(bare));
  const h: Record<string, string> = {
    "content-type": active ? "application/octet-stream" : type,
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  };
  if (active) h["content-disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(String(name || "file").slice(0, 200))}`;
  // Not on sound and video either: a player in a sandbox asks for the file without the owner's cookie and gets none.
  if (bare !== "application/pdf" && !/^(audio|video)\//.test(bare))
    h["content-security-policy"] =
      "sandbox; default-src 'none'; img-src data: blob:; media-src 'self' data: blob:; style-src 'unsafe-inline'";
  return h;
};

/** An error that is the caller's: it carries the HTTP status to answer with. */
const httpError = (status: number, message: string): Error & { status: number } => Object.assign(new Error(message), { status });

/** Crash reports sent by devices, one JSON line each. */
const REPORTS = paths.registry("reports.log");

/** The paired device's public key: owner-only routes are signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

export const createHttpServer = ({
  db,
  entities,
  ctx,
  contextStore,
  builder,
  sseClients,
  broadcast,
  push,
  setPresence,
  notifyTiming,
  setNotifyTiming,
  notifySources,
  setNotifySource,
  notifState,
  markNotifsRead,
  notifyOwner,
  handleAppNotify,
  activityRing,
  logActivity,
  handleGetModels,
  handleSetModels,
  handlePictureUrl,
  handlePicture,
  handleIconUrls,
  handleGetProvider,
  handleSetProvider,
  handleCheckProvider,
  handleTryProvider,
  handleGetPictures,
  handleSetPictures,
  handleGetPictureModels,
  handleSpeechState,
  handleTranscribe,
  runBackup,
  builds,
  runNightly,
  runDistill,
  shellState,
  handleShellCommit,
  patchShell,
  workspaceOp,
  buildingList,
  skinJobs,
  trackedRequest,
  importApp,
  healApp,
  cancelBuild,
  amendBuild,
  pendingSkins,
  readActiveSkin,
  appliedSkin,
  storedSkins,
  skinPreviews,
  bundledSkins,
  applySkin,
  handleSkinDelete,
  startRedesign,
  startRepair,
  handleExportEntity,
  handleDataDelete,
  handleDataCatalog,
  handleDataList,
  handleDataRestore,
  handleDataItem,
  handleAppKvGet,
  handleAppKvSet,
  handleOrganizeFiles,
  handleData,
  handleDesignSave,
  handleDesignGet,
  handleDesignList,
  handleDesignDelete,
  handleDesignGenerate,
  handleDesignPromote,
  handleAiAsk,
  handleNetGet,
  handleNetPost,
  handleNetRequest,
  handleFileOp,
  TASK_RUN_USD,
  tasks,
  decideTask,
  setTask,
  handleUpload,
  handleUploadToApp,
  handleUploadInit,
  handleUploadPart,
  handleUploadComplete,
  handleUploadAbort,
  handleAppMediaUrl,
  handleAppMedia,
  handleBucketOp,
  listConnectors,
  handleConnectorRegister,
  handleConnectorTools,
  handleConnectorRemove,
  handleConnectorOp,
  handleConnectorTry,
  runner,
  handleBucketMediaUrl,
  handleBucketMedia,
  handleBucketRegister,
  startExport,
  serviceState,
  vaultItems,
  handleSecretSet,
  handleSecretDelete,
  restartService,
  handleDelete,
  handlePurge,
  handleTrashList,
  handleRestore,
  handlePurgeApp,
  handleSay,
  handleApproval,
  browser,
  masterBrowser,
  browserAgent,
  tx,
}: Deps) => {
  issueLocalToken(); // a new one at every start: what a script on this machine shows to POST /import
  const sayResults = createSayResults(); // the answers of the last chat turns, for a shell whose request was cut
  const sayTurn = keepingAnswer(sayResults, handleSay);
  // Reverse-proxy /svc/<id>/* to the service's rootless container (127.0.0.1:hostPort only).
  // The container is NOT publicly bound, so the orchestrator is the single door — and it is behind the same
  // origin check and session as every other route (it used to be reached before both). What proves the owner
  // to the orchestrator is not passed on: the service never sees the session token or cookie.
  const proxyToService = (req: any, res: any, url: any) => {
    const m = url.pathname.match(/^\/svc\/([a-z0-9._-]+)(\/.*)?$/i);
    const svc = m && getService(m[1]);
    if (!svc || !svc.hostPort) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("service not found");
      return;
    }
    const path = (m[2] || "/") + (url.search || "");
    const up = httpRequest(
      { host: "127.0.0.1", port: svc.hostPort, method: req.method, path, headers: forwardedHeaders(req.headers, svc.hostPort) },
      (r) => {
        res.writeHead(r.statusCode || 502, serviceResponseHeaders(r.headers));
        r.pipe(res);
      },
    );
    up.on("error", (e) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("service unreachable: " + String(e.message || e));
    });
    req.pipe(up);
  };

  // Every route with a fixed path, by "METHOD /path". The handler gets what belongs to this request (the
  // request and response, the parsed URL, the body readers, `need` and `send`) and takes what it uses. The
  // routes matched by a prefix or a pattern follow the lookup, in the request handler below.
  type RouteCtx = {
    req: any;
    res: any;
    url: URL;
    body: () => Promise<any>;
    rawBody: (max: number) => Promise<Buffer>;
    need: (b: any, field: string) => any;
    send: (code: any, obj: any) => void;
  };
  // The event streams that are open, with the session each was opened with: a removed device's end with its
  // sessions, or it would go on seeing the owner's browser and chat.
  const streams = new Map<any, string | null>();
  const watch = (req: any, res: any) => {
    streams.set(res, tokenOf(req.headers));
    req.on("close", () => streams.delete(res));
  };
  const endStreams = () => {
    if (authRequired()) for (const [res, token] of streams) if (!sessionValid(token)) res.destroy();
  };
  const ROUTES: Record<string, (c: RouteCtx) => any> = {
    "POST /upload": async ({ url, rawBody, send }) => {
      return send(200, await handleUpload(await rawBody(26 * MB), url.searchParams)); // the handler applies the exact limit
    },
    "POST /file/upload-to-app": async ({ url, rawBody, send }) => {
      return send(200, await handleUploadToApp(await rawBody(9 * MB), url.searchParams)); // the handler applies the exact limit
    },
    "POST /file/upload-init": async ({ body, send }) => send(200, await handleUploadInit(await body())),
    "POST /file/upload-part": async ({ url, rawBody, send }) => {
      return send(200, await handleUploadPart(await rawBody(13 * MB), url.searchParams)); // the handler applies the exact limit
    },
    "POST /file/upload-complete": async ({ body, send }) => send(200, await handleUploadComplete(await body())),
    "POST /file/upload-abort": async ({ body, send }) => send(200, await handleUploadAbort(await body())),
    // The preview a device made of one of the owner's images (files/thumbs.ts). Device-signed, like an upload.
    "POST /file/thumb": async ({ url, rawBody, send }) =>
      send(200, await handleThumbPut(entities, await rawBody(THUMB_MAX + 1024), url.searchParams)),
    "POST /app-media-url": async ({ body, send }) => send(200, handleAppMediaUrl(await body())),
    // The address of one of an app's own pictures (files/app-pictures.ts).
    "POST /app-picture-url": async ({ body, send }) => send(200, handlePictureUrl(await body())),
    // The picture icons of the installed apps, for the shell's app list (files/app-pictures.ts).
    "POST /app-icon-urls": async ({ send }) => send(200, handleIconUrls()),
    // Delete an owner file: device-signed (destructive). Archives the `file` entity + removes the R2 blob.
    "POST /file/delete": async ({ body, send }) => {
      const b = await body();
      const id = String(b.id || "");
      const ent = entities.get({ id, grants: ALL_GRANTS }).entity;
      if (!ent || ent.type !== "file") return send(404, { ok: false, error: "not found" });
      if (!isPaired() || !verifyDevice(`delete:${id}`, b.sig || "")) return send(403, badSignature());
      try {
        const cfg = loadR2();
        if (cfg && ent.data.r2key) await r2del(cfg, ent.data.r2key);
        await dropThumbs(ent);
      } catch (e) {
        log.warn("http/routes", "could not delete the file's blob", e);
      }
      const r = entities.commit({ actor: "owner", grants: ALL_GRANTS, ops: [{ kind: "archive", id }] });
      if (!r.ok) return send(500, { ok: false, error: r.error });
      // A deleted image must not linger as the wallpaper — drop it from the background (single or random set).
      try {
        const bg = entities.shellSettings()?.data?.background || "";
        if (bg === `image:${id}`) patchShell({ background: "none" });
        else if (bg.startsWith("random:")) {
          // ONLY touch the wallpaper if the deleted file is actually IN the rotation. Without this guard,
          // deleting ANY file while the background is a random set re-commits the (unchanged) set and fires
          // shell-change → a full shell re-render on every delete, even for non-wallpaper files.
          const cur = bg
            .slice(7)
            .split(",")
            .map((x: any) => x.trim())
            .filter(Boolean);
          if (cur.includes(id)) {
            const ids = cur.filter((x: any) => x !== id);
            patchShell({ background: ids.length ? "random:" + ids.join(",") : "none" });
          }
        }
      } catch (e) {
        log.warn("http/routes", "could not reset the background after its image was deleted", e);
      }
      logActivity("file", tx("file.deleted", { name: ent.data.name || id }));
      broadcast({ type: "data-change", kinds: ["file"] });
      return send(200, { ok: true });
    },
    // Build a skin directly (bypasses the master) — used by tests + a dev trigger.
    "POST /redesign": async ({ body, send }) => send(200, startRedesign(await body())),
    // Repair a broken skin (safe-mode "nhờ sửa" → a fresh version to preview + apply).
    "POST /skin/repair": async ({ body, send }) => send(200, startRepair(await body())),
    // Recently-built skin offers — the client fetches this on boot so a built skin is never
    // lost to a missed SSE event (restart / connection drop during the minutes-long build).
    // `stored` is every skin whose source is still here: a device leaves the others out of its own list, so
    // a skin deleted while it was away is gone there too (null: the folder could not be read, hide nothing).
    // `latest` is the last skin built, deleted or not: only that one is ever offered as new.
    "GET /skins": async ({ send }) => {
      return send(200, {
        ok: true,
        pending: pendingSkins
          .filter((p: any) => p && !p.deleted)
          .slice(-10)
          .reverse(),
        latest: pendingSkins.at(-1)?.id ?? null,
        active: readActiveSkin(),
        applied: appliedSkin(),
        stored: storedSkins(),
        // The skins that have a small picture: the list the owner picks from shows it.
        previews: skinPreviews(),
        // The skins that come with the code, with their names: listed for the owner beside the ones built here.
        bundled: bundledSkins(),
      });
    },
    // Pending owner-approvals (apps/services built + awaiting the owner's device-signature). The approval
    // card was previously a one-shot live broadcast — if the owner reloaded or the build finished while
    // away, they had no way to sign. The client re-fetches this on boot and re-shows the cards.
    // Notifications on the owner's devices (push.mjs). The page gets the PUBLIC key and a list of devices
    // with no endpoint and no key in it; the private key never leaves the orchestrator.
    "GET /push/state": async ({ send }) => {
      return send(200, { ok: true, key: push.publicKey(), devices: push.devices(), sources: notifySources(), timing: notifyTiming() });
    },
    "POST /push/timing": async ({ body, send }) => send(200, setNotifyTiming(await body())),
    "GET /tasks": async ({ send }) => send(200, { ok: true, tasks: tasks.list(), runCost: TASK_RUN_USD }),
    "POST /tasks/decide": async ({ body, send }) => {
      const b = await body();
      return send(200, decideTask(String(b.id || ""), !!b.approve));
    },
    "POST /tasks/set": async ({ body, send }) => {
      const b = await body();
      return send(200, setTask(String(b.id || ""), String(b.action || "")));
    },
    "POST /presence": async ({ body, send }) => send(200, setPresence(await body())),
    "GET /notifications": async ({ send }) => send(200, notifState()),
    "POST /notifications/read": async ({ body, send }) => send(200, markNotifsRead((await body()).ids)),
    "POST /notify/app": async ({ body, send }) => send(200, await handleAppNotify(await body())),
    "POST /push/source": async ({ body, send }) => {
      const b = await body();
      return send(200, setNotifySource(String(b.source || ""), !!b.on));
    },
    "POST /push/subscribe": async ({ body, send }) => {
      const b = await body();
      return send(200, push.subscribe(b.subscription, b.label));
    },
    "POST /push/unsubscribe": async ({ body, send }) => {
      return send(200, push.unsubscribe(String((await body()).endpoint || "")));
    },
    // through the same path as a real one, so it lands in the inbox too
    "POST /push/test": async ({ body, send }) => {
      const r = await notifyOwner({
        source: "os:test",
        unbounded: true,
        title: tx("push.test.title"),
        body: tx("push.test.body"),
        tag: "test",
      });
      return send(200, { ok: !!r.ok, sent: r.sent || 0, failed: r.failed || 0, devices: r.devices || 0 });
    },
    "GET /pending": async ({ send }) => send(200, { ok: true, pending: pendingList(ctx.pending) }),
    // The owner applied a skin (or went back to the built-in one): device-signed, and from then on the skin
    // of every device (skins.ts applySkin).
    "POST /skin/apply": async ({ body, send }) => send(200, applySkin(await body())),
    // The owner deleted a skin: device-signed, and never the skin in use (skins.ts handleSkinDelete).
    "POST /skin/delete": async ({ body, send }) => send(200, handleSkinDelete(await body())),
    // Only a service the owner already approved can be started here, by id, with the envelope stored at
    // approval. (This route used to hand the request body — image, environment, mounts — straight to the
    // container launcher: AUDIT.md S3.)
    "POST /service/start": async ({ body, send }) => {
      return send(200, await restartService(String((await body()).id || "")));
    },
    "POST /service/stop": async ({ body, send }) => send(200, await stopService((await body()).id)),
    "GET /service/status": async ({ url, send }) => send(200, await statusService(url.searchParams.get("id"))),
    "GET /service/list": async ({ send }) => send(200, { ok: true, services: listServices() }),
    "GET /service/state": async ({ url, send }) => {
      return send(200, { ok: true, state: await serviceState(url.searchParams.get("id")) });
    },
    "GET /vault": async ({ send }) => send(200, { ok: true, items: vaultItems() }),
    "POST /secret/delete": async ({ body, send }) => send(200, await handleSecretDelete(await body())),
    "POST /secret/set": async ({ body, send }) => {
      const r = await handleSecretSet(await body());
      if (r.ok) for (const sid of r.services || []) restartService(sid).catch(() => {}); // pick the new value up + report
      return send(200, r);
    },
    // A turn is held open until the assistant has answered. Its answer is also kept for a few minutes under
    // the id the shell gave it (`rid`), so a shell whose request was cut while it waited (a phone that left
    // the browser) can ask for it at /say/result instead of sending the message again (say-results.ts).
    "POST /say": async ({ body, send }) => send(200, await sayTurn(await body())),
    "POST /say/result": async ({ body, send }) => send(200, { ok: true, ...sayResults.get((await body())?.rid) }),
    "POST /requests": async ({ body, send }) => send(200, await trackedRequest(await body())),
    // Import an app from a folder on this machine (build/import.ts). Not for a paired device: the folder is a
    // path on the orchestrator's disk, so the caller must be a script here, which shows the local token
    // (security/local-token.ts). No session opens this route, and it is reachable without one.
    "POST /import": async ({ req, body, send }) => {
      if (!localTokenValid(tokenOf(req.headers))) return send(403, { ok: false, error: "the local token is required" });
      return send(200, importApp(await body()));
    },
    "POST /approvals": async ({ body, send }) => send(200, await handleApproval(await body())),
    "POST /distill/run": async ({ send }) => {
      await runDistill();
      return send(200, { ok: true });
    },
    "POST /export": async ({ body, send }) => send(200, await startExport(await body())),
    "POST /export/entity": async ({ body, send }) => send(200, await handleExportEntity(await body())),
    "POST /delete": async ({ body, send }) => send(200, await handleDelete(await body())),
    "POST /purge": async ({ body, send }) => send(200, await handlePurge(await body())),
    "POST /trash": async ({ send }) => send(200, handleTrashList()),
    "POST /trash/restore": async ({ body, send }) => send(200, handleRestore(await body())),
    "POST /trash/purge": async ({ body, send }) => send(200, await handlePurgeApp(await body())),
    "POST /data/query": async ({ body, send }) => send(200, handleData("query", await body())),
    "POST /data/get": async ({ body, need, send }) => {
      const b = await body();
      need(b, "id");
      return send(200, handleData("get", b));
    },
    "POST /data/commit": async ({ body, send }) => send(200, handleData("commit", await body())),
    "POST /app/kv/get": async ({ body, send }) => send(200, handleAppKvGet(await body())),
    "POST /app/kv/set": async ({ body, send }) => send(200, handleAppKvSet(await body())),
    // Owner data browser (M3): cross-type overview + per-type items + reversible archive/restore.
    "GET /data/catalog": async ({ send }) => send(200, handleDataCatalog()),
    "POST /data/list": async ({ body, send }) => send(200, handleDataList(await body())),
    "POST /files/organize": async ({ body, send }) => {
      return send(200, await handleOrganizeFiles(await body().catch(() => ({}))));
    },
    "POST /data/manage": async ({ body, send }) => {
      const b = await body();
      if (b.action === "archive-type") return send(200, handleDataDelete({ type: b.type }));
      if (b.action === "restore-type") return send(200, handleDataRestore({ type: b.type }));
      if (b.action === "archive-item") return send(200, handleDataItem({ action: "archive", id: b.id }));
      if (b.action === "restore-item") return send(200, handleDataItem({ action: "restore", id: b.id }));
      return send(400, { ok: false, error: "unknown action" });
    },
    "POST /design/save": async ({ body, send }) => send(200, handleDesignSave(await body())),
    "POST /design/get": async ({ body, send }) => send(200, handleDesignGet(await body())),
    "GET /designs": async ({ send }) => send(200, handleDesignList()),
    "POST /design/delete": async ({ body, send }) => send(200, handleDesignDelete(await body())),
    "POST /design/generate": async ({ body, send }) => send(200, await handleDesignGenerate(await body())),
    "POST /design/promote": async ({ body, send }) => send(200, handleDesignPromote(await body())),
    "GET /shell/state": async ({ send }) => send(200, shellState()),
    // The chat thread: the NEWEST utterances in chronological order. (Do NOT use /shell/query
    // for this — it is ORDER BY id ASC, i.e. the OLDEST 30, so the thread would freeze on the
    // first turns and never show recent ones.)
    "GET /shell/history": async ({ send }) => send(200, { ok: true, items: entities.recentUtterances(40) }),
    "POST /shell/query": async ({ body, send }) => {
      return send(200, entities.query({ filter: (await body()).filter, grants: ALL_GRANTS }));
    },
    "POST /workspace": async ({ body, send }) => send(200, workspaceOp(await body())),
    "POST /shell/commit": async ({ body, send }) => send(200, handleShellCommit(await body())),
    "POST /ai/ask": async ({ body, send }) => send(200, await handleAiAsk(await body())),
    "POST /net/get": async ({ body, send }) => send(200, await handleNetGet(await body())),
    "POST /net/post": async ({ body, send }) => send(200, await handleNetPost(await body())),
    "POST /net/request": async ({ body, send }) => send(200, await handleNetRequest(await body())),
    "POST /schedule/run": async ({ body, need, send }) => {
      const b = await body();
      return send(200, await runner.runScheduled(need(b, "app_id")));
    },
    // Is a model set up for the assistant (llm/model-status.ts)? No model is called.
    "GET /model/status": async ({ send }) => send(200, { ok: true, model: await modelStatus() }),
    "GET /settings/models": async ({ send }) => send(200, handleGetModels()),
    "POST /settings/models": async ({ body, send }) => send(200, handleSetModels(await body())),
    // The owner's choice of image model, and which providers have a key (docs/graphics.md). Never the key.
    // Which provider does the work (llm/provider-setting.ts). A change of place is signed by the device.
    "GET /settings/provider": async ({ send }) => send(200, handleGetProvider()),
    "POST /settings/provider/set": async ({ body, send }) => send(200, handleSetProvider(await body())),
    "POST /settings/provider/check": async ({ body, send }) => send(200, handleCheckProvider(await body())),
    "POST /settings/provider/try": async ({ body, send }) => send(200, await handleTryProvider(await body())),
    "GET /settings/pictures": async ({ send }) => send(200, handleGetPictures()),
    "POST /settings/pictures": async ({ body, send }) => send(200, handleSetPictures(await body())),
    // The image models the chosen provider's account offers (asked from the provider with the vault's key).
    "GET /settings/picture-models": async ({ send }) => send(200, await handleGetPictureModels()),
    // Dictation (integrations/speech.ts): is there a key for the speech model, and one recording turned into
    // words. The body is the recording itself; nothing of it is kept.
    "GET /speech": async ({ send }) => send(200, handleSpeechState()),
    "POST /speech/transcribe": async ({ req, rawBody, send }) => {
      return send(200, await handleTranscribe(await rawBody(SPEECH_MAX_BYTES), String(req.headers["content-type"] || "")));
    },
    // Memory is USER DATA (facts the distiller learned about the owner). The owner can SEE + edit +
    // delete it from Settings. Ops reuse applyMemoryOps (add/update/remove), which only touches
    // distill-owned notes. Returns the fresh list so the UI re-renders from truth.
    "GET /memory": async ({ send }) => send(200, { ok: true, facts: currentMemory(entities, ALL_GRANTS) }),
    "POST /memory": async ({ body, send }) => {
      const b = await body();
      const sum = applyMemoryOps(entities, ALL_GRANTS, b.ops || [], { by: "owner" });
      broadcast({ type: "data-change", ops: [{ type: "note" }] });
      return send(200, { ok: true, sum, facts: currentMemory(entities, ALL_GRANTS) });
    },
    "POST /file/put": async ({ body, send }) => send(200, await handleFileOp("put", await body())),
    "POST /file/get": async ({ body, send }) => send(200, await handleFileOp("get", await body())),
    "POST /file/del": async ({ body, send }) => send(200, await handleFileOp("delete", await body())),
    "POST /file/list": async ({ body, send }) => send(200, await handleFileOp("list", await body())),
    // external-bucket: get/put/list on the owner-registered bucket; media-url mints a streaming URL.
    "POST /bucket/get": async ({ body, send }) => send(200, await handleBucketOp("get", await body())),
    "POST /bucket/put": async ({ body, send }) => send(200, await handleBucketOp("put", await body())),
    "POST /bucket/list": async ({ body, send }) => send(200, await handleBucketOp("list", await body())),
    "POST /bucket-media-url": async ({ body, send }) => send(200, handleBucketMediaUrl(await body())),
    "POST /connector/register": async ({ body, send }) => send(200, await handleConnectorRegister(await body())),
    "POST /connector/tools": async ({ body, send }) => send(200, await handleConnectorTools(await body())),
    "POST /connector/remove": async ({ body, send }) => send(200, await handleConnectorRemove(await body())),
    "GET /connector/list": async ({ send }) => send(200, { ok: true, connectors: listConnectors() }),
    "POST /bucket/register": async ({ body, send }) => send(200, await handleBucketRegister(await body())),
    "POST /connector/try": async ({ body, send }) => send(200, await handleConnectorTry(await body())),
    "POST /connector/op": async ({ body, send }) => send(200, await handleConnectorOp(await body())),
    // Context pack: serve the owner-approved pack at app launch; store an owner-approved (possibly edited)
    // pack. Both owner-trust (same shell/network boundary as every other config op). An app only ever gets
    // the pack the owner explicitly approved for THAT app — the master's draft never reaches the app unseen.
    "POST /context/get": async ({ body, send }) => {
      const b = await body();
      const name = storageFor(db, b);
      return send(200, { ok: true, pack: name ? contextStore.get(name) : "" });
    },
    "POST /context/approve": async ({ body, send }) => {
      const b = await body();
      const appId = String(b.app_id || "");
      if (!appId) return send(200, { ok: false, error: tx("err.appId.missing") });
      const name = storageFor(db, b);
      if (!name) return send(200, { ok: false, error: tx("err.app.unknown") });
      const pack = String(b.pack || "").slice(0, 8000);
      contextStore.set(name, pack);
      logActivity(
        "context",
        pack
          ? tx("context.approved", { name: db.appName(appId) || appId, n: pack.length })
          : tx("context.removed", { name: db.appName(appId) || appId }),
      );
      return send(200, { ok: true, pack });
    },
    "GET /activity": async ({ send }) => send(200, { ok: true, items: activityRing.slice(-100).reverse() }),
    // Apps currently building (in-flight). Lets a reconnecting client reconcile a stale build card: if its
    // app isn't in this list, the build finished (or died) during the SSE gap → the client clears the card.
    "GET /building": async ({ send }) => send(200, { ok: true, building: buildingList() }),
    // Build control (docs/build-control.md): the ledger, plus cancel / amend for the build card + tests.
    "GET /builds": async ({ send }) => send(200, { ok: true, builds: builds.list() }),
    "POST /build/cancel": async ({ body, send }) => send(200, cancelBuild(String((await body()).id || ""))),
    "POST /build/amend": async ({ body, send }) => {
      const b = await body();
      return send(200, amendBuild(String(b.id || ""), String(b.text || "")));
    },
    "POST /backup/run": async ({ send }) => send(200, { ok: true, ...(await runBackup()) }),
    "GET /improve/candidates": async ({ send }) => send(200, { ok: true, candidates: scanCandidates(db) }),
    "POST /improve/fuzz": async ({ body, send }) => {
      const b = await body().catch(() => ({}));
      const results = runFuzzScan(db, { force: b.force === true });
      // `unchecked`: how many apps could not be run at all (each such result says why).
      return send(200, { ok: true, results, unchecked: results.filter((r: any) => r.unchecked).length });
    },
    "GET /improve/declutter": async ({ send }) => send(200, { ok: true, stale: staleApps(db) }),
    // Run the nightly self-improvement pass now (fire-and-forget; progress → activity).
    "POST /improve/run": async ({ send }) => {
      runNightly().catch(() => {});
      return send(200, { ok: true, started: true });
    },
    "POST /usage/open": async ({ body, send }) => {
      const b = await body().catch(() => ({}));
      if (b.app_id) db.bumpAppUsage(b.app_id, new Date().toISOString());
      return send(200, { ok: true });
    },
    // Open, and says nothing private: is it up, is a device paired, how many builds are running (what a
    // script needs to know before it restarts the orchestrator). `session` tells the caller whether the token
    // IT sent is good — the shell asks before it draws, so a probe browser the orchestrator started (which
    // carries the probe token and has no paired key to sign with) is let in instead of shown the pairing screen.
    "GET /health": async ({ req, send }) => {
      return send(200, {
        ok: true,
        paired: isPaired(),
        auth: authRequired(),
        session: sessionValid(tokenOf(req.headers)),
        builds: builds.list().length + skinJobs().length,
      });
    },
    "POST /session/challenge": async ({ send }) => send(200, { ok: true, ...newChallenge() }),
    "POST /session/open": async ({ req, res, body, send }) => {
      const r = openSession(await body(), Date.now(), req.headers.origin);
      // Also as a cookie, so that images, the event stream and beacons — which cannot set a header — carry it.
      if (r.ok) res.setHeader("Set-Cookie", `pai_session=${r.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${r.expires_in}`);
      return send(200, r);
    },
    "POST /pair": async ({ body, send }) => {
      // The first device is accepted; every later one needs the one-time code from the orchestrator's
      // terminal (security/devices.ts). A device that is already paired gets ok without a code.
      const b = await body();
      const label = String(b.label || "").slice(0, 40) || "?";
      const r = pairDevice({ pub: b.device_pub, code: b.code, label: b.label });
      if (r.ok && !r.already) {
        logActivity("device", r.first ? tx("pair.first") : tx("pair.added", { label }));
        broadcast({ type: "devices" });
      }
      // A new device asked and has no code yet: tell the owner where they already are — on the paired
      // devices — as well as in the terminal. Once a minute at most. The notice does NOT carry the code: the
      // event stream and the inbox are read with a session, and a session must not be enough to add a device
      // (see POST /devices/code).
      if (r.needs_code && !b.code && !r.locked && announceOnRequest()) {
        broadcast({ type: "pair-request", label });
        notifyOwner({
          source: "os:pairing",
          os: true,
          unbounded: true,
          tag: "pairing",
          title: tx("pair.ask.title", { label }),
          body: tx("pair.ask.body"),
        });
      }
      return send(200, r);
    },
    // The owner's devices (Settings → Devices). Session required, like all else.
    "GET /devices": async ({ req, send }) => {
      const mine = sessionDevice(tokenOf(req.headers));
      return send(200, {
        ok: true,
        devices: pairedDevices().map((d) => ({ id: deviceId(d.pub), label: d.label, added: d.added, current: d.pub === mine })),
      });
    },
    // The code a new device needs. Whoever holds it can add a device whose key then signs anything, so it is
    // shown only against a signature of a device that is ALREADY paired (the owner's click, in the kernel's
    // dialog). Until 2026-12-18 `GET /devices` gave it to any session, and the pair-request event carried it:
    // a session was enough to become a signing device (AUDIT.md S29).
    "POST /devices/code": async ({ body, send }) => {
      const b = await body();
      // On this route `code` is the pairing code: its refusal says so in words only (an answer with no code is read
      // by its words: isBadSignature in host-web/js/api.js), so a refusal can never be taken for a code to show.
      if (!verifyDevice("pair-code", b.signature)) return send(200, { ok: false, error: BAD_SIGNATURE_TEXT });
      return send(200, { ok: true, code: pairingCode() });
    },
    // Removing a device is signed by a paired device (it may be the one being removed); its sessions end at once.
    "POST /devices/remove": async ({ body, send }) => {
      const b = await body();
      const id = String(b.id || "");
      if (!verifyDevice(`device-remove:${id}`, b.signature)) return send(200, badSignature());
      const r = removeDevice(id);
      if (r.ok && r.pub) {
        dropSessionsOf(r.pub);
        endStreams();
        logActivity("device", tx("pair.removed"));
        broadcast({ type: "devices" });
      }
      return send(200, { ok: r.ok, error: r.error });
    },
    "GET /registry": async ({ send }) => {
      return send(
        200,
        db.allApps().map((a: any) => ({ ...a, caps: JSON.parse(a.caps) })),
      );
    },
    // App sheet: version history + revert (owner-trust). Current = the newest created_at (latestVersion).
    "GET /app/versions": async ({ url, send }) => {
      const id = url.searchParams.get("id") || "";
      const cur = db.latestVersion(id);
      return send(200, { ok: true, current: cur?.version || null, versions: db.versionsOf(id) });
    },
    "POST /app/revert": async ({ body, send }) => {
      const b = await body();
      const r = revertApp({ db, appId: String(b.app_id || ""), toVersion: String(b.to_version || "") });
      if (r.ok) {
        logActivity("revert", tx("app.reverted", { name: db.appName(b.app_id) || b.app_id, version: r.version }));
        broadcast({ type: "version", app: b.app_id, version: r.version });
      }
      return send(200, r);
    },
    "POST /reports": async ({ body, need, send }) => {
      const report = await body();
      need(report, "app_id");
      appendFileSync(REPORTS, JSON.stringify({ at: new Date().toISOString(), ...report }) + "\n");
      logActivity("heal", tx("heal.start", { app: report.app_id }));
      broadcast({ type: "healing", app: report.app_id });
      const r: any = await healApp(report);
      if (r.status === "healed") {
        logActivity("heal", tx("heal.done", { app: report.app_id }));
        broadcast({ type: "version", app: r.spec.id, version: r.version });
      } else if (r.status === "escalated") {
        logActivity("heal", tx("heal.escalated", { app: report.app_id }));
        broadcast({ type: "escalated", app: report.app_id });
      }
      return send(200, r);
    },
    // The built-in browser window (browser/browser.ts, docs/browser.md): its frames as server-sent events, the
    // owner's input, and its buttons. Behind the session like every route; nothing else reaches the browser.
    // ?profile=master (or "profile":"master" in the body) is the assistant's browser, the owner's otherwise.
    "GET /browser/stream": async ({ req, res, url }) => {
      watch(req, res);
      (url.searchParams.get("profile") === "master" ? masterBrowser : browser).handleStream(req, res);
    },
    "POST /browser/input": async ({ body, send }) => {
      const b = await body();
      return send(200, (b.profile === "master" ? masterBrowser : browser).handleInput(b));
    },
    // A browser window reports the frame it has shown, so that it is not sent more than it can show.
    "POST /browser/seen": async ({ body, send }) => {
      const b = await body();
      return send(200, (b.profile === "master" ? masterBrowser : browser).handleSeen(b));
    },
    "POST /browser/do": async ({ body, send }) => {
      const b = await body();
      return send(200, await (b.profile === "master" ? masterBrowser : browser).handleDo(b));
    },
    // The browser agent's card: start (device-signed), stop, give the browser back, and the runs (browser/agent.ts).
    "POST /browser/agent": async ({ body, send }) => send(200, browserAgent.handle(await body())),
    "GET /events": async ({ req, res }) => {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      watch(req, res);
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    },
  };

  const server = createServer(async (req, res) => {
    // A request line that is not a path ("//", "http://[") makes URL throw. Outside a try that left the socket
    // open with no answer (AUDIT.md B31).
    let url: URL;
    try {
      url = new URL(req.url as string, "http://localhost");
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "the request path is not valid" }));
      return;
    }
    // Only the shell may call this API from a browser (http/origin.ts). The two media routes are exempt: they
    // are fetched by sandboxed app frames (origin "null") and carry their own signed, short-lived token.
    const origin = req.headers.origin,
      allowedOrigins = parseAllowed(settings.raw("PAI_ALLOWED_ORIGINS"));
    const tokenRoute =
      req.method === "GET" &&
      (url.pathname.startsWith("/app-media/") ||
        url.pathname.startsWith("/app-picture/") ||
        /^\/bucket\/[^/]+\/[^/]+\/media$/.test(url.pathname));
    if (!tokenRoute && (!hostAllowed(req.headers.host, allowedOrigins) || !originAllowed(origin, req.headers.host, allowedOrigins))) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: "this origin may not call the orchestrator (see PAI_ALLOWED_ORIGINS in docs/configuration.md)",
        }),
      );
      return;
    }
    // The shell is served from a different origin than this API: echo it back (never "*").
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Credentials", "true"); // the session cookie, for what a page loads without script
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    // A session is required for everything except: opening one, pairing a device, and the two media routes
    // that carry their own token (security/sessions.ts). Preflight was answered above.
    // A skin's source is loaded as a module, which sends no cookie across origins; it holds no secret.
    const openRoute =
      tokenRoute ||
      (url.pathname.startsWith("/presentations/") && req.method === "GET") ||
      url.pathname === "/health" ||
      url.pathname === "/pair" ||
      url.pathname === "/import" || // checks the local token itself
      url.pathname === "/session/challenge" ||
      url.pathname === "/session/open";
    if (req.method !== "OPTIONS" && !openRoute && authRequired() && !sessionValid(tokenOf(req.headers))) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "a session is required", code: "no_session" }));
      return;
    }
    // …and it is good only for the page that opened it (security/sessions.ts): the cookie reaches the
    // orchestrator from every page of this host, whatever its port.
    if (req.method !== "OPTIONS" && !openRoute && authRequired() && !sessionFromOrigin(tokenOf(req.headers), origin)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "this session was opened by another page", code: "other_origin" }));
      return;
    }
    // A service's own page (served by this orchestrator, under /svc/) may talk to services, not to the API.
    if (!openRoute && authRequired() && !url.pathname.startsWith("/svc/") && fromOwnPage(req.headers)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "a service's page may not call the orchestrator", code: "service_page" }));
      return;
    }
    if (url.pathname.startsWith("/svc/")) return proxyToService(req, res, url); // before the body is read — streams raw
    const send = (code: any, obj: any) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    // A JSON request body: at most 8 MB (it is buffered), and it must be a JSON object. What the caller got
    // wrong is answered with 400 / 413 and a reason — not a 500, which means "the orchestrator failed".
    const body = () =>
      new Promise<any>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0,
          over = false;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (over) {
            // Keep reading and throwing away, so the client can finish sending and read the 413; but a client
            // that never stops is cut off.
            if (size > 8 * JSON_BODY_MAX) req.destroy();
            return;
          }
          if (size > JSON_BODY_MAX) {
            over = true;
            chunks.length = 0;
            reject(httpError(413, "the request body is too large"));
            return;
          }
          chunks.push(c);
        });
        req.on("error", reject);
        req.on("end", () => {
          if (over) return;
          if (!chunks.length) return resolve({});
          let parsed;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString());
          } catch {
            return reject(httpError(400, "the request body is not valid JSON"));
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            return reject(httpError(400, "the request body must be a JSON object"));
          resolve(parsed);
        });
      });
    /** A binary request body, refused with 413 once it passes `max` bytes — before the rest is buffered. */
    const rawBody = (max: number) =>
      new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0,
          over = false;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (over) {
            if (size > 8 * max) req.destroy(); // a client that never stops is cut off
            return;
          }
          if (size > max) {
            over = true;
            chunks.length = 0;
            reject(httpError(413, "the upload is too large"));
            return;
          }
          chunks.push(c);
        });
        req.on("error", reject);
        req.on("end", () => !over && resolve(Buffer.concat(chunks)));
      });
    /** A field the route cannot work without. */
    const need = (b: any, field: string) => {
      if (b[field] === undefined || b[field] === null || b[field] === "") throw httpError(400, `"${field}" is required`);
      return b[field];
    };

    try {
      const route = ROUTES[`${req.method} ${url.pathname}`];
      if (route) return await route({ req, res, url, body, rawBody, need, send });
      // One of an app's own pictures, behind a signed address: /app-picture/<appId>/<name>.png
      if (req.method === "GET" && url.pathname.startsWith("/app-picture/")) {
        const [appId = "", fileName = ""] = url.pathname.slice("/app-picture/".length).split("/").map(decodeURIComponent);
        const r = handlePicture(appId, fileName, url.searchParams);
        res.writeHead(r.status, r.headers || { "content-type": "text/plain" });
        return res.end(r.bytes);
      }
      if (req.method === "GET" && url.pathname.startsWith("/app-media/")) {
        const rest = url.pathname.slice("/app-media/".length);
        const slash = rest.indexOf("/");
        if (slash < 0) return send(400, { error: "bad path" });
        const appId = decodeURIComponent(rest.slice(0, slash));
        const key = rest
          .slice(slash + 1)
          .split("/")
          .map(decodeURIComponent)
          .join("/");
        const r = await handleAppMedia(appId, key, url.searchParams, req.headers.range);
        res.writeHead(r.status, r.headers || { "content-type": "text/plain" });
        if (r.stream) {
          const nodeStream = Readable.fromWeb(r.stream as any); // a web stream, by the handler's contract
          req.on("close", () => nodeStream.destroy()); // client seeked/closed → stop pulling from R2
          nodeStream.on("error", () => {
            try {
              res.end();
            } catch {
              /* best effort: nothing to do if it is already gone */
            }
          });
          nodeStream.pipe(res);
        } else {
          res.end(r.bytes);
        }
        return;
      }
      // external-bucket Range-passthrough streaming: /bucket/<appId>/<bucketId>/media?key=...
      if (req.method === "GET" && /^\/bucket\/[^/]+\/[^/]+\/media$/.test(url.pathname)) {
        const parts = url.pathname.split("/"); // ["", "bucket", appId, bucketId, "media"]
        const appId = decodeURIComponent(parts[2]);
        const bid = decodeURIComponent(parts[3]);
        const key = String(url.searchParams.get("key") || "");
        const r = await handleBucketMedia(appId, bid, key, url.searchParams, req.headers.range);
        res.writeHead(r.status, r.headers || { "content-type": "text/plain" });
        if (r.stream) {
          // Pipe the upstream Web ReadableStream to the Node response — no full-track buffering.
          const reader = r.stream.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(Buffer.from(value));
            }
          } catch {
            /* client aborted / upstream error mid-stream */
          }
          res.end();
        } else {
          res.end(r.bytes);
        }
        return;
      }
      // Serve a stored file's bytes (images render inline; docs open/download). Same
      // owner-trust model as /shell/* and /data/* — a session is required, like every route.
      if (req.method === "GET" && url.pathname.startsWith("/file/blob/")) {
        const id = decodeURIComponent(url.pathname.slice("/file/blob/".length));
        const ent = entities.get({ id, grants: ALL_GRANTS }).entity;
        if (!ent || ent.type !== "file") return send(404, { error: "not found" });
        const cfg = loadR2();
        if (!cfg) return send(503, { error: tx("err.r2.short") });
        const r = await r2getBytes(cfg, ent.data.r2key);
        if (!r.ok) return send(502, { error: `r2 ${r.status}` });
        res.writeHead(200, blobHeaders(ent.data.mime, ent.data.name, r.bytes));
        res.end(r.bytes);
        return;
      }
      // The small preview of an image file, for the shared folder's grid. 204 when none was made yet: the shell
      // then loads the original, makes one and sends it back (files/thumbs.ts). The address carries the file's
      // version, so a preview may be kept for a day.
      if (req.method === "GET" && url.pathname.startsWith("/file/thumb/")) {
        const th = await getThumb(entities, decodeURIComponent(url.pathname.slice("/file/thumb/".length)));
        if (!th) {
          res.writeHead(204, { "cache-control": "no-store" });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": th.type, "cache-control": "private, max-age=86400" });
        res.end(th.bytes);
        return;
      }
      // Serve a stored skin version's files (host-web loads it by URL). Same owner-trust
      // model as the rest of the API (the route is open: a skin's source holds no secret); cross-origin module
      // load is allowed by the echoed origin above + the shell CSP (same host, any port).
      if (req.method === "GET" && url.pathname.startsWith("/presentations/")) {
        const rel = decodeURIComponent(url.pathname.slice("/presentations/".length));
        if (!/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(rel) || rel.includes("..")) return send(404, { error: "bad path" });
        // A skin that comes with the code is served from the repository (skins/bundled.ts).
        const PRES = isBundledSkin(rel.split("/")[0]) ? paths.bundledSkins() : paths.registry("presentations");
        const full = join(PRES, rel);
        if (!full.startsWith(PRES)) return send(404, { error: "bad path" });
        try {
          const buf = readFileSync(full);
          res.writeHead(200, {
            "content-type": rel.endsWith(".css")
              ? "text/css; charset=utf-8"
              : rel.endsWith(".jpg")
                ? "image/jpeg" // a skin's small picture (build/skin-builder.mjs SKIN_PREVIEW)
                : "text/javascript; charset=utf-8",
            "x-content-type-options": "nosniff",
            "cache-control": "no-cache",
          });
          res.end(buf);
        } catch {
          send(404, { error: "not found" });
        }
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/requests/")) {
        const r = db.getRequest(Number(url.pathname.split("/")[2]));
        return r ? send(200, { ...r, result: r.result ? JSON.parse(r.result) : null }) : send(404, { error: "not found" });
      }
      send(404, { error: "not found" });
    } catch (e: any) {
      // A request the caller got wrong (httpError) keeps its status; anything else is ours: 500, and logged.
      if (e && typeof e.status === "number") return send(e.status, { ok: false, error: e.message });
      log.error("http", `${req.method} ${url.pathname} failed`, e);
      send(500, { error: String(e) });
    }
  });
  return { server };
};
