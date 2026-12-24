// Shell side of a graphics app: an app that draws with WebGL from its own JavaScript (three.js).
//
// It is launched in the same kind of frame as every app (sandbox="allow-scripts", default-src 'none',
// connect-src 'none'), with the same boot script. What differs is what the boot script is given to import:
// not the SDK that runs a WebAssembly component, but graphics/host.js, which runs the app's module in a worker
// (graphics/worker.js). The shell reads every module the app needs and sends the texts; it answers a short,
// fixed list of messages (bridge-guard.js graphicsRefusal) and none that reads the owner's data.
import { fetched, frameDoc, launchApp, newAppFrame, syncedStorage } from "../sandbox.js";
import { writeKv } from "../store.js";
import { getLang } from "../lang.js";
import { graphicsRefusal } from "../bridge-guard.js";
import { GRAPHICS_ENTRY, LIB_PREFIX, OS_PREFIX, THREE_VERSION, collectModules, libraryOf } from "./modules.js";

const HERE = new URL(".", import.meta.url);
const VENDOR = new URL("../../vendor/three/", import.meta.url);
const LIBS = new URL("../../vendor/", import.meta.url);
const textOf = async (url) => (await fetched(url)).text();

/** @param {{tier?: string}} [manifest] */
export const isGraphicsApp = (manifest) => manifest?.tier === "graphics";

/**
 * @param {Object} manifest app manifest { id, tier: "graphics", capabilities }
 * @param {string|URL} baseUrl directory URL of the app bundle (ends with /)
 * @param {Object} handlers { mount, onLaunched, onError, onLog, onPointerDown, onStats, loadStorage, writeStorage }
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
  const send = (m) => {
    const win = target();
    if (win) win.postMessage(m, "*");
  };
  const refusedKinds = new Set();
  // Whether the shell wants this app to wait. Kept here because the shell may say so before the frame can
  // hear it: the frame's boot script takes no message until it has loaded the page host, so a pause sent to a
  // window that was just opened behind another one was lost, and both drew. It travels with the load message.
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
        handlers.onLaunched && handlers.onLaunched();
        break;
      case "launch-error":
      case "app-error":
        handlers.onError && handlers.onError(m.message, m.type);
        break;
      case "log":
        handlers.onLog && handlers.onLog(m);
        break;
      case "storage-write":
        writeKv(manifest.id, m.key, m.value ?? null); // local offline cache
        if (handlers.writeStorage) handlers.writeStorage(manifest.id, m.key, m.value ?? null);
        break;
      case "pointer-down":
        handlers.onPointerDown && handlers.onPointerDown();
        break;
      case "gfx-stats":
        handlers.onStats && handlers.onStats({ fps: m.fps });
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
