// The first code inside a graphics app's worker. NOT a module: graphics/host.js starts a classic worker from
// this text, and the app's own module is imported from it.
//
// The app runs here, in a dedicated worker, and draws on an OffscreenCanvas. A worker has no document, cannot
// navigate, cannot add a frame and has no WebRTC, and the frame's policy refuses every request it could make
// (measured 2026-12-21; docs/graphics-apps.md). This script: links the modules the shell sent, gives the app
// the few page things three.js code expects (a size, events, a canvas that looks like an element), starts
// the app, and answers the page's pings. Everything the app tells the OS goes through `tell`, to the page.
"use strict";
(() => {
  const tell = (m) => self.postMessage(m);
  const text = (v, max) => String(v).slice(0, max);
  const KEY_MAX = 1024;
  const VALUE_MAX = 64 * 1024;
  /** The most notes one sound request may hold (graphics/sound.js bounds it again on the page). */
  const NOTES_MAX = 64;
  /** Storage writes go to the page at this rate at most, after a first burst of the same size (see makeStorage). */
  const WRITES_A_SECOND = 8;
  /** The most keys that may wait to be sent. */
  const WAITING_KEYS_MAX = 2000;
  /** The most pictures one run of the app may ask for (an app has at most 64; asking again for one is allowed). */
  const PICTURE_ASKS_MAX = 256;
  /** This many requests for a picture are out at a time; the rest wait here, in order, and none is dropped. */
  const PICTURES_AT_ONCE = 4;
  /** A picture that has not come this long after its request went OUT resolves to null: the app draws its stand-in. */
  const PICTURE_WAIT_MS = 120000;
  /** The most models one run of the app may ask for, how many requests are out at a time, and how long one may take. */
  const MODEL_ASKS_MAX = 64;
  const MODELS_AT_ONCE = 2;
  const MODEL_WAIT_MS = 120000;

  // An uncaught error is reported once, from here. Left as it is, the browser fires it again on the Worker
  // object in the page (graphics/host.js), and the same error was reported twice.
  self.addEventListener("error", (e) => {
    e.preventDefault();
    tell({ type: "app-error", message: text(e.message || e.error || "error", 4000) });
  });
  self.addEventListener("unhandledrejection", (e) =>
    tell({ type: "app-error", message: text((e.reason && (e.reason.stack || e.reason.message)) || e.reason || "rejected", 4000) }),
  );
  /** One console argument as text. Never throws: String() does on an object with no prototype (a dictionary
   *  made with Object.create(null), a module namespace), and a console call must not fail in the app's code. */
  const shown = (x) => {
    if (typeof x === "string") return x;
    try {
      return String(x);
    } catch {
      return Object.prototype.toString.call(x);
    }
  };
  for (const level of ["log", "info", "warn", "error"]) {
    const native = console[level].bind(console);
    console[level] = (...a) => {
      native(...a);
      try {
        tell({ type: "log", level: level === "log" ? "info" : level, message: text(a.map(shown).join(" "), 8192) });
      } catch {
        /* the line could not be passed on: the app's own call still returns */
      }
    };
  }

  // --- what code written for a page expects ---------------------------------------------------------------
  let size = { width: 300, height: 150, dpr: 1 };
  const applySize = (s) => {
    size = { width: Math.max(1, s.width | 0), height: Math.max(1, s.height | 0), dpr: Number(s.dpr) || 1 };
    self.innerWidth = size.width;
    self.innerHeight = size.height;
    self.devicePixelRatio = size.dpr;
  };
  /** Give an OffscreenCanvas the members three.js (and common app code) reads from a canvas element. */
  const likeElement = (canvas, onScreen) => {
    canvas.style = {};
    canvas.ownerDocument = self.document;
    canvas.getRootNode = () => self.document;
    canvas.setPointerCapture = canvas.releasePointerCapture = canvas.focus = () => {};
    canvas.getBoundingClientRect = () => {
      const w = onScreen ? size.width : canvas.width;
      const h = onScreen ? size.height : canvas.height;
      return { x: 0, y: 0, left: 0, top: 0, right: w, bottom: h, width: w, height: h };
    };
    Object.defineProperty(canvas, "clientWidth", { get: () => (onScreen ? size.width : canvas.width) });
    Object.defineProperty(canvas, "clientHeight", { get: () => (onScreen ? size.height : canvas.height) });
    return canvas;
  };
  const noPage = (what) =>
    new Error(`a graphics app has no page: ${what} is not available. Draw on the canvas given to start(canvas, env).`);
  const makeElement = (tag) => {
    if (String(tag).toLowerCase() === "canvas") return likeElement(new OffscreenCanvas(300, 150), false);
    throw noPage(`document.createElement("${text(tag, 40)}")`);
  };
  self.window = self;
  self.document = {
    hidden: false,
    visibilityState: "visible",
    createElement: makeElement,
    createElementNS: (_ns, tag) => makeElement(tag),
    addEventListener: (...a) => self.addEventListener(...a),
    removeEventListener: (...a) => self.removeEventListener(...a),
    body: { style: {}, appendChild: (x) => x, append: () => {} },
    documentElement: { style: {} },
  };

  // --- pausing: while paused, frames the app asks for wait ---------------------------------------------------
  // Cooperative: an app that reaches for the prototype's own requestAnimationFrame is not held. The page ends
  // a worker it must stop (graphics/host.js); a hidden window gets no frames from the browser either.
  const nativeFrame = self.requestAnimationFrame.bind(self);
  const nativeCancel = self.cancelAnimationFrame.bind(self);
  let paused = false;
  let frames = 0;
  // A frame asked for during a pause gets an id of its own (negative: the browser's are positive), so that it
  // can be cancelled like any other. It used to get 0, which cancels nothing: a loop the app stopped while it
  // was paused (three.js does this in setAnimationLoop(null)) ran again on resume.
  let waiting = new Map(); // id → callback, while paused
  const moved = new Map(); // id given during a pause → the browser's id once resumed
  let nextWaitingId = -1;
  self.requestAnimationFrame = (fn) => {
    if (paused) {
      const id = nextWaitingId--;
      waiting.set(id, fn);
      return id;
    }
    return nativeFrame((t) => {
      frames++;
      fn(t);
    });
  };
  self.cancelAnimationFrame = (id) => {
    if (waiting.delete(id)) return;
    if (moved.has(id)) {
      nativeCancel(moved.get(id));
      moved.delete(id);
      return;
    }
    nativeCancel(id);
  };
  setInterval(() => {
    tell({ type: "gfx-stats", fps: Math.round(frames / 2) });
    frames = 0;
  }, 2000);

  // --- the app's handle on the OS ------------------------------------------------------------------------------
  const listeners = { resize: [], pause: [], resume: [] };
  const fire = (name, arg) => {
    for (const fn of listeners[name]) {
      try {
        fn(arg);
      } catch (e) {
        tell({ type: "app-error", message: text((e && (e.stack || e.message)) || e, 4000) });
      }
    }
  };
  const makeStorage = (granted, snapshot) => {
    const dec = new TextDecoder();
    const enc = new TextEncoder();
    const kept = new Map();
    for (const [k, v] of Object.entries(snapshot || {})) {
      if (v instanceof Uint8Array) kept.set(k, dec.decode(v));
      else if (typeof v === "string") kept.set(k, v);
    }
    // No write is dropped. The page passes on a bounded number of writes a second (graphics/host.js), and a
    // write it dropped was lost for good while get() here went on answering with the new value. So writes
    // wait HERE, one entry per key holding its latest value, and leave at a rate the page always accepts: a
    // burst of WRITES_A_SECOND, then that many a second. A game that saves on every frame sends its last value.
    const waiting = new Map();
    let tokens = WRITES_A_SECOND;
    const drain = () => {
      for (const [k, bytes] of waiting) {
        if (tokens <= 0) return;
        tokens--;
        waiting.delete(k);
        tell({ type: "storage-write", key: k, value: bytes });
      }
    };
    setInterval(() => {
      tokens = Math.min(WRITES_A_SECOND, tokens + 1);
      drain();
    }, 1000 / WRITES_A_SECOND);
    return {
      get: (key) => (kept.has(String(key)) ? kept.get(String(key)) : null),
      set: (key, value) => {
        if (!granted) throw new Error('this app was not granted storage = "own"');
        const k = String(key);
        const bytes = value === null || value === undefined ? null : enc.encode(String(value));
        if (!k || k.length > KEY_MAX) throw new Error("storage key: 1 to 1024 characters");
        if (bytes && bytes.byteLength > VALUE_MAX) throw new Error("storage value: at most 64 KB");
        if (!waiting.has(k) && waiting.size >= WAITING_KEYS_MAX) throw new Error("too many storage keys are waiting to be saved");
        if (bytes) kept.set(k, String(value));
        else kept.delete(k);
        waiting.set(k, bytes);
        drain();
      },
    };
  };

  // --- what the app's own code made, read back: a loader written for a page turns the bytes it holds into a
  // blob, names it with an address and fetches that address (three.js reads the pictures inside a model file
  // this way). The frame's policy refuses every fetch, that one too. So the worker remembers the blobs its code
  // named, and fetch answers with one of them: nothing is read that the app did not already hold. Any other
  // address goes to the browser's own fetch as before, which the policy refuses.
  const makeUrl = URL.createObjectURL.bind(URL);
  const dropUrl = URL.revokeObjectURL.bind(URL);
  const nativeFetch = self.fetch.bind(self);
  const named = new Map(); // address → the blob it names
  URL.createObjectURL = (b) => {
    const url = makeUrl(b);
    if (b instanceof Blob) named.set(url, b);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    named.delete(String(url));
    dropUrl(url);
  };
  self.fetch = (what, init) => {
    const blob = named.get(String(what instanceof Request ? what.url : what));
    return blob
      ? Promise.resolve(new Response(blob, { headers: blob.type ? { "content-type": blob.type } : {} }))
      : nativeFetch(what, init);
  };

  // --- linking: every module becomes a blob made HERE (a blob made by the shell cannot be imported from this
  // frame's origin), with its imports pointed at the blobs of what it imports --------------------------------
  const linker = (modules, deps) => {
    const urls = {};
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const link = (name) => {
      if (urls[name]) return urls[name];
      let src = modules[name];
      if (typeof src !== "string") throw new Error("module not supplied: " + text(name, 200));
      urls[name] = "about:blank#linking"; // a cycle would import this and fail, instead of recursing for ever
      for (const [spec, path] of deps[name] || []) {
        const url = link(path);
        src = src.replace(
          new RegExp("(\\bfrom\\s*|\\bimport\\s*)([\"'])" + esc(spec) + "\\2", "g"),
          (_m, lead) => lead + JSON.stringify(url),
        );
      }
      return (urls[name] = makeUrl(new Blob([src], { type: "text/javascript" }))); // (not one the app's fetch may read)
    };
    return link;
  };

  // --- pictures: the app's own, made by the OS, asked for by name ---------------------------------------------
  // The worker cannot load anything. It asks the shell (through the page) for a picture by name and gets a
  // bitmap, or null: no such picture, or the app runs where there are none (the build's check, the agent's own
  // run, a picture not made yet). The app must draw something either way.
  // Requests wait HERE and go out a few at a time: the page passes on a bounded number of messages a second
  // (graphics/host.js) and drops the rest, so sixty requests posted at once, as a game does at its start, used
  // to lose some, each of which came back null only when its time was up. The time a request may take is
  // counted from when it goes out, not from when the app asked.
  const pictureWaits = new Map(); // id → { resolve, timer }: requests that are out
  const pictureQueue = []; // requests not sent yet
  let pictureAsks = 0;
  const sendNextPicture = () => {
    while (pictureWaits.size < PICTURES_AT_ONCE && pictureQueue.length) {
      const q = pictureQueue.shift();
      const timer = setTimeout(() => settlePicture(q.id, null), PICTURE_WAIT_MS);
      pictureWaits.set(q.id, { resolve: q.resolve, timer });
      tell({ type: "gfx-picture", id: q.id, name: q.name, ...(q.width ? { width: q.width } : {}) });
    }
  };
  const settlePicture = (id, bitmap) => {
    const w = pictureWaits.get(id);
    if (!w) return bitmap && bitmap.close && bitmap.close(); // its time was up: nobody waits for it any more
    clearTimeout(w.timer);
    pictureWaits.delete(id);
    w.resolve(bitmap || null);
    sendNextPicture();
  };
  const askPicture = (name, opts) =>
    new Promise((resolve) => {
      const n = String(name);
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(n) || pictureAsks >= PICTURE_ASKS_MAX) return resolve(null);
      const width = Math.max(0, Math.min(4096, Math.round(Number(opts && opts.width) || 0)));
      pictureQueue.push({ id: ++pictureAsks, name: n, width, resolve });
      sendNextPicture();
    });

  // --- models: files that came with the app (its models/ folder), asked for by name --------------------------
  // The same way as a picture: the worker asks the shell through the page, and gets the file's bytes or null
  // (no such model, or it could not be read). The app reads them with three.js's GLTFLoader.
  const modelWaits = new Map(); // id → { resolve, timer }: requests that are out
  const modelQueue = []; // requests not sent yet
  let modelAsks = 0;
  const sendNextModel = () => {
    while (modelWaits.size < MODELS_AT_ONCE && modelQueue.length) {
      const q = modelQueue.shift();
      const timer = setTimeout(() => settleModel(q.id, null), MODEL_WAIT_MS);
      modelWaits.set(q.id, { resolve: q.resolve, timer });
      tell({ type: "gfx-model", id: q.id, name: q.name });
    }
  };
  const settleModel = (id, bytes) => {
    const w = modelWaits.get(id);
    if (!w) return; // its time was up: nobody waits for it any more
    clearTimeout(w.timer);
    modelWaits.delete(id);
    w.resolve(bytes instanceof ArrayBuffer ? bytes : null);
    sendNextModel();
  };
  const askModel = (name) =>
    new Promise((resolve) => {
      const n = String(name);
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(n) || modelAsks >= MODEL_ASKS_MAX) return resolve(null);
      modelQueue.push({ id: ++modelAsks, name: n, resolve });
      sendNextModel();
    });

  const start = async (d) => {
    applySize(d.env);
    const canvas = likeElement(d.canvas, true);
    const env = {
      canvas,
      lang: text(d.lang || "en", 8),
      get width() {
        return size.width;
      },
      get height() {
        return size.height;
      },
      get dpr() {
        return size.dpr;
      },
      get paused() {
        return paused;
      },
      storage: makeStorage(!!d.storageGranted, d.storage),
      // Sound: the worker has none, so the app says what it wants to hear and the page plays it (graphics/sound.js).
      sound: {
        play: (notes) => tell({ type: "gfx-sound", op: "play", notes: (Array.isArray(notes) ? notes : [notes]).slice(0, NOTES_MAX) }),
        volume: (v) => tell({ type: "gfx-sound", op: "volume", value: Number(v) }),
        stop: () => tell({ type: "gfx-sound", op: "stop" }),
      },
      // One of the app's own pictures (pictures.json), as an ImageBitmap, or null when there is none here.
      picture: askPicture,
      // One of the models that came with the app (models/<name>.glb), as an ArrayBuffer, or null when there is none.
      model: askModel,
      on: (name, fn) => {
        if (!listeners[name]) throw new Error(`env.on: unknown event "${text(name, 40)}" (resize, pause, resume)`);
        if (typeof fn === "function") listeners[name].push(fn);
      },
    };
    const mod = await import(linker(d.modules, d.deps)(d.entry));
    if (typeof mod.start !== "function") throw new Error("the app's module must export start(canvas, env)");
    await mod.start(canvas, env);
    return canvas;
  };

  let screen = null;
  /** An input event from the page, given to the canvas and to the global, as a page would deliver it. */
  const deliver = (name, init) => {
    for (const target of [screen, self]) {
      if (!target) continue;
      const e = new Event(name, { cancelable: true });
      for (const [k, v] of Object.entries(init || {})) {
        try {
          Object.defineProperty(e, k, { value: v, enumerable: true });
        } catch {
          /* a member Event already defines (type, target): left as it is */
        }
      }
      target.dispatchEvent(e);
    }
  };

  self.onmessage = (e) => {
    const d = e.data || {};
    if (d.type === "ping") return tell({ type: "pong" });
    if (d.type === "load") {
      start(d).then(
        (canvas) => {
          screen = canvas;
          tell({ type: "launched" });
        },
        (err) => tell({ type: "launch-error", message: text((err && (err.stack || err.message)) || err, 4000) }),
      );
      return;
    }
    if (d.type === "picture") return settlePicture(d.id, d.bitmap || null);
    if (d.type === "model") return settleModel(d.id, d.bytes || null);
    if (d.type === "input") return deliver(String(d.name), d.init);
    if (d.type === "resize") {
      applySize(d.env);
      fire("resize", { width: size.width, height: size.height, dpr: size.dpr });
      return deliver("resize", {});
    }
    if (d.type === "pause" && !paused) {
      paused = true;
      self.document.hidden = true;
      self.document.visibilityState = "hidden";
      fire("pause");
      return deliver("visibilitychange", {});
    }
    if (d.type === "resume" && paused) {
      paused = false;
      self.document.hidden = false;
      self.document.visibilityState = "visible";
      const held = waiting;
      waiting = new Map();
      for (const [id, fn] of held)
        moved.set(
          id,
          nativeFrame((t) => {
            moved.delete(id);
            frames++;
            fn(t);
          }),
        );
      fire("resume");
      return deliver("visibilitychange", {});
    }
  };
})();
