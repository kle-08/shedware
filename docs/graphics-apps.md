# Graphics apps: three.js in a worker

Status (2026-12-22): the shell runs a graphics app, the master can ask for one (`"surface":"graphics"`), and
the build makes, checks and installs it. This page says what the tier is, what was measured, how one is
built, and what is not done.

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
| `host-web/js/graphics/pictures.js`, `models.js` | How many pictures and models a run is handed, and how large |
| `host-web/js/graphics/running.js` | One graphics app draws at a time |
| `host-web/js/graphics/sound.js` | Plays, on the frame's page, the notes an app describes |
| `host-web/js/graphics/orbit.js` | Camera controls an app may import as `shedware/orbit` |
| `host-web/js/graphics/model.js` | Reads a model the app was handed; an app may import it as `shedware/model` |
| `host-web/js/bridge-guard.js` `graphicsRefusal` | The messages a graphics frame may send |
| `host-web/vendor/three/` | The part of three.js an app may import, written by `tools/vendor-three.mjs` |
| `host-web/vendor/rapier/` | The physics engine an app may import, written by `tools/vendor-lib.mjs` |
| `orchestrator/build/graphics-tier.ts` | The tier's rule on the server: `graphicsCaps` |
| `orchestrator/build/graphics-check.ts`, `graphics-build.ts` | The build's checks and steps for the tier |
| `template/graphics-template/` | What a build starts from, with the agent's instructions |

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
- `env.sound.play(notes)`, `env.sound.volume(v)`, `env.sound.stop()`: see "Sound".
- `await env.picture(name, { width })`: one of the app's own pictures as an `ImageBitmap`, or `null`: see
  "Pictures".
- `await env.model(name)`: one of the models that came with the app as an `ArrayBuffer`, or `null`: see
  "Models".

The add-ons are post-processing (a composer, bloom, contact shadows with `GTAOPass`, edge smoothing with
`FXAAPass`, the output pass), `RoomEnvironment` (a lit room for metal and glass to reflect), noise, geometry
helpers, a sky, and `GLTFLoader` with `SkeletonUtils` (to read a model the app was handed, which an app does
through `shedware/model`, and to copy one that has a skeleton). The template's `CLAUDE.md` tells the build agent how to use them: reflections, shadows,
tone mapping, materials that differ, and what to leave out on a phone.

**The standard.** How a graphics app looks and feels is not left to the request. The template's `CLAUDE.md`
opens with eight points every new app meets without being asked (lit like a real place, a material for what
each thing is made of, things built from several rounded parts, the physics engine for whatever touches, movement with weight, smooth on a phone, something on screen at
once, able to stay open all night), the build prompt of a new app names them, and the starter the agent
begins from already has the first of them. It came from one app (2026-12-24): a 3D game with physical interactions was a toy until two further requests spelled these points out. Where the camera stands is not among them: it depends on the app, and the request says
it when it matters. The part about a grip that holds was measured in the engine (three hinged fingers on a
ball: a motor aimed past the surface, a stiffness of 400 or a force-based motor, and friction 1 held it;
without any one of them it was dropped). Not measured: whether a build from one rough line now reaches that
level. No build has been run with this text.

An app may also import **a physics engine**, `@dimforge/rapier3d-compat` (Rapier 0.21.0): rigid bodies,
colliders, joints, sensors. It is one file under `host-web/vendor/rapier/`, with its WebAssembly carried
inside it, so nothing is fetched; it runs in the worker as part of the app, and the frame's policy already
allows WebAssembly (`wasm-unsafe-eval`, as for every app). `LIBRARIES` in `modules.js` is the list of such
libraries; `tools/vendor-lib.mjs` copies one in. Measured in the build's browser (software rendering): the
engine was ready 45 ms after the app started, and twenty balls in a box with a block pushing them ran at 44
to 55 frames a second (`host-web/e2e/graphics-physics-test.mjs`).

Besides three.js and the listed add-ons, an app may import `shedware/orbit`: camera controls that do what
three.js's `OrbitControls` does, from the pointer and wheel events a worker gets (`OrbitControls` itself
expects a page element). It runs in the worker as part of the app.

