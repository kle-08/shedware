# Graphics for apps: pictures an app did not draw in code

Status (2026-12-18): a trial outside the OS was run and its result is below. Built in the OS: step 1, the
picture maker; step 2, pictures that belong to an app; step 3, a build asking for pictures;
and the fix that lets a movement go on across a redraw. The first real build ran on 2026-12-18 (below): the
owner's game got twelve pictures and shows them. It also showed two faults, fixed the same day.

## Why

An app is code and a manifest, written by a build agent that can only write text. It has no tool that makes
a picture, no network to fetch one, and a bundle has no place for a picture file. So "draw a knight" means
the agent types SVG coordinates, and a language model draws badly that way. The owner's idle game (built
2026-12-17, JavaScript, view tier) had a good loop and no graphics worth looking at; an SVG knight added by
a change was rejected by the owner on sight.

What the tiers can show today:

- **View tier** (HTML-like nodes, CSS, inline SVG): shapes typed by the agent. CSS in an app may not load
  anything from outside (the shell drops every `url()` that is not `data:`), so no picture file either.
- **Canvas tier** (Rust): rectangles, circles, lines, text and a "sprite" that is a grid of characters with
  a palette, typed by the agent. Thirty frames a second. Imports only canvas, storage and log: no shared
  data, no schedule, no notifications, and no buttons or lists.
- **Graphics tier** (three.js in a worker, `docs/graphics-apps.md`): since 2026-12-24 it draws with the
  pictures described on this page too (`env.picture(name)`), which makes it the tier for a 2D game with
  drawn art. The canvas tier still shows no picture.

## The trial: can an image model draw usable sprites?

Asked before anything was built, because a pipeline around output nobody wants is wasted work (the music
trial of the same week ended that way).

- Model: Google `gemini-nano-banana-3` through the Interactions API (`POST /v1beta/interactions`,
  `response_format: {type: "image", background: "transparent", mime_type: "image/png", aspect_ratio,
  image_size: "1K"}`). Price read from Google's price page that day: $0.0336 for a 1K picture. No free tier
  for picture output. Every picture carries Google's SynthID watermark.
- Three requests, $0.10 in all, 13 to 25 seconds each:
  1. a reference knight (1:1);
  2. an idle loop, 4 frames in one row (4:1), with the reference picture attached;
  3. a sword slash, 4 frames in one row (4:1), with the reference picture attached.
- What came back, measured on the files:
  - A real alpha channel: 76% of the reference picture is fully transparent, under 1% partly. Nothing was
    cut out afterwards.
  - The same character in all nine drawings: armour, colours, proportions, line.
  - Frames sit inside their quarter of the sheet (512 px each); nothing crosses a border; the feet are on
    the same line in every frame (bottom edge at 473 to 475 px of 512).
  - Played with plain CSS (`background-position` in 4 steps) over a day scene and a night scene in
    Chromium: no fringe, readable at 40% size.
- Not tried: more than 4 frames, a walk cycle, a second character in the same style, tiles and
  backgrounds, pixel art, how often a request has to be repeated. The owner has not judged the result yet.

The trial's script and pictures are outside this repository.

## Shape in the OS

Three pieces, each small enough to land alone.

