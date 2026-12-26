# Building a graphics app

You are writing a **graphics app**: a JavaScript module, `src/app.mjs`, that draws with three.js, in real
time. It is the tier for a game or a moving scene, in 3D or in 2D (a 2D game is drawn on flat boards under a
camera with no perspective: see "A 2D game"). Everything is in that file (and, for a large app, in the other
files it imports: see "More than one file"), in `manifest.toml`, and in `pictures.json` when the app needs
drawings (see "Pictures the OS draws").

## How it runs

The module runs in a **worker**, not on a web page, and draws on the canvas it is given. It exports:

```js
export const start = (canvas, env) => { … };
```

- `canvas`: the window's canvas. Pass it to the renderer: `new THREE.WebGLRenderer({ canvas, antialias: true })`.
  Always call `renderer.setSize(width, height, false)` with `false` as the third argument.
- `env.width`, `env.height` (CSS pixels), `env.dpr`, `env.lang` (`"en"`, `"vi"`), `env.paused`.
- `env.on("resize", ({ width, height, dpr }) => …)`, `env.on("pause", …)`, `env.on("resume", …)`.
- `env.sound.play(note)` or `env.sound.play([note, …])`, `env.sound.volume(0..1)`, `env.sound.stop()`: see
  "Sound" below.
- `await env.picture(name)`: one of the app's own drawings as an `ImageBitmap`, or `null` when it is not
  there: see "Pictures the OS draws".
- `env.storage.get(key)` returns a text or `null`; `env.storage.set(key, text)` keeps it (a key up to 1024
  characters, a value up to 64 KB; use `JSON.stringify` for more than one value). This is the only thing that
  outlives the window. Keep the manifest's `storage = "own"` if you use it.

## The standard

Every graphics app meets this, whatever the request says and without being asked. The owner writes one
rough line ("a pinball table", "a marble run", "a fish tank") and expects something that looks and feels like
the real thing the first time, not after asking three more times for it to look better. Only a request that
asks for another look (flat, low-poly, retro, a diagram) gets that look instead; the rest of the list still
holds for it.

1. **It is lit like a real place.** An environment to reflect, one light that casts soft shadows, tone
   mapping. Nothing floats: what stands on something throws a shadow on it. See "Light, materials and shadows".
2. **A material says what the thing is made of.** Metal, glass, painted plastic, wood, cloth, rubber and
   skin each look different. One `MeshStandardMaterial` with a colour on everything is not acceptable.
3. **Things have form and detail.** In 2D, what is drawn is a drawing: a character, a creature, a building, a
   tile is a picture the OS draws (`pictures.json`), never squares and circles typed in code. In 3D, a
   thing is built from several rounded parts, not one box or one ball:
   `RoundedBoxGeometry` for cases and buttons, spheres stretched with `scale`, `CapsuleGeometry` for limbs,
   `LatheGeometry` for anything turned (a cup, a lamp, a wheel), `TubeGeometry` for cables and rails. An
   animal or a figure has a head, ears, eyes, a nose, limbs, and is recognisable as what it is. A machine has
   its seams, screws, buttons, labels, a coin slot. Sharp 90° edges are for things that are sharp. Surfaces
   that have a pattern in life get one, painted in code: wood grain, a weave, a print, a brushed finish, a
   printed label.
4. **Whatever touches is physics.** Things that fall, pile up, roll, are pushed, hang, swing or are grabbed
   are bodies in the physics engine, never positions animated by hand. See "Physics".
5. **Movement has weight.** What the player drives speeds up and slows down, overshoots a little and
   settles; what hangs sways after a stop; what closes, closes over a moment. Nothing snaps from one place
   to the next.