**Pictures.** A graphics app can draw with pictures the OS makes for it: the build agent lists them in
`pictures.json` and the image model draws them after the build passes, as for a view app (`docs/graphics.md`).
The worker can load nothing, so it asks: `env.picture(name)` posts `gfx-picture` to the frame's page, which
relays it to the shell; the shell asks the orchestrator for that picture of that app, reads the PNG and makes
an `ImageBitmap` (turned over and with colour not multiplied by alpha, which is what a WebGL texture needs;
scaled down when the app says how wide it draws it, never up), and the bitmap is transferred to the worker.
What a run can ask of the shell is bounded: the worker sends four requests at a time and holds the rest, so
none is dropped; the page lets eight be out at once and 256 in a run; the shell reads one at a time and hands
over at most 512 MB of decoded pixels in a run (`js/graphics/pictures.js`). A picture that is not read within
15 seconds is given up, and after one that could not be read at all the next are answered "none" at once for
30 seconds, so an app with forty pictures does not wait forty times for an orchestrator that is not there. A picture that
is not there is `null`: in the build's check and in the agent's own run every picture is, since they are made
afterwards, so an app is told to draw a stand-in and work either way. With pictures, the tier is also the
one for a 2D game: flat boards under an orthographic camera, which fill a window of any shape. The master
chooses `"graphics"` for any real game, 2D or 3D; `"canvas"` (plain shapes, no pictures, one fixed shape)
is left for small toys.

**Models.** A graphics app can show 3D models made elsewhere: binary glTF files (`.glb`) in the `models/`
folder of its installed bundle. They are listed in the bundle's signed `SHA256SUMS` like its code, and like
its code they are not hashed again by the shell when they are read (`docs/app-runtime.md`). The path is the
one a picture takes: `env.model(name)` posts `gfx-model` to the frame's page, which relays it to the shell;
the shell reads `models/<name>.glb` of that app and the bytes are transferred to the worker. The app reads
them there with `readModel(bytes)` from `shedware/model` and gets a scene and its animations; the shell looks
at the twelve bytes of the file's header and nothing else. A model that is not there is `null`.

`readModel` is three.js's `GLTFLoader` with one thing set. The loader chooses how to read the pictures inside
a file from the browser's name, and for a Safari it takes to be older than 17 (which is how every browser on
an iPhone but Safari names itself) and an old Firefox it uses an image element, which a worker has not: the
model came out with no picture. `readModel` makes it read them as bitmaps always. It does that by making a
blob of each, naming it with an address and fetching that address, and the frame's policy refuses every
fetch; so the worker's `fetch` answers the address of a blob the app's own code made and passes any other
address to the browser's own, which refuses it as before.

Bounds (`js/graphics/models.js`): the worker sends two requests at a time and 64 in a run; the page lets four
be out at once, and answers a request the shell would refuse itself; the shell reads one file at a time,
hands over no file past 16 MB, and stops handing files over once 128 MB were read for the run. A request that
has no answer in 15 seconds is given up and the next ones are not tried for 30 seconds; a file that was
answered has 60 seconds to arrive, and one that is missing or stops half way turns no other away.

**What these bounds are not** (found by review, 2027-01-01):