1. **A picture maker the OS owns** — BUILT (`orchestrator/integrations/picture-maker.ts`,
   `tests/picture-maker-test.mjs`). One function, `make({prompt, refs, aspect, app, purpose})`: a PNG with a
   transparent background, or a refusal with its reason (`no-key`, `failed`, and `blocked` when the provider refuses the account).
   - The key is read from the vault under `GEMINI` (also `GEMINI_API_KEY`, `gemini`); the owner enters it
     in Settings → Keys. It is sent in a header and appears in no log, ledger line or answer.
   - Every request that returned a picture is one line of `registry/picture-ledger.jsonl` (time, provider,
     model, app, purpose). A refusal or an answer without a picture is not written.
   - **No price and no budget** (since 2026-12-22, the owner's decision). Until then the OS took a figure per
     picture (a configured one for Gemini, an estimate and then the answer's tokens for OpenAI), summed it
     per month and refused a request that would pass a monthly limit (5 USD by default, set in Settings).
     The figures were off, a model the owner names by hand has no price the OS knows, and a limit counted
     in wrong figures stopped pictures at the wrong time. What pictures cost is read at the provider; the
     OS shows no price and no spend, and nothing but the provider's own limits stops a build that asks for
     many pictures (64 per app at most, each made once: see below).
   - `PAI_IMAGE_MODEL` and `PAI_OPENAI_IMAGE_MODEL` (the model asked until the owner names one) are in
     `docs/configuration.md`.
   - It is called by a build that asks for pictures (piece 3, `orchestrator/build/pictures.ts`).
2. **Pictures that belong to an app** — BUILT (`orchestrator/files/app-pictures.ts`,
   `tests/app-pictures-test.mjs`, browser checks in `host-web/e2e/view-app-test.mjs`).
   - The OS keeps an app's pictures as PNG files in `registry/<app>/pictures/<name>.png`, beside its
     versions (a picture is the app's, not one version's). Only a PNG, at most 8 MB, under a plain name.
   - An app shows one with a view node `{"t":"img","a":{"picture":"<name>"}}`. The shell asks the OS for the
     picture's address (`POST /app-picture-url`) and sets it; the address is on the media origin, carries a
     token for that app and that picture, and works for a day (`GET /app-picture/<app>/<name>.png`). A name
     the app has no picture for is left without a source. No capability is needed: an app may always show
     what the OS made for it.
   - The app never holds an address it can change, and its CSS still loads nothing from outside. A sprite
     sheet is one `<img>` in a clipped box, moved in steps by CSS.
   - The element is kept across redraws (as media elements are), so the picture is fetched and decoded once.
   - Not done: what happens to the pictures when an app is deleted, restored from the trash or exported.

3. **A build asks for pictures** — BUILT for JavaScript apps (`orchestrator/build/pictures.ts`,
   `tests/build-pictures-test.mjs`, and the whole path in `tests/app-import-test.mjs`).
   - The build agent has no network and holds no key, so it never calls the picture maker. It writes a
     list, `pictures.json`, beside the manifest (its prompt and `template/js-template/CLAUDE.md` teach it):

     ```
     { "style": "one sentence of art style, used for every picture",
       "pictures": [ { "name": "knight", "shows": "a knight, full body, facing right", "frames": 1 },
                     { "name": "knight-idle", "shows": "the knight breathing", "frames": 4, "like": "knight" } ] }
     ```

     `frames` is 1 (a square picture) or 2, 4, 8 (a sprite sheet: that many equal frames in one row).
     `like` names another picture of the list whose character this one must match: that picture is made
     first and sent to the model as the reference. `of` (added 2026-12-18) names a picture whose CHARACTER this
     one shows in another style, which its own `shows` describes: a small chibi fighter for the battlefield,
     of a hero's detailed portrait. With `like` the style comes from the reference; with `of` from the
     picture's words; the list's `style` is for a picture drawn from nothing. At most 64 pictures (12 at
     first; the owner raised it to 32 for a portrait per hero, then to 64 for a fighter beside each).
     Three requests run at a time, level by level, so every reference exists before what is drawn from it.
     Not measured: how well the model keeps a character when it changes the style.
   - A list that cannot be read fails the build's first check, with the reason, while the agent can still
     fix it.
   - The pictures are made as soon as the build compiles and has passed its static checks, BEFORE anything
     looks at the app in a browser, and at most once per build (see "The first real build"). Each is one request to the picture maker, so the
     ledger has a line for it. A picture the model refuses is reported and the others go on; when the
     provider refuses the account (or there is no key) the rest is not asked for. The app is installed either way: a
     node whose picture is missing stays empty.
   - What was made and what could not be made is said in the chat, and is in the build's result
     (`pictures: {made, kept, failed}`).
   - A picture that exists is KEPT, whatever a later build does to its entry. It is drawn again only when
     the entry says `"take": 2` (then 3…); `registry/<app>/pictures/orders.json` keeps the take of each.
     (At first a picture was drawn again whenever its words changed: see "The third real build".)
   - A picture is a **cutout** (one subject, a transparent background: the default) or a **fill**
     (`"fill": true`: it covers its whole frame, nothing transparent: ground, a backdrop). The picture maker
     is asked for the one or the other, and what it returns is measured (`files/picture-alpha.ts`: ffmpeg
     reads the alpha channel, in the cage; with no ffmpeg nothing is measured). A cutout with a background
     painted behind it (its corners are not see-through, or under 2% of it is) or a fill with holes (over 2%
     see-through) is drawn ONCE more, told what went wrong; when it is still wrong the first is kept and the
     owner is told which pictures and why. Seen first with an art style that spoke of paper: three of five
     cutouts came back on a sheet of cream paper, 0% see-through, and nothing looked.
   - An app imported from a folder may bring its `pictures.json` (`docs/import-app.md`).

4. **An app's icon as a picture** — BUILT (2026-12-22); no picture from the image model has been looked at.
   - Every app keeps the line icon of its manifest. A picture icon is an addition: one of the app's pictures,
     under the OS's own name `os-app-icon` (`files/app-pictures.ts` `APP_ICON_PICTURE`), so the same store,
     signed address and ledger apply. A build's own pictures may not use a name that starts with `os-`.
   - **Shown.** The shell asks once for the picture icons of all installed apps (`POST /app-icon-urls`) when
     it lists the apps. `appIconEl` (`host-web/js/launcher.js`) lays the picture over the line icon or the
     letter, on the icon's own tile, whose colour follows the look in use. A picture that does not load is
     taken away and the line icon shows (`host-web/e2e/app-icon-picture-test.mjs`).
   - **Asked for by a build.** `pictures.json` may hold `"icon": {"shows": "…"}` beside `"pictures"`, or
     alone. It is made with the other pictures, kept across builds, and drawn again when its `"take"` is
     raised (`build/pictures.ts` `iconOrder`). The agent is told to ask for one only when the owner's standing
     rules for apps (the `app-style` notes the assistant keeps, handed verbatim to every build) or the request
     say icons are pictures. So the owner's choice is a remembered rule, not a setting: nothing checks that an
     agent followed it. JavaScript apps only (the others are not taught `pictures.json`).
   - **Drawn for an installed app.** The assistant's `draw_icons` action: one entry per app (the app, what its
     icon shows) and one style sentence for all. No build; it runs after the turn, one request after the
     other, tells the shell after each, and says in the chat how many were drawn, and how
     many were not drawn and why. A refusal that would repeat (no key, the provider refusing the account) ends the run.
     At most 24 icons in one action. The assistant is told to say the count and ask first when there are more
     than three; nothing enforces that.
   - No key, or a refusal: no picture, and the app shows its line icon as before.
   - Not built: a look at the drawn icon before it is used; the
     owner removing one picture icon (drawing again replaces it; deleting the file by hand removes it).

5. **A picture the owner asks the assistant for** — BUILT (2026-12-22).
   - The assistant's `make_picture` action: what the picture shows and its style in words, a shape (`square`,
     `wide`, `tall`), `transparent` for a lone subject, and optionally `like`, the id of a PNG file to draw
     from. The turn waits for the picture and answers with it.
   - The picture maker has two kinds of picture now (`background` in `make`): `transparent`, a subject with
     nothing behind it (what apps and icons get), and `opaque`, a whole picture with its own background.
   - The picture is kept as an ordinary file of the owner's (`files/made-pictures.ts`): type `file`, in the
     file store like an upload, in the folder "Made pictures" of the file grid, with a `summary` (its words)
     and `made` (the words, the provider, the model, the shape, the picture it was drawn from). So the
     assistant can show it, set it as the wallpaper, read it or draw from it again by its id, with the tools it
     already had, and `organize_files` can move it to another folder.
   - **Which model draws** is the owner's choice, in the chat's model picker, tab "Pictures"
     (`host-web/js/picture-model.js`): a provider among those with a key in the vault, and the model's name,
     typed. It is the same setting as Settings → Configuration → Pictures, and it is used for every picture:
     the assistant's, a build's, an icon. There is one place for keys: the vault.
   - Not built: changing a picture that is not a PNG (an uploaded JPEG cannot be drawn from); several
     pictures in one action; using the new picture in the same turn (its id is known to the assistant from
     the next message on); a wide picture from OpenAI is 3:2, the widest that model makes.
   - Not seen: no picture from a real image model was made while this was written.