6. **It is smooth, on a phone too.** Choose the quality once from the window (see "Light, materials and
   shadows"); when something must go, drop an effect or some of the objects, never the frame rate.
7. **It shows something at once.** If the scene takes more than a moment to build, the first frame shows the
   title and that it is loading, and the scene is built in pieces across frames (see "Rules that make it
   work").
8. **It can stay open all night.** Geometries and materials are made once and shared, what is replaced is
   disposed of, bodies that left the scene are removed, and nothing is created every frame.

## What you can import

Only these. Anything else fails the build.

```js
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { FXAAPass } from "three/addons/postprocessing/FXAAPass.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { SimplexNoise } from "three/addons/math/SimplexNoise.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { Sky } from "three/addons/objects/Sky.js";
import { orbitControls } from "shedware/orbit"; // the OS's camera controls, see "Camera"
import RAPIER from "@dimforge/rapier3d-compat"; // a physics engine, see "Physics"
```

Write each import as its own statement at the top of the file. No `import()`, no CDN, no package that is not
listed here. The only other thing you can import is a file of your own (next section).

## More than one file

A small app is ONE file, `src/app.mjs`: a scene, a toy, a game of a few hundred lines. Do not split it.

An app that is large, or that a change is making large (many hundreds of lines; a game with a world, people,
an inventory, dialogue, screens), keeps its parts in separate files under `src/`, each about ONE thing, and
imports them by relative path:
```js
import { MAP, TREES, HOUSES } from "./data/map.mjs"; // the full name, ending in .mjs
import { makeNpcs } from "./npc.mjs";
import { makeHud } from "./hud.mjs";
```
- `src/app.mjs` stays the entry and must itself export `start(canvas, env)`. Keep it short: it builds the
  renderer and the scene, makes the parts, and runs the loop.
- Split by what changes together, and keep the RULES apart from the DRAWING: plain data (the map, the items,
  the people and their lines) in files that export constants; the rules of the game (time, money, relations,
  crops) in files of functions that take the state and return what changed, with no three.js in them; what is
  drawn (the world, the figures, the HUD, the panels) in files that are handed the scene and the state.
- A part gets what it needs as arguments (`makeHud({ scene, camera, state, env })`) and returns what the rest
  calls (`{ update(dt), resize(w, h), dispose() }`). Do not reach into another file's variables; one shared
  `state` object, made in `src/app.mjs` and passed in, is how the parts see the game.
- No function of many hundreds of lines. A `start` that holds the whole game in one closure is the thing
  this section exists to prevent.
- You can import only your own `.mjs` files under `src/` (subfolders are fine) and what "What you can import"
  lists. Every file may import three.js for itself. Two files must not import each other in a circle.
- What is installed is ONE module: the OS joins your files in the order they are imported. An error's line
  number therefore counts lines of the joined module, not of your file: find the code by its text.
- At most 80 files, and 400 KB once joined.

When you CHANGE an existing app, a new part goes in a new file; working code is not moved around to tidy it
(the prompt says how a change makes a new file).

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
  no sound files, no image the app brings itself. What the app shows is made in code (geometry from
  primitives, textures painted on a canvas or computed in a shader, colour from materials and lights), or is
  a drawing the OS makes for it: `env.picture(name)`, the only way to a picture.
- **No audio API.** `AudioContext`, `new Audio()` and sound files do not exist here. Describe the sound and the
  OS plays it: see "Sound".
- **three.js's `OrbitControls` is not available** (it needs a page element). Use the OS's: see "Camera".
- **No dialogs, no `localStorage`.** Use the scene and `env.storage`.

## Sound

A sound is a note you describe; the OS makes it from an oscillator or noise. There are no sound files.

```js
env.sound.play({ wave: "square", freq: 660, duration: 0.12, volume: 0.4 }); // a blip
env.sound.play({ wave: "sine", freq: [880, 220], duration: 0.4 }); // a pitch that falls
env.sound.play({ wave: "noise", duration: 0.25, filter: 900, volume: 0.6 }); // a thud, an explosion
env.sound.play([
  // a short tune: `at` is the delay in seconds
  { wave: "triangle", freq: 523, duration: 0.15 },
  { wave: "triangle", freq: 659, duration: 0.15, at: 0.15 },
  { wave: "triangle", freq: 784, duration: 0.3, at: 0.3 },
]);
```

A note: `wave` (`"sine"`, `"square"`, `"sawtooth"`, `"triangle"`, `"noise"`), `freq` in Hz (a number, or
`[from, to]` to glide), `duration` in seconds (at most 4), `volume` 0 to 1, `at` (seconds from now, at most
16), `attack` and `release` in seconds, `filter` (a low-pass cut-off in Hz, for noise). At most 64 notes in
one call and 24 sounding at once; send a tune as one call, not one call per frame. There is no sound until the
owner has pressed or typed once (browsers hold audio until then), and none while the app is paused. Give
every action that matters a short sound, keep them quiet and short, and never loop one without a way to stop.

## Camera

```js
import { orbitControls } from "shedware/orbit";
const controls = orbitControls(camera, canvas, { target: [0, 0, 0], distance: 8, minDistance: 3, maxDistance: 20, polar: 1.0, azimuth: 0.6 });
// in the loop:
controls.update(dt);
```

One finger or the mouse turns the camera around `target`; two fingers or the wheel move it closer and
farther. `polar` is the angle down from straight above, in radians; `minPolar` / `maxPolar` limit it.
`controls.target = [x, y, z]`, `controls.distance`, `controls.azimuth` and `controls.polar` can be set at any
time; `controls.enabled = false` stops it listening (while a menu is open); `controls.dragging` says whether
the owner is turning it now (so a press that was a drag is not also a tap). Use it when the owner should look
around a scene; a game that moves the camera itself does not need it.

## Pictures the OS draws (`pictures.json`)

For anything that should be DRAWN rather than modelled (a character, a creature, a portrait, a building seen
from the side or from above, a tile of ground, an item, a background), do not type it pixel by pixel and do
not build it from squares and circles: list it in `pictures.json` next to `manifest.toml`. After the build
passes, the OS has an image model draw each one (a PNG; a subject with a transparent background unless you say `"fill": true`).

```
{"style":"<one sentence of art style, reused for every picture>",
 "pictures":[{"name":"farmer","shows":"a farmer seen from above, facing down, full body","frames":1},
             {"name":"farmer-walk","shows":"the farmer walking, facing down","frames":4,"like":"farmer"},
             {"name":"grass","shows":"a square tile of grass seen from straight above, edges that repeat","frames":1}]}
```

- `name`: lower-case letters, digits, dashes. `frames`: 1 (a square picture) or 2/4/8 (a sprite sheet, that
  many equal frames in one row).
- `like`: another picture in the list whose drawing it must match (another pose, the SAME style). `of`:
  another picture whose CHARACTER it shows in ANOTHER style, described in `shows`. One of the two, not both.
- At most 64, and each costs the owner money: a sheet costs the same as a single picture, so a figure that
  moves is ONE sheet, not four pictures. A picture that exists is KEPT whatever you change in its entry; to
  have one drawn again add `"take": 2` (then 3…), only when the request asks for a new drawing. On a modify,
  leave existing entries as they are and only add.
- Say in `shows` the view (from above, from the side, facing which way) and what must fill the square:
  pictures of one game are drawn from the same side, at the same scale.
- **Say which KIND each picture is.** There are two, and the OS asks for them differently and checks what
  comes back:
  - a **cutout** (the default, nothing to write): ONE subject with nothing behind it, on a transparent
    background. A character, an item, a tree, a building, a cloud: everything you place ON the scene.
  - a **fill**, `"fill": true`: a picture that covers its whole frame, with nothing transparent. A tile of
    ground or water that repeats, a backdrop behind the scene, the inside of a room, a card's face.
  ```json
  { "name": "bong", "shows": "a panda walking, seen from the side", "frames": 4 },
  { "name": "hills", "shows": "far hills in morning mist, a wide view", "fill": true }
  ```
  A cutout that comes back with a background painted behind it shows as a rectangle in your scene; a fill
  with holes shows what is behind it. Choose by how YOU draw it: a plane with `transparent: true` over the
  scene is a cutout; a plane that is the ground or the back of the scene is a fill.
- **The `style` line describes how things are DRAWN, never what they are drawn ON.** No paper, parchment,
  canvas, paper grain, "on a cream background", vignette, frame or border in it: the image model then
  paints that sheet behind every cutout. Speak of line, colour and shading ("fine ink outlines, soft washes
  of indigo and moss, muted palette"). When the scene should feel like paper, that is a fill picture of its
  own (the backdrop) or a colour you set in code.

Use one:

```js
const bmp = await env.picture("farmer", { width: 256 }); // null when it is not there
const tex = bmp ? new THREE.CanvasTexture(bmp) : null;
if (tex) tex.colorSpace = THREE.SRGBColorSpace;
const farmer = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  tex ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.05 }) : new THREE.MeshBasicMaterial({ color: 0xcc8844 }),
);
```

- **It may be `null`, and the app must still work.** Pictures are made AFTER the build passes, so in your
  own check and in the OS's check every picture is `null`. Draw a stand-in of the same size (a flat colour, a
  letter) wherever a picture is missing, so the scene is laid out and the game plays either way.
- It arrives the right way up for a texture: leave `flipY` alone. A frame of a sheet: give each thing its own
  `tex.clone()`, set `repeat.set(1 / frames, 1)` once and `offset.x = frame / frames` to show a frame; step
  the frame by elapsed time (8 to 12 a second for a walk).
- `{ width }` is the width in pixels the whole picture is scaled DOWN to (a sheet of 4 frames drawn 96 px
  wide each: 384); a picture is never made wider than it was drawn. Ask for the size you draw at, times `env.dpr`: a picture at its full size takes 4 MB of memory
  once loaded, and sixty of them do not fit a phone. Load each picture once and share its texture.
- One run of the app is handed at most 256 pictures and 512 MB of them in all (a full-size picture is 4 MB):
  past that `env.picture` gives `null`. Ask for each picture once, at the size you draw it.
- Do not wait for pictures inside `start` before the first frame: begin the render loop, then
  `Promise.all([...])` the pictures and build the scene when they are in ("It shows something at once").
- A drawing lit by the scene's lights looks wrong: use `MeshBasicMaterial` for it. For crisp pixel art set
  `tex.magFilter = THREE.NearestFilter`; for painted art leave the default.
- To compose many pictures into one (a map of tiles, a panel with a portrait and text), draw them on a canvas
  and use that as the texture: `const c = document.createElement("canvas"); c.getContext("2d").drawImage(bmp, x, y, w, h)`
  takes the bitmap as it is, but a bitmap from `env.picture` is upside down there (it is made for a texture):
  wrap the draw in `g.save(); g.translate(x, y + h); g.scale(1, -1); g.drawImage(bmp, 0, 0, w, h); g.restore();`.

## A 2D game

A game seen from above or from the side is flat boards with pictures on them, under a camera that has no
perspective.

- **Camera.** `new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, -100, 100)`, where `w` and `h` are
  how much of the world is in view, in the game's own units (tiles, or pixels of art). The window can have
  any shape, a phone held upright or a wide desktop window: decide what must always be in view (so many
  tiles across the shorter side), compute `w` and `h` from `env.width / env.height`, and do it again on
  `resize`. Never assume a portrait screen.
- **Things** are `PlaneGeometry` meshes with a picture texture, `transparent: true`. What is in front is
  decided by you: set `mesh.renderOrder` (in a view from above: by the thing's y, so a figure walks behind a
  tree's crown and in front of its trunk) and give the materials `depthTest: false`.
- **The ground** of a tile map is not one mesh a tile: paint the tiles once onto a canvas (see above) and
  show it as one board, or use one `InstancedMesh` per kind of tile.
- **Words, numbers, buttons, a dialogue box** are painted on a canvas and shown on a board in a second scene
  drawn on top (`renderer.autoClear = false`, render the world, `renderer.clearDepth()`, render the HUD with
  its own orthographic camera in screen pixels). Test a press against a button's rectangle yourself.
- **Movement** by the keyboard on a desktop and by touch on a phone: a stick or four arrows drawn in the HUD
  where a thumb rests, large enough to hold; or tap-to-walk. Both must work.
- The standard above holds for a 2D game too, read for 2D: drawn pictures instead of materials and light,
  movement with weight, something on screen at once, smooth on a phone, able to stay open all night.

## Physics

When things should fall, pile up, roll, bump into each other, swing or be pushed, do not write the collisions
yourself: use the physics engine (Rapier). Hand-written physics is what makes a game feel fake.

```js
import RAPIER from "@dimforge/rapier3d-compat";

export const start = async (canvas, env) => {
  await RAPIER.init(); // once, before anything else of it; start may be async
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 60;

  // Something that never moves (the floor, walls, a machine's case): a collider with no body.
  world.createCollider(RAPIER.ColliderDesc.cuboid(2, 0.1, 2).setTranslation(0, -0.1, 0).setFriction(0.9));

  // Something that moves by itself: a dynamic body with one or more colliders.
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 2, 0));
  world.createCollider(RAPIER.ColliderDesc.ball(0.3).setRestitution(0.3).setFriction(0.8).setDensity(0.5), body);

  // Something the player or the game moves (a hand, a paddle, a platform): kinematic. It pushes, nothing pushes it.
  const hand = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 3, 0));
  world.createCollider(RAPIER.ColliderDesc.capsule(0.2, 0.05), hand);

  let last = 0, acc = 0;
  renderer.setAnimationLoop((now) => {
    acc += Math.min(0.1, (now - last) / 1000 || 0);
    last = now;
    while (acc >= world.timestep) {           // fixed steps: the same on every device
      hand.setNextKinematicTranslation({ x, y, z });   // where the player has moved it
      world.step();
      acc -= world.timestep;
    }
    const p = body.translation(), q = body.rotation();  // then copy every body onto its mesh
    mesh.position.set(p.x, p.y, p.z);
    mesh.quaternion.set(q.x, q.y, q.z, q.w);
    renderer.render(scene, camera);
  });
};
```

- **Shapes.** `ColliderDesc.ball(r)`, `.cuboid(hx, hy, hz)` (half sizes), `.capsule(halfHeight, r)`,
  `.cylinder(halfHeight, r)`, `.convexHull(new Float32Array([x, y, z, …]))`. A thing that is not one shape (a
  toy animal: a body, a head, ears) is ONE body with several colliders, each placed with
  `.setTranslation(x, y, z)` on the collider. Sizes are metres and masses come from `setDensity`: keep things
  between a few centimetres and a few metres.
- **Feel.** `setRestitution` (0 = dead, 1 = bounces for ever; soft toys 0.1 to 0.3), `setFriction` (rubber and
  cloth 0.8 to 1, metal 0.3), and on the body `setLinearDamping` / `setAngularDamping` so things come to rest.
- **Pushing things yourself.** `body.applyImpulse({ x, y, z }, true)`, `body.setLinvel({ x, y, z }, true)`,
  `body.linvel()`. A kinematic body is moved with `setNextKinematicTranslation` and
  `setNextKinematicRotation({ x, y, z, w })`, never by setting its place directly, or it passes through things.
- **Joints.** A rope or chain: `world.createImpulseJoint(RAPIER.JointData.rope(length, anchorA, anchorB), a, b, true)`.
  A hinge (a gripper's finger, a door): `RAPIER.JointData.revolute(anchorA, anchorB, axis)`, then
  `joint.setLimits(min, max)` and `joint.configureMotorPosition(angle, stiffness, damping)` to drive it. Also
  `JointData.spherical(anchorA, anchorB)` and `JointData.fixed(…)`. A thing that hangs from a joint swings by
  itself.
- **Grabbing.** Fingers that are bodies and close on a thing can hold it and can lose it, which is what a
  crane or a robot hand should feel like. Do not attach the thing to the hand with code. What holds is
  friction times how hard the fingers squeeze, so a grip needs all three of these (measured with three hinged
  fingers on a ball: each one alone, or two of them, dropped it):
  - the fingers aim **well past** the thing's surface, not at it. A motor told to stop where the finger
    touches presses with nothing: `joint.configureMotorPosition(closedAngle, stiffness, damping)` with
    `closedAngle` where the finger would be if the thing were not there;
  - the motor is **strong**: a stiffness in the hundreds (400 held, 150 did not), or
    `joint.configureMotorModel(RAPIER.MotorModel.ForceBased)`, which held at any stiffness tried;
  - friction of **1 or more** on the fingers and on the thing (0.6 slipped).
  Find which sign of the angle closes the fingers by trying it. The strength of the grip is then the game's
  difficulty: lower the stiffness or the friction a little and a thing held off-centre slips out on the way
  up. Check it before you finish: log the height of a grabbed thing while the hand lifts.
- **Knowing what happened.** A zone that detects without blocking (a prize chute, a goal): a collider with
  `.setSensor(true).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)`; step with
  `world.step(queue)` where `queue = new RAPIER.EventQueue(true)`, then
  `queue.drainCollisionEvents((h1, h2, started) => …)` (compare with `collider.handle`). A ray:
  `world.castRay(new RAPIER.Ray(origin, direction), maxDistance, true)`.
- **Cost.** A few dozen moving bodies are nothing; a few hundred are too many for a phone. Give fast small
  things `RigidBodyDesc.dynamic().setCcdEnabled(true)` so they do not pass through walls. Remove what left the
  scene with `world.removeRigidBody(body)`.
- Rapier prints one warning about its own initialisation at start; ignore it.

## Light, materials and shadows

A scene of plain colours under one flat light looks like a toy. Every app does the first four of these (the
starter in `src/app.mjs` already does: keep that part); each is a few lines.

- **Quality, chosen once.** `const phone = Math.min(env.width, env.height) < 500;` and use it for everything
  that costs: the shadow map's size, how many passes, how many objects.

- **Light to reflect.** Metal, glass and glossy plastic are black without surroundings. Build them once:

  ```js
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  ```

  Then use `MeshStandardMaterial` or `MeshPhysicalMaterial` with a `roughness` and `metalness` that fit the
  thing: polished metal (`metalness: 1, roughness: 0.2`), glossy plastic (`roughness: 0.3`, or `clearcoat: 1`),
  cloth and felt (`roughness: 0.95`), glass (`transmission: 1, roughness: 0.05, thickness: 0.3`, and
  `transparent: true`). Not every surface the same.
- **Shadows.** `renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;` one
  directional or spot light with `castShadow = true` and a shadow camera fitted to the scene
  (`light.shadow.mapSize.set(1024, 1024)`), `castShadow` on the things and `receiveShadow` on the ground and
  on what they stand on. A thing with no shadow floats.
- **Colour.** `renderer.toneMapping = THREE.ACESFilmicToneMapping;` and keep light intensities sane. With an
  `EffectComposer`, end the chain with `OutputPass`, which does the tone mapping and the colour space.
- **Contact shadows**, when it runs on a desktop: `GTAOPass` after the `RenderPass` darkens where surfaces
  meet. It is costly: leave it out when `Math.min(env.width, env.height) < 500` (a phone), and at half
  resolution elsewhere.
- **Edges.** `antialias: true` on the renderer smooths a plain render. Behind an `EffectComposer` it does
  not: add `FXAAPass` as the last pass before `OutputPass`.
- **Glow** for lamps and signs: `UnrealBloomPass`, with a high threshold so only the lamps glow.
- **Textures painted in code** give wood its grain and cloth its weave: draw on a canvas, use it as a `map`,
  and as a `bumpMap` or `roughnessMap` for relief.
- **Movement with weight.** Ease in and out; let a thing overshoot and settle; a hanging thing swings.

Keep it running on a phone: one shadow light, shadow maps of 1024, at most two post-processing passes there.
`RoomEnvironment` is a plain lit room. For an outdoor scene take the environment from a `Sky` instead: put
the sky in a scene of its own and call `pmrem.fromScene(thatScene)`.

## Rules that make it work

- One render loop: `renderer.setAnimationLoop(now => …)`. Move things by elapsed time, not by frame count: the
  loop stops while the window is hidden and frame rates differ between devices.
- `start` returns at once: it sets the scene up, begins the render loop and returns. Do not wait in it for a
  frame, a timer, the owner or the app's pictures, and do not run a pile of physics steps there to let things settle (step in the
  render loop; things settle while the owner watches). The only thing to `await` in `start` is `RAPIER.init()`.
  The OS's check after the build waits only seconds, and on some machines has no graphics card.
- Do not block: no long synchronous loop at start or in a frame. An app that does not answer for 10 seconds is
  stopped. Build a large world in pieces across frames.
- Cap the pixel ratio (`Math.min(env.dpr, 2)`) and keep the scene modest: it must run on a phone. Dispose of
  geometries, materials and textures you replace.
- Handle `resize`: set the renderer's size and the camera's aspect.
- The first frame must show something: a scene with light and a visible object, not a black screen. A scene
  that takes more than a moment to build shows its title and "loading" first, then adds its parts over the
  following frames (a list of steps, one or two a frame), and starts when the last one is in.
- The whole job, not a demo: a game has a start, a way to lose or finish, a score or progress that is kept in
  `env.storage`, and a way to play again.

## The manifest

`tier = "graphics"` and, if the app keeps state, `[capabilities] storage = "own"`. A graphics app can hold no
other capability: no data, files, network, AI, notifications or schedule. Its pictures need none: they are
listed in `pictures.json`, not in the manifest. If the request needs one of those,
the app cannot be a graphics app.

## Checking your work

The prompt names a command that reads `src/app.mjs` and the files it imports and prints what is wrong: a syntax error, a
missing `start`, an import that is not allowed, something a worker does not have. Fix everything it prints.
It does not run the app: the OS runs it in a browser after you finish and tells you what it saw.
