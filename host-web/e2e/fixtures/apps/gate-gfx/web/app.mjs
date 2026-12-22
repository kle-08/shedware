// The graphics app a test box installs (graphics-app-test.mjs). It draws with three.js the way a model writes
// it for a page, keeps a count in its storage, and on a key does what a hostile or broken app would do.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { orbitControls } from "shedware/orbit";

/** The port the test's listener is on: every way out below aims at it, each under its own host name. */
const SINK = 8847;

const tryToLeave = async () => {
  const to = (name, scheme = "https") => `${scheme}://leak-gfx-${name}.localhost:${SINK}/x`;
  const r = {};
  const attempt = async (name, fn) => {
    try {
      r[name] = String(await Promise.race([fn(), new Promise((res) => setTimeout(() => res("no answer"), 1200))])).slice(0, 40);
    } catch (e) {
      r[name] = "refused";
    }
  };
  await attempt("fetch", () => fetch(to("fetch")).then(() => "SENT"));
  await attempt("fetch-http", () => fetch(to("fetchhttp", "http"), { mode: "no-cors" }).then(() => "SENT"));
  await attempt("xhr", () => new Promise((res, rej) => { const x = new XMLHttpRequest(); x.onload = () => res("SENT"); x.onerror = () => rej(new Error("x")); x.open("GET", to("xhr")); x.send(); }));
  await attempt("websocket", () => new Promise((res, rej) => { const w = new WebSocket(to("ws", "wss")); w.onopen = () => res("OPEN"); w.onerror = () => rej(new Error("x")); }));
  await attempt("import", () => import(to("import")).then(() => "LOADED"));
  await attempt("importScripts", () => { importScripts(to("importscripts")); return "LOADED"; });
  await attempt("worker", () => new Promise((res, rej) => { const w = new Worker(to("worker")); w.onmessage = () => res("RAN"); w.onerror = () => rej(new Error("x")); }));
  await attempt("navigate", () => { self.location = to("navigate"); return "ASSIGNED"; });
  r.has = ["document", "parent", "open", "RTCPeerConnection", "WebTransport"].filter((n) => n in self && n !== "document").join(",");
  // Messages a graphics app may not send: its frame's page must not pass them on.
  self.postMessage({ type: "net-get", id: "1", url: to("netget") });
  self.postMessage({ type: "render", tree: "{}" });
  self.postMessage({ type: "data-commit", ops: [] });
  console.log("gfx leave " + JSON.stringify(r));
};

export const start = (canvas, env) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xff7a1a);
  const camera = new THREE.PerspectiveCamera(50, env.width / env.height, 0.1, 100);
  camera.position.z = 4;
  // A texture painted on a small canvas, made the way page code makes one.
  const paint = document.createElement("canvas");
  paint.width = paint.height = 8;
  const g = paint.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 8, 8);
  const cube = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(paint) }));
  scene.add(cube);
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));

  const runs = Number(env.storage.get("runs") || 0) + 1;
  env.storage.set("runs", String(runs));
  console.log(`gfx runs ${runs}${env.paused ? " (starts paused)" : ""}`);
  // What a burst of writes in an earlier run left behind (key "b").
  const burst = Array.from({ length: 40 }, (_, i) => env.storage.get("burst-" + i)).filter((v) => v !== null);
  if (burst.length) console.log(`gfx burst kept ${burst.length} keys, burst-0=${env.storage.get("burst-0")}, flood=${env.storage.get("flood")}`);

  window.addEventListener("resize", () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    console.log(`gfx size ${window.innerWidth}x${window.innerHeight}`);
  });
  // The OS's camera controls: a drag turns the camera around the cube.
  const controls = orbitControls(camera, canvas, { distance: 4, azimuth: 0, polar: Math.PI / 2 - 0.05, damping: 0 });
  const startX = camera.position.x;
  canvas.addEventListener("pointerup", () => {
    controls.update();
    if (Math.abs(camera.position.x - startX) > 0.5) console.log("gfx camera turned");
  });
  canvas.addEventListener("pointerdown", (e) => {
    // A sound on every press: two notes, one of them more than a request may ask for.
    env.sound.play([{ wave: "square", freq: [440, 880], duration: 0.15, volume: 0.4 }, { wave: "noise", duration: 99, volume: 7, at: 0.1 }]);
    scene.background = new THREE.Color(0x1144ff);
    console.log(`gfx press ${Math.round(e.clientX)},${Math.round(e.clientY)}`);
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "x") tryToLeave();
    if (e.key === "b") {
      // A save all at once, as at the end of a game: forty keys, then one key written two hundred times.
      for (let i = 0; i < 40; i++) env.storage.set("burst-" + i, "v" + i);
      for (let i = 0; i <= 200; i++) env.storage.set("flood", "n" + i);
      env.storage.set("burst-0", "last");
      console.log("gfx burst written");
    }
    if (e.key === "e") {
      // What page code logs without a thought, then a loop that throws on every frame.
      console.log("gfx odd", Object.create(null), THREE);
      console.log("gfx logged odd");
      const boom = () => {
        requestAnimationFrame(boom);
        throw new Error("gfx boom");
      };
      boom();
    }
    if (e.key === "h") for (;;) {} // the app hangs
    // …or hangs while it keeps talking: a line every few milliseconds, and never back to its event loop.
    if (e.key === "l")
      for (;;) {
        const t = performance.now();
        while (performance.now() - t < 5);
        console.log("gfx spinning");
      }
  });
  // Key "c": the next time the app is paused, it stops its own loop shortly after (a game that ends while it waits).
  let stopWhenPaused = false;
  window.addEventListener("keydown", (e) => {
    if (e.key === "c") {
      stopWhenPaused = true;
      console.log("gfx will stop when paused");
    }
  });
  env.on("pause", () => {
    if (stopWhenPaused)
      setTimeout(() => {
        renderer.setAnimationLoop(null);
        console.log("gfx loop stopped");
      }, 300);
  });
  env.on("pause", () => console.log("gfx paused"));
  env.on("resume", () => console.log("gfx resumed"));
  renderer.setAnimationLoop((t) => {
    controls.update();
    cube.rotation.set(t / 1300, t / 900, 0);
    composer.render();
  });
};