Choices made while building, the owner's to change:

- The whole list is made in one go; the owner sees the pictures in the app, not one by one before.
- A later change to the app may ask for more pictures without a separate approval.
- The art style is one sentence per app, in its list. Nothing carries the owner's taste across apps.
- Pictures are made before the browser checks and the approval, so a build that fails later, or an app
  the owner rejects, has already cost its pictures (they stay in `registry/<app>/pictures/`).

Not done:

- Rust apps are not taught `pictures.json` (the node works for them; only the prompt is missing).
- The approval card does not show the pictures.
- Nothing lets the owner ask for one picture to be made again from the app sheet: it takes a build whose list
  gives that picture a higher `"take"`.
- The headless checks show an empty box where a picture is; they do not know its size.

### The first real build (2026-12-18)

The owner asked the master, in one message, to replace every SVG drawing of his idle game with pictures.

- The agent wrote a correct list at once: twelve pictures (a knight with an idle and an attack sheet, a
  monster with an idle sheet, a boss, three states of the village, three buildings). All twelve were made
  and the game shows them (seen by the owner).
- **Fault 1: the trial run saw empty boxes.** Pictures were made after the build's checks, and one check
  runs the app in a browser. It reported "4 pictures could not be loaded" and sent the agent to repair an
  app that was fine. Now the pictures are made before any browser check.
