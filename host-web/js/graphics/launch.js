// Shell side of a graphics app: an app that draws with WebGL from its own JavaScript (three.js).
//
// It is launched in the same kind of frame as every app (sandbox="allow-scripts", default-src 'none',
// connect-src 'none'), with the same boot script. What differs is what the boot script is given to import:
// not the SDK that runs a WebAssembly component, but graphics/host.js, which runs the app's module in a worker
// (graphics/worker.js). The shell reads every module the app needs and sends the texts; it answers a short,
// fixed list of messages (bridge-guard.js graphicsRefusal) and none that reads the owner's data. What it gives
// the app on request is a picture of the app's own, as a bitmap, and a model file of the app's own, as bytes.
import { fetched, frameDoc, launchApp, newAppFrame, syncedStorage } from "../sandbox.js";
import { storageName, writeKv } from "../store.js";
import { getLang } from "../lang.js";
import { graphicsRefusal } from "../bridge-guard.js";
import { GRAPHICS_ENTRY, LIB_PREFIX, OS_PREFIX, THREE_VERSION, collectModules, libraryOf } from "./modules.js";
import { PICTURE_ASKS_MAX, PICTURE_BYTES_BUDGET, PICTURE_DOWN_MS, PICTURE_READ_MS, pictureFit, pngSize } from "./pictures.js";
import {
  MODEL_ANSWER_MS,
  MODEL_ASKS_MAX,
  MODEL_BYTES_BUDGET,
  MODEL_DIR,
  MODEL_DOWN_MS,
  MODEL_EXT,
  MODEL_FILE_MAX,
  MODEL_READ_MS,
  modelProblem,
  readCapped,
} from "./models.js";

const HERE = new URL(".", import.meta.url);
const VENDOR = new URL("../../vendor/three/", import.meta.url);
const LIBS = new URL("../../vendor/", import.meta.url);
const textOf = async (url) => (await fetched(url)).text();

/** @param {{tier?: string}} [manifest] */
export const isGraphicsApp = (manifest) => manifest?.tier === "graphics";

/**
 * @param {Object} manifest app manifest { id, tier: "graphics", capabilities }
 * @param {string|URL} baseUrl directory URL of the app bundle (ends with /)
 * @param {Object} handlers { mount, onLaunched, onError, onLog, onPointerDown, onStats, loadStorage, writeStorage, onPictureUrl }
 * @param {string} [bust] cache-bust key (the app's version)
 * @returns {Promise<{sendEvent:Function, refreshData:Function, setTheme:Function, pause:Function, resume:Function, destroy:Function}>}
 * @throws {Error} when the app imports something a graphics app may not, or a file cannot be read
 */
