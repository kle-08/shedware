// The page of a graphics app's frame. The frame's boot script (frame-boot.js) imports this module in place of
// the SDK and calls start(). It is the OS's code, and the only code on the page: the app itself runs in a
// worker this module starts (graphics/worker.js) and never touches the page.
//
// What it does: makes the canvas and hands it to the worker, passes the owner's input and the window's size
// to it, relays to the shell the few messages a graphics app may send, and ends a worker that stops
// answering. The shell checks every relayed message again (bridge-guard.js).

/** A canvas is at most this many pixels on a side, and at most this many device pixels per CSS pixel. */
const MAX_SIDE = 4096;
const MAX_DPR = 2;
/** A worker that leaves this many pings in a row unanswered is ended. A ping goes out every second while the
 *  page's timers run, so this is ten seconds: linking and compiling shaders can hold a worker for seconds on a
 *  slow device. Counted in pings, not in time, and only a pong counts as an answer (see the watchdog below). */
const MISSED_PINGS = 10;
/** At most this many messages a second go on to the shell; the rest are dropped and counted. Storage writes
 *  have a count of their own, above the rate the worker's own code sends them at (graphics/worker.js holds
 *  the rest back, so none is lost): it is reached only by an app that posts writes around that code. */
const RELAY_PER_SEC = 60;
const WRITES_PER_SEC = 20;
/** Error reports have the smallest count: each one the shell gets becomes a request to the orchestrator, and
 *  an app whose every frame throws raises sixty a second. */
const ERRORS_PER_SEC = 2;
/** Requests for a picture are not counted by the second, so logs and stats cannot crowd them out and a game
 *  that asks for sixty at its start loses none. They are bounded by how many may be OUT at once (the worker's
 *  own code sends four at a time, graphics/worker.js; this is the page's count, for an app that posts around
 *  that code) and by how many one run may ask for. One over either is answered "none" here, never left waiting. */
const PICTURES_OUT_MAX = 8;
const PICTURE_ASKS_MAX = 256;
/** Requests for a model are bounded the same way (the worker's own code sends two at a time and asks for 64 at most). */
const MODELS_OUT_MAX = 4;
const MODEL_ASKS_MAX = 64;
/** Sound requests are handled here and never reach the shell; this many a second, the rest are dropped. */
const SOUNDS_PER_SEC = 30;
/** What a worker may tell the shell. Anything else stays here. */
const RELAYED = new Set(["launched", "launch-error", "app-error", "log", "storage-write", "gfx-stats", "gfx-picture", "gfx-model"]);

const POINTER = [
  "clientX",
  "clientY",
  "offsetX",
  "offsetY",
  "movementX",
  "movementY",
  "button",
  "buttons",
  "pointerId",
  "pointerType",
  "pressure",
];
const MODS = ["ctrlKey", "shiftKey", "altKey", "metaKey"];
const pick = (e, keys) => Object.fromEntries(keys.map((k) => [k, e[k]]));

/**
 * @param {Object} d the shell's load message: workerSource, soundSource, modules, deps, entry, storage, storageGranted, held, lang
 * @param {(m: Object, transfer?: Transferable[]) => void} post sends a message to the shell
 * @returns {Promise<(m: Object) => void>} takes the shell's later messages
 */