- **Fault 2: every picture was made twice ($0.81 for 24).** The owner's message reached the OS twice; the
  second became a second build of the same app, in which the agent, chasing fault 1, reworded its list,
  and a reworded entry is a new picture. Now a picture is made at most once per build, whatever happens to
  its words in a repair round; and the same long message arriving twice within two minutes is one request
  (`master/turn.ts` `isRepeatedAsk`). A LATER build that rewords an entry still makes it again: that is
  how a picture is replaced.
- Cost of the run: about $6.8 (two builds $5.6, the master twice $0.4, pictures $0.8). Without the two
  faults: about $2.5.
- **Fault 3: the pictures were kept as the model returned them**, 1.7 to 2.7 MB each (1K, with alpha), 23 MB
  for the twelve. Now a picture is scaled before it is kept (`files/picture-shrink.ts`): a single picture
  to 512 pixels high, a row of frames to 384, and the colour hidden under fully transparent pixels is
  cleared (the model leaves noise there, which does not compress). Measured on the trial's knight: a
  4-frame sheet 2305 KB → 475 KB, the single picture 1545 KB → 166 KB, looking the same. The server has no
  image library: `ffmpeg` does it, in the cage with the network off; without ffmpeg or a cage the picture
  is kept as it came. The Docker image and the install script install ffmpeg (since 2026-12-18; neither has been
run from scratch since).

### The second real build (2026-12-18): a new game, 32 pictures

A hero-collector game asked for in one short message, after the fixes above.

- The first try was killed after five quiet minutes while the agent was writing the game in one step
  (AUDIT.md B72: the quiet clock only saw finished messages). After that fix the same request built: the
  first pass wrote 78,860 tokens ($3.10) and was not interrupted.
- The agent listed 32 pictures, the limit: 23 hero portraits, 2 enemies, 3 backgrounds, 4 buildings, in
  one style of its own choosing. All 32 were made, each once, three at a time, in under five minutes:
  $1.08. The design round that followed (it changed colours) made none again.
- Kept sizes: 247 to 510 KB each, 10.8 MB for the 32 (about 60 MB as returned). Painted portraits
  compress less than flat sprites.
- No check reported a picture that could not be loaded.
- What it did NOT do: every picture is a single one. Asked for "a few heroes with an idle and an attack
  animation", the agent spent the whole limit on portraits and made no sprite sheet. The limit and the
  wish for one picture per hero pull against each other; nothing tells the agent how to divide them.
- Cost of the run: about $6.3 (build $3.10, design round $1.67, pictures $1.08, the master about $0.5),
  not counting the try that was killed.

### A second provider: OpenAI (2026-12-18)

The owner's Google credit ran out and he had OpenAI credit. A trial of seven low-quality pictures with
`gpt-image-2.5-flare` (about 4 cents in all, by the tokens the answers reported) gave: a chibi on a clean
transparent background, a row of four idle frames, a chibi drawn from an existing portrait that kept the
costume and the weapon, a battlefield background, a full-screen slash, a four-frame fire dragon and a
four-frame buff ring. The owner's word: good enough, better than expected.

What differs from Gemini, and what the OS does about it:

- **Price is by tokens**, not per picture: a low-quality square picture about 0.6 cent, a 3:1 sheet about
  0.2 cent, a picture drawn from a reference about 1.4 cents (the reference is paid for as input). Until
  2026-12-22 the ledger held a cost worked out from the tokens each answer reports, at rates taken from
  third-party pages; the OS no longer works out or keeps a cost.
- **No picture wider than 3:1.** A row of four frames is asked at 3:1 (each frame taller than wide) and
  eight frames as two rows of four. Apps show a sheet as one row of square frames, so the scaler
  (`files/picture-shrink.ts`) cuts each frame out, fits it in a square standing on the bottom edge, and
  puts the squares in one row. This NEEDS ffmpeg: without it such a sheet is not kept (it would be shown
  squeezed) and the owner is told why. Single pictures need nothing.
- `gpt-image-2` refuses a transparent background; the 2.5 and 2.6 models accept it.
- A picture drawn from another one goes to the "edits" route with the reference as a file.