- They bound what the shell's page holds and hands over, not what is fetched. The page reads a body piece by
  piece and gives it up at the limit (the OS's web server does not say how long a file is), but the service
  worker keeps a copy of every answer of an app's folder and reads that copy to its end: with it active, a
  file of 200 MB was fetched whole and kept in the cache, and stopping the request from the page did not
  prevent it. The limit on a model's size therefore belongs where a model is put into a bundle, and that
  step does not exist yet.
- The bytes of a file that broke off before its end are not counted toward the 128 MB.
- A request answered "none" because the server had not answered still counts toward the worker's and the
  page's 64 for the run: a game whose first forty requests met a server that was down is handed 24 later.

Not read: files compressed with Draco or meshopt and pictures in KTX2 (their decoders are not shipped), and a
file that keeps a buffer or a picture outside itself or as a `data:` address (a `.glb` holds them inside).
Not tried: a phone. The test under an iPhone browser's name runs in desktop Chrome.
**No build puts a model into a bundle yet** (issue #205), the build agent is not told of any of this, and
there is no list of models to choose from. Nothing refuses an app that imports `shedware/model` all the same
(the build's check turns away the word `GLTFLoader`, which such an app does not contain): it would build, and
`env.model` would answer `null`.

**Sound.** A worker has no audio. The app describes notes (a wave or noise, a pitch or a glide between two, a
length, a volume, a delay) and posts them to the frame's page, where `sound.js` plays them with WebAudio. The
request never reaches the shell. Nothing is loaded: there are no sound files. The page bounds it: 30 requests
a second, 64 notes a request, 24 notes sounding at once, 4 seconds a note, 16 seconds ahead, and half of full
scale for the whole app. Audio starts at the owner's first press, tap or key, as browsers require (for a finger: when it is lifted), and stops while
the app is paused.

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
wait; a hidden or minimised one waits too. The shell says which when an app opens (with the frame's load
message), on every change of the window in front, and once more when the app reports that it started: the
frame takes no message between its load and the start of its page, and a pause sent then was lost, so an app
restored behind another one drew all the same (two graphics apps running at once: issue #86). To see on a
device what each one draws, open the shell with `#gfxdebug` in its address: a small box lists every open
graphics app with its frames a second, and the ones that wait must read 0.

## Building one

The master chooses the surface of a new app; `"graphics"` is for a 3D scene or game. The language is then
decided by code, as for every app (`build/spec.ts`): tier `graphics`, template `template/graphics-template`,
its own storage and nothing else. A change to a graphics app, and a repair after an error it reported, are
built as a graphics app again (the stored capabilities carry `runtime: "graphics"`, and the manifest says the
tier).

The build agent works as for a JavaScript app: in the cage, with `Read`, `Write`, `Edit` and `node`, on
`src/app.mjs` and `manifest.toml`. Its prompt is `prompts/build/graphics.ts`; the API and the rules of the
tier are in the template's `CLAUDE.md`. It checks its own work with `node orchestrator/graphics-try.mjs`,
which reads the module and runs nothing.

**One file or several.** A small app is `src/app.mjs` alone. A large one keeps its parts in other `.mjs`
files under `src/` and imports them by relative path (data, the rules of the game, what is drawn: the
template's `CLAUDE.md`, "More than one file"). What is installed is still one module: the build joins the
files (`build/graphics-source.ts`, the join a view app has in `build/js-source.ts`), everything below is
done on the joined text, and the shell loads one `app.mjs` as before, so no file of an app can stay out of
a check. An app whose entry imports none of its own files is checked and installed byte for byte, as every
app built before this was. An app may import only its own files and what the table of imports allows; at
most 80 files, 400 KB once joined. Every file is stored with the version, seeded into the worktree of a
change and kept in the app's history. A change is made with `Read` and `Edit` only (it cannot write a whole
file, so that it cannot replace working code with a rewrite); it adds a file with
`node orchestrator/graphics-new-file.mjs src/<name>.mjs`, which makes a new file of one line and never
touches one that exists. An error at run time names a line of the joined module, not of a source file.

A graphics app is not compiled. The four steps of `build/toolchain.ts` do this for it (`build/graphics-build.ts`):

| Step | For a component | For a graphics app |
|---|---|---|
| build | compile to a component | `graphicsSourceProblems` (`build/graphics-check.ts`): the module parses, exports `start`, imports only `three` and the listed add-ons, has no `import()`, is under 400 KB, and does not lean on what a worker lacks (a page, a loader, audio, the network). The parser's list of imports must equal the list the shell's pattern finds |
| imports ⊆ capabilities | the component's imports | `refusedGraphicsCaps`: any capability but `storage = "own"` fails the build, and the agent is told to remove it |
| transpile | jco | the module (the app's files joined, when it has several) is written as `web/app.mjs`, from the text that was checked |
| fuzz | the test host presses random input | the app is **run once in headless Chrome** through the shell's own launcher (`host-web/e2e/graphics-render.mjs`): it must start, raise no error, and show more than one flat colour. What it logged and threw goes back to the agent |

The kind of an app is fixed when it is created. The build agent may edit `manifest.toml`, so every round
compares the manifest's tier with the spec and refuses to build when they differ (`kindChange`): a graphics
app cannot be turned into a view app that asks for the network, nor a view app into one that runs its own code.

The diff-scope check, the no-change guard, the manifest checks and the pictures step are the same as for
every app. The Node playtest, the design review and the checks after publishing (widget fit, the functional
probe, the flow check) are skipped: they press and read a view, and a graphics app has none.

The run in a browser draws with the machine's graphics card when it has one, and with Chrome's software
renderer when it has none or `PAI_GRAPHICS_CHECK_GPU=off`; the report names what drew. The card matters: in
software one frame of a scene with shadows and reflections takes a second or more, so an app that is fine in
the owner's window can fail to start in the time the check waits. Measured on one desktop (Linux, an Intel
card, 2026-12-24) with one such app: 49 to 56 frames a second on the card after eight seconds of loading, 0
to 3 in software. Chrome is started with `--use-angle=gl-egl`,
the one way found that reaches the card from a process with no display; not tried on another card, on macOS
or in a container. The run says whether the app starts and draws, not whether it is smooth or correct: a game
whose rules are wrong passes. When no browser can be started on the machine the build goes on, and the log
says the app was not run.

A new graphics app needs the owner's signature like every new app. The approval card adds a line that it runs
its own code and cannot read the owner's data, files or the network.

## What was measured (2026-12-24)

One desktop: Linux, an Intel card (Alder Lake GT2, Mesa), Google Chrome 150 headless, started by
`host-web/e2e/graphics-render.mjs` as the build starts it. Nothing here was run on another card, on macOS, in
a container or on a phone.

**Which way of starting Chrome reaches the card.** The name is what WebGL reports as its renderer.

| Chrome started with | From a desktop session | From a process with no display |
|---|---|---|
| nothing | software (SwiftShader) | software |
| `--use-angle=swiftshader` (the check until now) | software | software |
| `--use-angle=gl` | the Intel card (OpenGL ES 3.2) | software; with only `DISPLAY` set, no WebGL 2 at all |
| `--use-angle=gl-egl` (the check now) | the Intel card (OpenGL ES 3.2) | the Intel card |
| `--use-angle=vulkan --enable-features=Vulkan` | the Intel card (Vulkan 1.4) | the Intel card |

The orchestrator runs as a service, so the second column is the one that counts.

**Frames a second**, as each app reports them every two seconds, in a 900 by 600 window.

| App | On the card | In software |
|---|---|---|
| A 3D game with physical interactions, built by the build agent: a few dozen physics bodies, shadows, reflections | 2, 0, 2, 6 while it loads (eight seconds), then 49 to 56 | 0 to 3 for the whole 25 seconds; after 6 seconds only its loading screen was drawn |
| The starter (`template/graphics-template/src/app.mjs`) | 39, then 60 | 1, then 6 |
| The physics fixture (20 balls in a box, no shadows) | not run | 39, then 50 |

That game, open in a browser tab for a night, stood at about 250 MB: read by the owner in the
browser, not by a tool.

**A model read in the worker** (2026-12-31, the same desktop, on the card). One character of a free pack
(KayKit Adventurers, `Knight.glb`: 3.66 MB, 15 meshes of which 6 have a skeleton, 6,952 triangles, one picture
of 1024 by 1024, 76 animations) put in a test app's `models/` folder: the bytes reached the worker 45 ms
after they were asked for, the loader read them in 93 ms, and two copies, each playing its own animation, drew
at 55 to 60 frames a second. Without the worker's answer to a blob's address the loader logged "Couldn't load
texture" and the model was drawn with no picture. Not measured: a phone, many models at once, memory.

**A grip that holds** (the engine alone, in Node, 60 steps a second). A hand with three fingers on hinges is
lowered over a ball of 0.2 m, the fingers close, the hand rises one metre in three seconds and waits two.
"Held": the ball rose with it.

| Motor aims at | Motor | Friction | Result |
|---|---|---|---|
| 0.9 rad, well past the surface | stiffness 400 | 1 | held |
| 0.9 rad | stiffness 150 | 1 | dropped |
| 0.9 rad | stiffness 40 | 1 | dropped |
| 0.9 rad | stiffness 400, fingers ten times as heavy | 1 | held |
| 0.9 rad | stiffness 40, fingers ten times as heavy | 1 | dropped |
| 0.9 rad | force-based, stiffness 0.05, 0.5 and 5 | 1 | held, all three |
| 0.9 rad | stiffness 400 | 0.6 | dropped |
| 0.9 rad | stiffness 400 | 0.3 | dropped |
| 0.45 rad, barely past the surface | stiffness 400 | 1 | dropped |
| 0.3 rad, the surface | stiffness 400 | 1 | dropped |

Fingers that are moved by code instead (kinematic bodies) held the ball when they stopped 2 cm inside its
surface, at friction 1 and at 0.3 alike, and did not when they stopped at the surface. Lower friction did not
loosen that grip, so the guide tells the build agent to use hinged fingers with a motor, where it does.

## What it gives up

Against an app of today, most worrying last:

1. **The WebAssembly layer.** Only the frame's sandbox and policy remain, and the worker's lack of a page.
2. **The mechanical proof of capabilities.** There are almost none left to prove: the install cuts the
   grants to storage, and the shell answers a fixed list of messages whatever the manifest says (the two
   that give the app something back are a picture of its own and a model file of its own, by name).
3. **Running on the server**: scheduled runs, the playtest in Node, the fuzz host. A graphics app is a window.
4. **Holding a pause.** Pausing works by holding back the frames the app asks for; an app that reaches for
   the browser's own function is not held. That is load on the machine, not a way out.
5. **WebGL as a surface.** The app talks to the GPU driver, as any web page the owner opens does.

The design does not rest on the model behaving. It assumes the build agent may be steered by text it read and
write a hostile app on purpose, and asks what such an app can do: load the machine, show something
unpleasant, try to exploit the browser. It holds no data to send.

## Not done

- **Text and controls over the scene.** An app has only the canvas, so it draws its own (the first app the
  build agent made drew a menu, a timer and a score this way). A way for the OS to draw an overlay the app
  describes, with real text and inputs, would need a new kind of message out of the frame; not built.
- **Sound from a file, and music longer than a few notes.** Only what oscillators and noise can make.
- **Models in a build.** The shell can hand an app the model files of its own bundle (see "Models"), but no
  build step puts one there, the build agent is not told of them, and there is no collection to pick from
  (issue #205). No picture from the owner's files.
- **A check of the app with its pictures.** The build runs the app before the pictures are made; nothing
  looks at it afterwards with them in place.
- **A check that the app is right.** The build sees that it starts and draws. Nothing plays it.
- **Importing one from a folder** (`docs/import-app.md`): an import accepts a JavaScript view app only.
- **A phone.** Nothing here was run on one.

## Tests

- `host-web/e2e/graphics-app-test.mjs` (needs Chrome): the fixture app in the real shell. It draws, takes a
  press and a resize, keeps its storage across a restart, is paused and resumed, tries eight ways out against
  a listener that is first shown to record a connection, sends three messages it may not, and hangs.
- `host-web/e2e/graphics-picture-test.mjs` (needs Chrome): an app draws with a picture of its own, the right
  way up, scaled when asked; without pictures it still starts; which requests for a picture are refused.
- `host-web/e2e/graphics-model-test.mjs` (needs Chrome): an app reads a model that came with it (the mesh, the
  picture inside the file, the animation, a second copy) and draws it; which files and which requests are
  refused; without models it still starts.
- `host-web/e2e/graphics-pure-test.mjs`: the import list, that `vendor/three` holds exactly what it allows,
  the message list, which window draws.
- `orchestrator/tests/graphics-tier-test.mjs`: the capability rule and the installed manifest.
- `orchestrator/tests/graphics-build-test.mjs` (local set, needs Chrome): builds with a stand-in agent. The
  template builds; an app that asks for the network, imports what is not listed, draws nothing or throws at
  start is refused; a change and a repair stay graphics builds.

## Updating three.js

`npm pack three@<version>`, unpack it, then `node tools/vendor-three.mjs <folder>`. The tool copies the module
build, the listed add-ons and what they import, the licence and a `VERSION` file, and removes what was there.
An update changes what every graphics app runs on. To allow another add-on, add it to `ADDONS` in
`host-web/js/graphics/modules.js` and run the tool again.

A library that is not part of three.js (the physics engine) is updated the same way: change its version in
`LIBRARIES`, `npm pack <its package>@<version>`, unpack it, then
`node tools/vendor-lib.mjs <the name an app imports> <folder>`.
