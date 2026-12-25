// The build agent's prompt for a graphics app (docs/graphics-apps.md): one JavaScript module, src/app.mjs,
// that draws with three.js in a worker. The API and the rules of the tier are in the template's CLAUDE.md,
// which is in the worktree; this prompt carries the request and what the OS will check.
import { join } from "node:path";
import { REPO } from "../../config/paths.ts";
import { styleBlock } from "../../master/owner-style.mjs";
import { DEVLOG_INSTRUCTION, iconPart, stripMarker, uiLanguageRule } from "./blocks.ts";

export const GRAPHICS_TRY = join(REPO, "orchestrator", "graphics-try.mjs");

/** Appended to every prompt and fix round of a graphics build, in place of the self-test of the other tiers. */
export const GRAPHICS_SELF_TEST = [
  ``,
  `CHECK IT BEFORE YOU FINISH (required). From this directory:`,
  `  node ${GRAPHICS_TRY}`,
  `reads src/app.mjs and prints what is wrong with it: a syntax error, a missing start, an import that is not`,
  `allowed, something a worker does not have. Fix everything it prints and run it again until it prints OK.`,
  `It does NOT run the app. After you finish, the OS runs the app in a browser and, if it does not start or the`,
  `screen stays blank, sends you what it saw. It is a tool only: do not copy or modify it, and do not create`,
  `test files here.`,
].join("\n");

const graphicsPrompt = (spec: any): string =>
  [
    `The API, what you may import and the rules of this kind of app are in CLAUDE.md in THIS directory: read it`,
    `first. Everything you need is in this directory: do NOT read the OS source, run git, or look outside this`,
    `worktree.`,
    ``,
    spec.isModify
      ? `MODIFY an EXISTING graphics app in THIS directory. src/app.mjs and manifest.toml hold its WORKING code.`
      : `Build a complete graphics app in THIS directory: a game or a moving scene, 2D or 3D, drawn with three.js. BUILD EXACTLY THIS`,
    spec.isModify
      ? `READ src/app.mjs FIRST, then make the SMALLEST change that satisfies:`
      : `request (do not reinterpret it or substitute your own idea):`,
    `"${stripMarker(spec.brief) || spec.title}".`,
    ``,
    spec.isModify
      ? `Change ONLY what the request needs. KEEP everything else: every feature, the look, the controls, the stored keys. A modify is a small diff, never a rewrite. Edit ONLY src/app.mjs, manifest.toml and pictures.json.`
      : `Edit ONLY src/app.mjs, manifest.toml and pictures.json. (A working starter is in src/app.mjs: replace it.)`,
    ``,
    `WHAT IT IS: one ES module, src/app.mjs, exporting start(canvas, env). It runs in a WORKER and draws on the`,
    `canvas with three.js. There is no page: no HTML, no CSS, no network, no files. Text, score and controls are`,
    `drawn in the scene. What should be a DRAWING (a character, a tile, a building, a portrait) is listed in`,
    `pictures.json and drawn by the OS after the build: read it with env.picture(name), which is null until`,
    `then, so the app shows a stand-in for a missing picture and works either way. Sound is asked for with env.sound.play (the OS plays it). State that must outlive the`,
    `window goes through env.storage.`,
    ``,
    `WHAT THE OWNER MUST GET:`,
    `- The whole job, not a demo. A game has a start, a goal, a way to lose or finish, feedback for every action`,
    `  (seen AND heard: a short sound for a hit, a pick-up, a win, a loss), progress or a score that is kept, and`,
    `  a way to play again. A scene responds to the owner.`,
    `- Every action reachable by touch as well as by mouse and keyboard, with targets large enough for a finger.`,
    `- A first frame that shows the scene: lit, with something to look at, and the controls explained on screen.`,
    `- It must run on a phone: a modest scene, the pixel ratio capped, movement by elapsed time.`,
    ...(spec.isModify
      ? [`- Looks that fit the request: chosen colours, light and material, not the grey default.`]
      : [
          `- THE STANDARD of CLAUDE.md, in full, without being asked. The request is a rough line from the owner; it`,
          `  does not have to say "realistic", "detailed" or "with physics" to get them. Lit like a real place with soft`,
          `  shadows, a material for what each thing is made of, things built from several rounded parts with their`,
          `  details, the physics engine for whatever touches, falls,`,
          `  swings or is grabbed, movement with weight. The owner must not have to ask a second time for it to look`,
          `  and feel better. Only a request that asks for another look (flat, low-poly, retro) gets that look.`,
        ]),
    ``,
    `MANIFEST (manifest.toml): keep id "${spec.id}", version "${spec.version}" and tier = "graphics". The only`,
    `capability a graphics app may have is \`storage = "own"\` under [capabilities]. Declare no other: the build`,
    `refuses it.`,
    ``,
    ...uiLanguageRule(spec),
  ].join("\n");

/** The full first-pass prompt for a graphics app. */
export const graphicsAuthoringPrompt = (spec: any): string =>
  graphicsPrompt(spec) + iconPart(spec) + styleBlock(spec.ownerStyle) + GRAPHICS_SELF_TEST + DEVLOG_INSTRUCTION;

/** What the agent is told when its module was refused before anything ran. */
export const graphicsSourceFix = (problems: string): string =>
  `src/app.mjs was refused:\n${problems}\nFix src/app.mjs (see CLAUDE.md for what a graphics app may use). Edit only src/app.mjs and manifest.toml.`;

/** What the agent is told when the manifest asks for more than a graphics app may hold. */
export const graphicsCapsFix = (names: string[]): string =>
  `manifest.toml declares capabilities a graphics app may not have: ${names.join(", ")}. A graphics app runs its own code, so it is given its own storage only. Remove them from manifest.toml and remove what used them from src/app.mjs; keep \`storage = "own"\` if the app keeps state.`;

/** What the agent is told when the app was run in a browser and did not start or drew nothing. */
export const graphicsRunFix = (what: string): string =>
  `The OS ran the app in a browser (in a worker, with three.js) and this is what it saw:\n${what}\n` +
  `Find the cause in src/app.mjs and fix it. (Every picture is missing in this run: env.picture gives null, and the app must draw without them.) Usual causes: code that needs a page (document, an element, a loader), ` +
  `an error thrown in start() or in the first frames, a renderer made without the given canvas, a scene with no ` +
  `light or nothing in front of the camera, a loop that never calls renderer.render, a long loop that blocks. ` +
  `Edit only src/app.mjs and manifest.toml.`;
