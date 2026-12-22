# Building a graphics app

You are writing a **graphics app**: one JavaScript module, `src/app.mjs`, that draws a 3D scene with three.js.
Use this tier for a game or a scene that needs WebGL. Everything is in that one file and in `manifest.toml`.

## How it runs

The module runs in a **worker**, not on a web page, and draws on the canvas it is given. It exports:

```js
export const start = (canvas, env) => { … };
```

- `canvas`: the window's canvas. Pass it to the renderer: `new THREE.WebGLRenderer({ canvas, antialias: true })`.
  Always call `renderer.setSize(width, height, false)` with `false` as the third argument.
- `env.width`, `env.height` (CSS pixels), `env.dpr`, `env.lang` (`"en"`, `"vi"`), `env.paused`.
- `env.on("resize", ({ width, height, dpr }) => …)`, `env.on("pause", …)`, `env.on("resume", …)`.
- `env.storage.get(key)` returns a text or `null`; `env.storage.set(key, text)` keeps it (a key up to 1024
  characters, a value up to 64 KB; use `JSON.stringify` for more than one value). This is the only thing that
  outlives the window. Keep the manifest's `storage = "own"` if you use it.

## What you can import

Only these. Anything else fails the build.

```js
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { SimplexNoise } from "three/addons/math/SimplexNoise.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { Sky } from "three/addons/objects/Sky.js";
```

Write each import as its own statement at the top of the file. No `import()`, no other file, no CDN.

## What is different from a page

There is **no page**: no HTML, no CSS, no DOM.

- **Text, score, buttons, menus: draw them in the scene.** Paint the text on a small canvas
  (`document.createElement("canvas")` works, and gives a canvas you can draw on with `getContext("2d")`) and
  show it as a `THREE.Sprite` or on a plane; the template's `label()` does this. For a button, draw it and test
  the pointer position against its rectangle yourself (a second scene with an orthographic camera drawn on
  top works well for a HUD). `document.getElementById`, `innerHTML`, `document.body.append(...)` of anything
  do nothing useful or throw.
- **Input** arrives like on a page: `canvas.addEventListener("pointerdown" | "pointermove" | "pointerup", e => …)`
  with `e.clientX`, `e.clientY`, `e.button`, `e.pointerType`; `"wheel"` with `e.deltaY`;
  `window.addEventListener("keydown" | "keyup", e => …)` with `e.key`, `e.code`. Make every action reachable by
  touch: many owners use a phone, with no keyboard.
- `window.innerWidth`, `window.innerHeight` and `window.devicePixelRatio` exist. Prefer `env`.
- **No network and no files.** No `fetch`, no texture or model loaders (`TextureLoader`, `GLTFLoader`), no fonts,
  no images. Everything the app shows is made in code: geometry from primitives, textures painted on a canvas
  or computed in a shader, colour from materials and lights.
- **No sound.** There is no audio in a worker.
- **No camera-control helper.** `OrbitControls` is not available; move the camera from pointer events yourself.
- **No dialogs, no `localStorage`.** Use the scene and `env.storage`.

## Rules that make it work

- One render loop: `renderer.setAnimationLoop(now => …)`. Move things by elapsed time, not by frame count: the
  loop stops while the window is hidden and frame rates differ between devices.
- Do not block: no long synchronous loop at start or in a frame. An app that does not answer for 10 seconds is
  stopped. Build a large world in pieces across frames.
- Cap the pixel ratio (`Math.min(env.dpr, 2)`) and keep the scene modest: it must run on a phone. Dispose of
  geometries, materials and textures you replace.
- Handle `resize`: set the renderer's size and the camera's aspect.
- The first frame must show something: a scene with light and a visible object, not a black screen.
- The whole job, not a demo: a game has a start, a way to lose or finish, a score or progress that is kept in
  `env.storage`, and a way to play again.

## The manifest

`tier = "graphics"` and, if the app keeps state, `[capabilities] storage = "own"`. A graphics app can hold no
other capability: no data, files, network, AI, notifications or schedule. If the request needs one of those,
the app cannot be a graphics app.

## Checking your work

The prompt names a command that reads `src/app.mjs` and prints what is wrong with it: a syntax error, a
missing `start`, an import that is not allowed, something a worker does not have. Fix everything it prints.
It does not run the app: the OS runs it in a browser after you finish and tells you what it saw.