export async function launchGraphicsApp(manifest, baseUrl, handlers, bust = "") {
  const q = bust ? `?b=${encodeURIComponent(bust)}` : "";
  const storageGranted = manifest.capabilities?.storage === "own";
  const [hostSource, workerSource, soundSource, appSource, storage] = await Promise.all([
    textOf(new URL("host.js", HERE)),
    textOf(new URL("worker.js", HERE)),
    textOf(new URL("sound.js", HERE)),
    textOf(new URL(GRAPHICS_ENTRY + q, baseUrl)),
    storageGranted ? syncedStorage(manifest, handlers) : {},
  ]);
  // The version in the address: the service worker keeps these files across shell releases (sw.js, VENDOR).
  const graph = await collectModules(appSource, (path) =>
    path.startsWith(OS_PREFIX)
      ? textOf(new URL(path.slice(OS_PREFIX.length), HERE))
      : path.startsWith(LIB_PREFIX)
        ? textOf(new URL(`${path.slice(LIB_PREFIX.length)}?v=${libraryOf(path).version}`, LIBS))
        : textOf(new URL(`${path}?v=${THREE_VERSION}`, VENDOR)),
  );

  const iframe = newAppFrame(frameDoc(), true);
  (handlers.mount || document.body).append(iframe);
  const target = () => iframe.contentWindow;
  const send = (m, transfer = []) => {
    const win = target();
    if (win) win.postMessage(m, "*", transfer);
  };
  // A picture the app asked for by name: one of its own, made by the OS (docs/graphics.md). The shell reads it
  // (the frame can load nothing) and hands the app a bitmap, scaled when the app said how wide it draws it.
  // No picture by that name, or no way to read it here: the app is told there is none.
  let pictureAsks = 0;
  let pictureBytes = 0;
  let pictureTurn = Promise.resolve(); // one picture is read and decoded at a time
  let picturesDownUntil = 0; // the orchestrator did not answer: until then, no picture is tried
  /** `work`, or a rejection when it has not settled in the time one picture may take. */
  const inTime = (work) =>
    Promise.race([work, new Promise((_res, rej) => setTimeout(() => rej(new Error("the picture was not read in time")), PICTURE_READ_MS))]);
  const readPicture = async (m) => {
    if (++pictureAsks > PICTURE_ASKS_MAX || !handlers.onPictureUrl) return null;
    if (Date.now() < picturesDownUntil) return null;
    let blob;
    try {
      // The address, then the file: together within the time one picture may take. The call for the address
      // has a limit of minutes of its own and the fetch had none, so a connection that was down held every
      // picture in the line for as long as it took to fail.
      blob = await inTime(
        (async () => {
          const r = await handlers.onPictureUrl(manifest, m.name);
          if (!r || !r.url) return null; // answered: there is no such picture
          const res = await fetch(r.url, { signal: AbortSignal.timeout(PICTURE_READ_MS) });
          if (!res.ok || !/^image\/png\b/.test(res.headers.get("content-type") || "")) return null;
          return res.blob();
        })(),
      );
    } catch {
      picturesDownUntil = Date.now() + PICTURE_DOWN_MS; // not answered: the next ones are not waited for
      return null;
    }
    if (!blob) return null;
    const fit = pictureFit(pngSize(await blob.slice(0, 24).arrayBuffer()), m.width || 0, PICTURE_BYTES_BUDGET - pictureBytes);
    if (!fit) {
      if (!refusedKinds.has("picture budget")) {
        refusedKinds.add("picture budget");
        console.warn(`[bridge] ${manifest.id}: a picture was not handed over — too large, or over what one run is given`);
      }
      return null;
    }
    pictureBytes += fit.bytes;
    // Made for a WebGL texture: turned over, because WebGL counts rows from the bottom and cannot turn a
    // bitmap itself (three.js's flipY does nothing for one), and with colour not multiplied by alpha, so a
    // transparent edge does not come out dark.
    return createImageBitmap(blob, {
      imageOrientation: "flipY",
      premultiplyAlpha: "none",
      resizeWidth: fit.width,
      resizeHeight: fit.height,
      resizeQuality: "high",
    });
  };
  const givePicture = (m) => {
    pictureTurn = pictureTurn.then(async () => {
      let bitmap = null;
      try {
        bitmap = await readPicture(m);
      } catch {
        bitmap = null; // unreadable: the same as not there
      }
      send({ type: "gfx-picture-result", id: m.id, bitmap }, bitmap ? [bitmap] : []);
    });
  };
  // A model the app asked for by name: a file of its own bundle, models/<name>.glb, installed and signed with
  // the app. The shell reads it (the frame can load nothing) and hands the app the bytes; the app's own code
  // reads them, in its worker. No such file, too large, or not a binary glTF file: the app is told there is none.
  let modelAsks = 0;
  let modelBytes = 0;
  let modelTurn = Promise.resolve(); // one model is read at a time
  let modelsDownUntil = 0; // a request had no answer: until then, no model is tried
  const readModel = async (m) => {
    const left = MODEL_BYTES_BUDGET - modelBytes;
    if (left <= 0 || Date.now() < modelsDownUntil || ++modelAsks > MODEL_ASKS_MAX) return null;
    // Two limits: one for an answer to come at all, one for the whole file. Only the first says the server is
    // not there; a large file on a slow line must not turn every model after it away.
    const stop = new AbortController();
    let answered = false;
    const noAnswer = setTimeout(() => stop.abort(), MODEL_ANSWER_MS);
    const tooLong = setTimeout(() => stop.abort(), MODEL_READ_MS);
    let got;
    try {
      const res = await fetch(new URL(MODEL_DIR + m.name + MODEL_EXT + q, baseUrl), { signal: stop.signal });
      answered = true;
      clearTimeout(noAnswer);
      const most = Math.min(MODEL_FILE_MAX, left);
      // None by that name; or the server says it is larger than may be handed over, and it is not read at all.
      if (!res.ok || !res.body || Number(res.headers.get("content-length") || 0) > most) {
        stop.abort();
        return null;
      }
      got = await readCapped(res.body.getReader(), most); // (a server need not say the length: serve.mjs does not)
    } catch {
      // No answer in time: the next ones are not waited for. Refused at once (offline, and the file was never
      // kept), or stopped half way: only this one is missing.
      if (!answered && stop.signal.aborted) modelsDownUntil = Date.now() + MODEL_DOWN_MS;
      return null;
    } finally {
      clearTimeout(noAnswer);
      clearTimeout(tooLong);
    }
    modelBytes += got.read; // what was read counts, handed over or not
    const why = got.bytes ? modelProblem(got.bytes, left) : "larger than one model may be, or over what one run is given";
    if (why) {
      if (!refusedKinds.has("model " + why)) {
        refusedKinds.add("model " + why);
        console.warn(`[bridge] ${manifest.id}: a model was not handed over — ${why}`);
      }
      return null;
    }
    return got.bytes;
  };
  const giveModel = (m) => {
    modelTurn = modelTurn.then(async () => {
      let bytes = null;
      try {
        bytes = await readModel(m);
      } catch {
        bytes = null; // unreadable: the same as not there
      }
      send({ type: "gfx-model-result", id: m.id, bytes }, bytes ? [bytes] : []);
    });
  };
  const refusedKinds = new Set();
  // Whether the shell wants this app to wait. Kept here because the shell may say so before the frame can
  // hear it: the frame's boot script takes no message until it has loaded the page host, so a pause sent to a
  // window that was just opened behind another one was lost, and both drew. It travels with the load message.
  // What changes after the load has gone out is said again when the app reports that it started (below).
  let held = false;

  const onMessage = (e) => {
    if (e.source !== target()) return;
    const m = e.data || {};
    const refused = graphicsRefusal(manifest, m);
    if (refused) {
      if (!refusedKinds.has(refused)) {
        refusedKinds.add(refused);
        console.warn(`[bridge] ${manifest.id}: dropped a message — ${refused}`);
      }
      return;
    }
    switch (m.type) {
      case "ready":
        // `sdkSource` is the name the boot script imports; for this tier it is the page host, not the SDK.
        send({ type: "load", sdkSource: hostSource, workerSource, soundSource, ...graph, storage, storageGranted, held, lang: getLang() });
        break;
      case "launched":
        // Say once more whether this app is to run or to wait. The frame takes no message between its load and
        // the start of its page (frame-boot.js passes messages on only once the page has started), so a pause
        // or a resume sent in that gap was lost: an app restored behind another one drew all the same, and two
        // graphics apps ran at once (issue #86). By now the page is there to hear it.
        send({ type: held ? "gfx-pause" : "gfx-resume" });
        handlers.onLaunched && handlers.onLaunched();
        break;
      case "launch-error":
      case "app-error":
        // `code`: why the frame's page stopped the app (app_hung), when it did.
        handlers.onError && handlers.onError(m.message, m.type, m.code);
        break;
      case "log":
        handlers.onLog && handlers.onLog(m);
        break;
      case "storage-write":
        writeKv(storageName(manifest), m.key, m.value ?? null); // local offline cache
        if (handlers.writeStorage) handlers.writeStorage(manifest, m.key, m.value ?? null);
        break;
      case "pointer-down":
        handlers.onPointerDown && handlers.onPointerDown();
        break;
      case "gfx-stats":
        handlers.onStats && handlers.onStats({ fps: m.fps });
        break;
      case "gfx-picture":
        givePicture(m);
        break;
      case "gfx-model":
        giveModel(m);
        break;
    }
  };
  window.addEventListener("message", onMessage);

  return {
    // A graphics app takes no OS events, holds no shared data and draws its own colours.
    sendEvent() {},
    async refreshData() {},
    setTheme() {},
    pause: () => {
      held = true;
      send({ type: "gfx-pause" });
    },
    resume: () => {
      held = false;
      send({ type: "gfx-resume" });
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      iframe.remove();
    },
  };
}

/**
 * Launch an app the way its tier asks: a graphics app in a worker, every other app as a WebAssembly component.
 * @param {Object} manifest
 * @param {string|URL} baseUrl
 * @param {Object} handlers
 * @param {string} [bust]
 */
export const launchByTier = (manifest, baseUrl, handlers, bust = "") =>
  (isGraphicsApp(manifest) ? launchGraphicsApp : launchApp)(manifest, baseUrl, handlers, bust);