export const start = async (d, post) => {
  Object.assign(document.documentElement.style, { height: "100%" });
  Object.assign(document.body.style, { margin: "0", height: "100%", background: "#000", overflow: "hidden" });
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;display:block;outline:none;touch-action:none";
  const dims = () => ({
    width: Math.max(1, innerWidth),
    height: Math.max(1, innerHeight),
    dpr: Math.min(devicePixelRatio || 1, MAX_DPR),
  });
  const first = dims();
  canvas.width = Math.min(MAX_SIDE, Math.round(first.width * first.dpr));
  canvas.height = Math.min(MAX_SIDE, Math.round(first.height * first.dpr));
  document.body.append(canvas);
  const screen = canvas.transferControlToOffscreen();
  const worker = new Worker(URL.createObjectURL(new Blob([d.workerSource], { type: "text/javascript" })));
  // Sound is played here, on the page (a worker has no audio): graphics/sound.js, sent as text like this module.
  const { makeSound } = await import(URL.createObjectURL(new Blob([d.soundSource], { type: "text/javascript" })));
  const noteSound = () => (document.documentElement.dataset.gfxSound = JSON.stringify(sound.state())); // for a test to read
  const sound = makeSound(noteSound);
  let sounds = 0;
  /** What the app asked to hear. Bounded here; the notes themselves are bounded in sound.js. */
  const hear = (m) => {
    if (sounds >= SOUNDS_PER_SEC) return void dropped++;
    sounds++;
    if (m.op === "play") sound.play(m.notes);
    else if (m.op === "volume") sound.volume(m.value);
    else if (m.op === "stop") sound.stop();
    noteSound();
  };

  let ended = false;
  let waitingForPong = false;
  let missed = 0;
  let relayed = 0;
  let writes = 0;
  let errorsSent = 0;
  let picturesAsked = 0; // in this run
  let picturesOut = 0; // asked for and not answered yet
  let modelsAsked = 0; // in this run
  let modelsOut = 0; // asked for and not answered yet
  let dropped = 0;
  /** Stop the app. `code`: why, for code that must tell it apart (app_hung; issue #140), beside the words. */
  const end = (message, code) => {
    if (ended) return;
    ended = true;
    worker.terminate();
    clearInterval(watch);
    sound.stop();
    if (message) post({ type: "launch-error", message, ...(code ? { code } : {}) });
  };
  /** Pass a message on to the shell, within this second's counts. Everything the shell hears goes through here. */
  const relay = (m) => {
    if (ended) return;
    const isWrite = m.type === "storage-write";
    const isError = m.type === "app-error";
    const isPicture = m.type === "gfx-picture";
    const isModel = m.type === "gfx-model";
    // A request for a model the shell would refuse (bridge-guard.js) is answered here and not counted as out:
    // the shell sends no answer to a message it refuses, and the count would never come down again.
    if (isModel && !(Number.isInteger(m.id) && typeof m.name === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(m.name))) {
      dropped++;
      return worker.postMessage({ type: "model", id: m.id, bytes: null });
    }
    const full = isWrite
      ? writes >= WRITES_PER_SEC
      : isError
        ? errorsSent >= ERRORS_PER_SEC
        : isPicture
          ? picturesAsked >= PICTURE_ASKS_MAX || picturesOut >= PICTURES_OUT_MAX
          : isModel
            ? modelsAsked >= MODEL_ASKS_MAX || modelsOut >= MODELS_OUT_MAX
            : relayed >= RELAY_PER_SEC;
    if (!RELAYED.has(m.type) || full) {
      dropped++;
      // A request for a picture that is not passed on is answered at once: the app must not wait for it.
      if (isPicture) worker.postMessage({ type: "picture", id: m.id, bitmap: null });
      if (isModel) worker.postMessage({ type: "model", id: m.id, bytes: null });
      return;
    }
    if (isWrite) writes++;
    else if (isError) errorsSent++;
    else if (isPicture) {
      picturesAsked++;
      picturesOut++;
    } else if (isModel) {
      modelsAsked++;
      modelsOut++;
    } else relayed++;
    // Why an app was stopped (`code`) is said by this page only (end), never by the app's own worker: no message
    // of the worker's carries one on.
    const { code: _workerCode, ...said } = m;
    post(said);
  };
  worker.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === "pong") {
      waitingForPong = false;
      missed = 0;
      return;
    }
    if (m.type === "gfx-sound") return ended ? undefined : hear(m);
    relay(m);
  };
  // What the worker's own code did not catch (a script that does not parse): the same way, with the same counts.
  worker.onerror = (e) => relay({ type: "app-error", message: String(e.message || "the app's worker failed").slice(0, 4000) });
  const watch = setInterval(() => {
    relayed = 0;
    writes = 0;
    errorsSent = 0;
    sounds = 0;
    if (dropped) {
      post({ type: "log", level: "warn", message: `${dropped} message(s) from the app were dropped (too many, or not allowed)` });
      dropped = 0;
    }
    // The watchdog. Is the worker's event loop alive? Only a pong says so: a worker stuck in a loop can still
    // post (a log line on every pass), and that used to count as an answer, so such a worker was never ended.
    // And it is counted in pings left unanswered, not in time since the last answer: when this page's timers
    // are held back (a tab hidden for minutes, a laptop asleep), the time between two ticks says nothing about
    // the worker, and a healthy one used to be ended on the first tick after the pause.
    if (waitingForPong && ++missed >= MISSED_PINGS)
      return end(`stopped: the app did not answer ${MISSED_PINGS} checks in a row`, "app_hung");
    waitingForPong = true;
    worker.postMessage({ type: "ping" });
  }, 1000);

  worker.postMessage(
    {
      type: "load",
      modules: d.modules,
      deps: d.deps,
      entry: d.entry,
      storage: d.storage || {},
      storageGranted: !!d.storageGranted,
      lang: d.lang,
      canvas: screen,
      env: first,
    },
    [screen],
  );

  // The owner's input. Moves are sent once a frame at most.
  const input = (name, init) => !ended && worker.postMessage({ type: "input", name, init });
  let move = null;
  const flushMove = () => {
    if (move) input("pointermove", move);
    move = null;
  };
  canvas.addEventListener("pointermove", (e) => {
    if (!move) requestAnimationFrame(flushMove);
    move = { ...pick(e, POINTER), ...pick(e, MODS) };
  });
  for (const name of ["pointerdown", "pointerup", "pointercancel"]) {
    canvas.addEventListener(name, (e) => {
      flushMove();
      if (name === "pointerdown") {
        canvas.focus();
        post({ type: "pointer-down" });
      }
      input(name, { ...pick(e, POINTER), ...pick(e, MODS) });
    });
  }
  // A browser starts audio only from an act of the owner. Which event counts as one depends on what made it:
  // for a mouse the press, for a finger or a pen lifting it (a finger's press may still become a scroll), and
  // on older phones only the touch or the click that follows. So every one of them asks.
  for (const name of ["pointerdown", "pointerup", "touchend", "click"]) canvas.addEventListener(name, () => sound.unlock());
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      input("wheel", { ...pick(e, ["deltaX", "deltaY", "deltaMode", "clientX", "clientY"]), ...pick(e, MODS) });
    },
    { passive: false },
  );
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  for (const name of ["keydown", "keyup"]) {
    addEventListener(name, (e) => {
      if (name === "keydown") sound.unlock();
      input(name, { ...pick(e, ["key", "code", "repeat"]), ...pick(e, MODS) });
    });
  }
  addEventListener("resize", () => !ended && worker.postMessage({ type: "resize", env: dims() }));

  // Paused when the page is hidden, or when the shell says so (a window behind another graphics app).
  // `d.held`: what the shell wanted when it sent the app (a window opened behind another graphics app).
  let hidden = document.hidden;
  let held = !!d.held;
  const sync = () => {
    if (ended) return;
    const wait = hidden || held;
    if (wait)
      sound.pause(); // a paused app is silent
    else sound.resume();
    worker.postMessage({ type: wait ? "pause" : "resume" });
  };
  if (hidden || held) sync(); // before the app's first frame: the worker takes this ahead of starting the app
  document.addEventListener("visibilitychange", () => {
    hidden = document.hidden;
    sync();
  });

  return (m) => {
    if (!m || typeof m.type !== "string") return;
    if (m.type === "gfx-pause" || m.type === "gfx-resume") {
      held = m.type === "gfx-pause";
      sync();
    }
    // The shell's answer to a picture the app asked for: the bitmap (or none) goes on to the worker.
    if (m.type === "gfx-picture-result" && !ended) {
      picturesOut = Math.max(0, picturesOut - 1);
      const bitmap = typeof ImageBitmap !== "undefined" && m.bitmap instanceof ImageBitmap ? m.bitmap : null;
      worker.postMessage({ type: "picture", id: m.id, bitmap }, bitmap ? [bitmap] : []);
    }
    // …and to a model: the file's bytes (or none).
    if (m.type === "gfx-model-result" && !ended) {
      modelsOut = Math.max(0, modelsOut - 1);
      const bytes = m.bytes instanceof ArrayBuffer ? m.bytes : null;
      worker.postMessage({ type: "model", id: m.id, bytes }, bytes ? [bytes] : []);
    }
  };
};