The owner chooses in Settings → Pictures → Image model: the provider, the model (the list is asked from the
provider's account with the vault's key) and, for OpenAI, the quality. Keys: `GEMINI` and `OPENAI` in the vault.

Not tried: an attack sheet with a character (the hardest to keep consistent), eight frames in two rows with
a real model, medium and high quality.

### The third real build (2026-12-18): chibi fighters, and the most expensive fault

The owner asked for a battle with chibi fighters, each `of` its hero's portrait: 30 new pictures beside
the 32 kept ones.

- **Fault: pictures were drawn again because their words had changed.** The rule was "a picture is made
  again when its entry changed". Build agents reword their list freely. Between the owner's two requests
  a build reworded all 32 entries (31 pictures drawn again, $1.04); the next build put the old words back
  (22 drawn again before the provider's credit ran out). In the ledger: 114 paid pictures for 61 names,
  about $1.75 for pictures nobody asked for. The month's picture budget stood at $4.64 of $5 afterwards.
- Now a picture that exists is kept, and is drawn again only on an explicit `"take"` in its entry; a build
  is told to leave existing entries alone and only add.
- **The provider ran out of credit** during the build (HTTP 402). Every remaining picture was still asked
  for, one failing request each. Now an answer that refuses the account (401, 402, 403, 429) stops the
  list, and is said as such.
- With pictures missing, the trial run again reported "4 pictures could not be loaded" and the agent was
  sent to repair what it could not repair. Not fixed: the check should be told which pictures the OS
  could not make.
- Whether the model keeps a character when it changes the style (`of`) was not judged: the owner has not
  looked yet, and part of the chibi pictures were not made.

### A redraw used to restart every movement (fixed 2026-12-18)

A sprite is played by CSS, and an app redraws its whole view at every event (an idle game: every second).
The shell rebuilt the page of the app at each redraw, and the browser then started every CSS animation
again. Measured in Chromium with the shell's own fixture app: three animations at 1.5 s were all back at 0
after one press. A loop would have jumped back to its first frame every second.

Now a movement goes on across a redraw (`host-web/js/sdk.js` `keepMovements`, checked by
`host-web/e2e/view-app-test.mjs`):

- on a node with a key (`k`), an animation of the same name continues from the time it had, finished or
  not. To play it again, the app gives the node another key;
- a loop on a node with no key takes its place in the loop from the page's clock.

- (added the same day, after the first game with pictures flickered) a node with NO key is taken for the
  same node when it sits at the same place with the same tag, class, inline style and own text, so a
  one-shot is not replayed by every redraw of an app that keys nothing. A changed style or text at that
  place is a new node, and plays.

So: give a sprite's node a key, and change the key to replay a one-shot (an attack).

The same picture may be shown several times on one screen (three enemies of one kind): each copy keeps
its own element across redraws. At first all copies shared one kept element, and only the last was drawn.

A CSS transition, on the other hand, cannot run across a redraw: the element that had the old value is
gone. Checked in the same test: a bar with `transition: width` is at its new width at once, with nothing
animating. A value that changes (a health bar) is therefore an animation from the old value to the new one,
with CSS variables, on a node whose key changes with the value. Every view build is told this
(`prompts/build/guidance.ts`, "MOTION ACROSS REDRAWS").

## 3D, noted for later

Not planned. Written down because it came up, and because the public reports of games written by models
(late 2026) say models do far better at 3D scenes built from primitives than at 2D drawing.

- **WebGL** is the browser's interface to the graphics card: a `<canvas>` element whose content is drawn
  by small programs (shaders) running on the GPU. Every 3D game in a browser sits on it (or on its
  successor, WebGPU).
- **three.js** is a JavaScript library on top of WebGL: scenes, cameras, lights, meshes, materials, so
  that a box or a character is a few lines instead of shader code. The reported "games with no asset
  files" build every object from its primitives at run time.

What stands between an app here and either of them:

- An app does not touch the page. It hands the shell a description (view nodes, or a list of 2D drawing
  operations) and the shell draws it. There is no node for a WebGL canvas and no drawing operation in 3D.
- An app's JavaScript runs in a small engine with no DOM, no `window` and no imports other than the OS's
  own, so three.js cannot be loaded as it is.
- Since 2026-12-21 there is a tier for this: the app's own JavaScript, with three.js, in a worker inside its
  frame, holding no data. See [graphics-apps.md](graphics-apps.md). The other way that was weighed, a "scene"
  tier where a WebAssembly app describes the scene as data and the shell renders it, was not built.
