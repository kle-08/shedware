# Graphics apps: three.js in a worker

Status (2026-12-21): the shell can run a graphics app and the install path gives it the right grants. Nothing
builds one yet: the build agent, the gates and the master do not know the tier, so today only a test box
installs one (`host-web/e2e/fixtures/apps/gate-gfx`). This page says what the tier is, what was measured, and
what is not done.

## What it is

Every other app is a WebAssembly component: its code can reach only what its imports allow, and the build
checks those imports against the manifest. That leaves no way to draw with WebGL, and a model writes 3D far
better against three.js than against a drawing interface it has never seen.

A graphics app (`tier = "graphics"` in its manifest) is one JavaScript module, `app.mjs`, that imports
three.js and exports `start(canvas, env)`. It is **not** a WebAssembly component. Its code runs in a
dedicated worker inside the same sandboxed frame every app gets, and draws on an `OffscreenCanvas`. Because
only the browser's sandbox stands around that code, the app is given nothing worth taking: its own key-value
storage at most, and no capability that reads the owner's data, files, the network or a model.

## Why a worker

Measured in headless Chrome on a desktop, with a listener standing in for an attacker (2026-12-19 and
2026-12-21):

- **Code on the frame's page** cannot fetch, open a socket or load anything (the frame's policy is
  `default-src 'none'; connect-src 'none'`), but it can make the browser *connect*: when the frame navigates
  itself or adds a child frame to an outside address, the load is blocked, yet the TLS hello has already
  carried the host name the code chose. A few dozen characters per attempt can leave that way.
- **Code in a worker** has no document, cannot navigate, cannot add a frame, and has no WebRTC or
  `window.open`. fetch, XHR, WebSocket, EventSource, `import()`, `importScripts`, a worker from a URL and a
  font from a URL were all refused, and nothing reached the listener.
- **A worker that hangs** is ended by the page with `terminate()`. The page and the shell keep running; this
  does not depend on the browser giving the frame its own process.

Not measured: a phone, a browser other than Chrome, `Notification`, `BroadcastChannel` and `indexedDB` inside
the worker (they exist there; the frame's origin is opaque), and timing channels.

## The pieces

| Where | What |
|---|---|
| `host-web/js/graphics/launch.js` | Shell side. Reads the app's module and every three.js module it imports, starts the frame, answers its few messages. `launchByTier` is what the kernel exposes as `launchApp` |
| `host-web/js/graphics/modules.js` | What an app may import: `three` and the add-ons in `ADDONS`. Finds the imports of a module and gathers the texts |
| `host-web/js/graphics/host.js` | The frame's page: OS code only. Makes the canvas, starts the worker, forwards input and size, relays messages, ends a worker that stops answering |
| `host-web/js/graphics/worker.js` | The first code in the worker. Links the modules, gives the app what page code expects, starts it |
| `host-web/js/graphics/running.js` | One graphics app draws at a time |
| `host-web/js/bridge-guard.js` `graphicsRefusal` | The messages a graphics frame may send |
| `host-web/vendor/three/` | The part of three.js an app may import, written by `tools/vendor-three.mjs` |
| `orchestrator/build/graphics-tier.ts` | The tier's rule on the server: `graphicsCaps` |

The frame and its boot script are the ones every app uses (`sandbox.js` `frameDoc`, `frame-boot.js`). The boot
script imports whatever module the shell sends as `sdkSource`; for this tier that is `host.js` instead of the
SDK. Nothing in the page's Content-Security-Policy changed.

**Modules.** The frame has no network, so the shell fetches the app's module and the three.js files and
sends their texts. A blob URL belongs to the origin that made it and the frame's origin is opaque, so the
worker makes the blobs itself and rewrites each import statement to the blob of what it names. An import that
is not `three` or a listed add-on stops the launch.

**What the app is given.** `start(canvas, env)`:

- `canvas`: the window's canvas (an `OffscreenCanvas`), for `new THREE.WebGLRenderer({ canvas })`.
- `env.width`, `env.height`, `env.dpr`, `env.lang`, `env.paused`.
- `env.on("resize" | "pause" | "resume", fn)`.
- `env.storage.get(key)` and `env.storage.set(key, text)`: the app's own storage, when its manifest has
  `storage = "own"`. A key is at most 1024 characters, a value 64 KB.

Code written for a page mostly runs as it is: `window` is the worker's global and has `innerWidth`,
`innerHeight` and `devicePixelRatio`; pointer, wheel and key events arrive on the canvas and on `window`;
`document.createElement("canvas")` gives an `OffscreenCanvas` (for a texture painted in code). Any other
element throws with a message that says to draw on the canvas: there is no HTML to put over the scene.

**Limits.** The canvas is at most 4096 pixels on a side and 2 device pixels per CSS pixel. A worker that has
left ten checks in a row unanswered is ended and the window says so (a check goes out every second; only an
answer to it counts, not a log line). The page passes on at most 60 messages a second, 2 error reports and 20
storage writes; what is over is dropped and counted, except storage writes: the worker holds those back, one
per key with its latest value, and sends eight a second, so none is lost. A graphics app opens as a window only, never
as a home tile. Of the graphics windows that are open, the one in front draws and the others are told to
wait; a hidden or minimised one waits too.

## What it gives up

Against an app of today, most worrying last:

1. **The WebAssembly layer.** Only the frame's sandbox and policy remain, and the worker's lack of a page.
2. **The mechanical proof of capabilities.** There are almost none left to prove: the install cuts the
   grants to storage, and the shell answers a fixed list of messages whatever the manifest says.
3. **Running on the server**: scheduled runs, the playtest in Node, the fuzz host. A graphics app is a window.
4. **Holding a pause.** Pausing works by holding back the frames the app asks for; an app that reaches for
   the browser's own function is not held. That is load on the machine, not a way out.
5. **WebGL as a surface.** The app talks to the GPU driver, as any web page the owner opens does.

The design does not rest on the model behaving. It assumes the build agent may be steered by text it read and
write a hostile app on purpose, and asks what such an app can do: load the machine, show something
unpleasant, try to exploit the browser. It holds no data to send.

## Not done

- **Building one.** No template, no prompt, no gate, no rule for the master. The approval card does not know
  the tier.
- **Text and controls over the scene.** An app has only the canvas. A way for the OS to draw an overlay the
  app describes (as it draws a view today) is the plan, not built.
- **Sound.** A worker has no audio; the OS would have to play it.
- **Camera controls from three.js** (`OrbitControls`): not on the add-on list; it expects an element.
- **A phone.** Nothing here was run on one.

## Tests

- `host-web/e2e/graphics-app-test.mjs` (needs Chrome): the fixture app in the real shell. It draws, takes a
  press and a resize, keeps its storage across a restart, is paused and resumed, tries eight ways out against
  a listener that is first shown to record a connection, sends three messages it may not, and hangs.
- `host-web/e2e/graphics-pure-test.mjs`: the import list, that `vendor/three` holds exactly what it allows,
  the message list, which window draws.
- `orchestrator/tests/graphics-tier-test.mjs`: the capability rule and the installed manifest.

## Updating three.js

`npm pack three@<version>`, unpack it, then `node tools/vendor-three.mjs <folder>`. The tool copies the module
build, the listed add-ons and what they import, the licence and a `VERSION` file, and removes what was there.
An update changes what every graphics app runs on. To allow another add-on, add it to `ADDONS` in
`host-web/js/graphics/modules.js` and run the tool again.
