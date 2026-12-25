// The prompts that make, repair and change a skin (the look of the shell). Used by build/skin-builder.mjs.
import { langName, LANGS, DEFAULT_LANG } from "../../i18n/i18n.mjs";

/** The language codes as a prompt writes them, quoted and joined by "or". */
const LANG_CODES = LANGS.map((l: string) => `"${l}"`).join(" or ");

// The contract the agent writes a skin against. It reads reference-skin.js (the working
// baseline, copied into its workdir) for the exact shape, and produces ONE self-contained
// skin.js implementing the new look. Self-contained + globalThis.__PAI_SKIN are load-bearing
// (the skin is served cross-origin and loaded by URL).
export const skinPrompt = (text: string) =>
  [
    `You are redesigning the SKIN (the regenerable look) of a browser-based personal AI OS.`,
    `Write ONE file named skin.js implementing the requested look. Read TWO files in this`,
    `directory first: reference-skin.js (the WORKING baseline skin — the EXACT contract) and`,
    `reference-index.html (the STATIC chrome you style — the real DOM + class names: e.g.`,
    `.brand, .os-top, .may-head, .pane-head, .icon-btn, .clock, .activity-wrap). Target elements`,
    `by what you actually see there; don't guess selectors. Produce a new skin.js with this redesign:`,
    ``,
    `USER REQUEST (${langName()}): "${String(text || "").slice(0, 600)}"`,
    ``,
    `HARD CONTRACT (do not break — the OS won't load the skin otherwise):`,
    `- Export exactly: export const initSkin = (core) => ({ applyChrome, renderRail, renderStage })`,
    `  and END the file with: globalThis.__PAI_SKIN = initSkin;`,
    `- SELF-CONTAINED: NO import statements at all (define your own $ and el helpers). The file is`,
    `  served from another origin, so relative imports WILL break. Do NOT import reference-skin.js.`,
    `- LANGUAGE: write EVERY chrome string you render (rail eyebrow / section labels, the home greeting,`,
    `  hints, any UI text) in the OS language, read from getShell().lang (${LANG_CODES}). Branch on it —`,
    `  e.g. const EN = getShell().lang === "en"; ... EN ? "WORKSPACES" : "KHÔNG GIAN". Default to ${langName(DEFAULT_LANG)}`, // i18n-ok: code sample of the vi/en branch the skin must write
    `  when unset. NEVER hardcode a Vietnamese-only string: a user who switches to English must see English.`,
    `- core provides: getShell(), getWorkspaces(), activeWs(), switchWs(name), doPurge(),`,
    `  t(key, vars)->string (the OS's own interface strings in the owner's CURRENT language — the reference`,
    `  skin uses it for every text it shows, e.g. t("home.greet"), t("rail.aria"); keep using those keys for`,
    `  the same texts so they follow a language change, and t("locale") for date formatting),`,
    `  clearWidgetApps(), mountWidgetApp(element, appId), shellQuery(filter)->Promise,`,
    `  shellCommit(ops)->Promise, sysCard(title, body, kind)->Element,`,
    `  listApps()->Promise<[{id, label, name:{vi,en}}]> (installed, launchable apps — excludes widgets;`,
    `  use \`label\`, a ready-to-display STRING, for the icon text — do NOT use \`name\`, it is a {vi,en}`,
    `  OBJECT and rendering it directly shows "[object Object]" or falls back to the raw id),`,
    `  openApp(appId) (open an app in a window), appIconEl(app)->Element (a ready-to-insert icon node:`,
    `  the app's line-art SVG or a tinted monogram — ALWAYS use this for an app's icon, never render`,
    `  a.name[0] yourself). Use these to put a desktop-style APP ICON list on the home stage if the`,
    `  request asks for app icons / a launcher / a dock: await listApps(), and per app append`,
    `  appIconEl(a) + a text label a.label, with onclick calling openApp(a.id).`,
    `- Operate ONLY on DOM that already exists (do NOT recreate it): #os (root — toggle classes),`,
    `  #stage (fill with workspace content), #rail (fill with the workspace list), #ws-name (set`,
    `  text), #clock, #may-show. The command input is KERNEL-OWNED (#cmd-mount) — never touch it.`,
    `- You MAY freely RESTYLE and REPOSITION the chrome via an injected <style> (tier-2). The`,
    `  named regions you can target (all already in the DOM — style them, don't recreate them):`,
    `    #topbar  — the TOP BAR (brand, activity chip, buttons, #clock); restyle its colour/`,
    `               height/layout here when asked to "change the top bar".`,
    `    #rail    — the workspace list / sidebar.`,
    `    #stage   — the main content area (#stagewrap wraps #stage + #windows; #windows is the`,
    `               app-windows layer).`,
    `    #may     — the CHAT panel (Máy): its container, header (.may-head), thread (#may-thread),`, // i18n-ok: the chat panel's product name
    `               bubbles, and the composer box (.may-composer, which holds #say-row). You may recolour and`,
    `               re-skin these (backgrounds, borders, radius, shadows, blur); the composer's INNER layout —`,
    `               where the input, attach, model and send controls sit, and their sizes — is fixed by the OS,`,
    `               so do not size, pad or reposition #say-row, #say-input, #attach-btn or .snd.`,
    `               WHERE the chat sits and how large it is are the owner's settings, not yours: the OS pins`,
    `               #may to the right edge (#os.dock-right), the left edge (#os.dock-left), along the bottom`,
    `               (#os.dock-bottom) or as a floating panel (#os.dock-float) with inline styles, so never set`,
    `               position/top/right/bottom/left/width/height on #may or try to float or move it. Style it`,
    `               for ALL of these classes, and lay out #rail and the stage so they fit beside it in each.`,
    `    #ws      — the body row that holds #rail + #stagewrap + #may.`,
    `    #launcher, #files — the app / files sheets.`,
    `  Move #rail to the top, recolour #topbar, change the #os grid, restyle #may, pick fonts/`,
    `  spacing/shapes — anything. CONSTRAINTS: every region must stay IN the DOM (the core wires`,
    `  events to it), nothing may overlap another, and the command input (#cmd-mount, kernel) must`,
    `  stay visible. If the request names a region (e.g. "top bar"), you MUST visibly change THAT`,
    `  region — do not quietly restyle only the sidebar.`,
    `- ACCESSIBILITY: if you add any entrance/motion animations (modals, sheets, overlays, etc.), ALSO add`,
    `  an @media (prefers-reduced-motion: reduce) block that sets their animation to none — respect the`,
    `  user's reduced-motion preference by default.`,
    `- RESPONSIVE (REQUIRED): this runs on a PHONE too. The layout MUST work at a narrow width (~380px)`,
    `  AND wide desktop, with NO horizontal scrolling ever. Add @media (max-width: 640px) rules: collapse`,
    `  any multi-column home (e.g. app-column | hero | widget-column) into ONE vertical column — app icons`,
    `  become a horizontal WRAPPING row (or a compact top strip), widgets go full-width below, the hero`,
    `  spans full width; avoid fixed pixel widths that overflow (use %, minmax, flex-wrap). A desktop-only`,
    `  layout that overflows on a phone is a FAILURE.`,
    `- applyChrome(): from getShell() {theme, dock, background, palette, greeting, homeClock,`,
    `  homeHint, topClock, active}: toggle "light" + "dock-right|dock-left|dock-bottom|dock-float|dock-hidden" on #os (remove all five, add the one),`,
    `  and set --wallpaper + the palette vars (--bg/--surface/--fg/--accent/--line) on`,
    `  document.documentElement.style. (See reference-skin.js for the precedence rules.)`,
    `- DARK AND LIGHT (REQUIRED — checked on the screen): the owner switches between a dark and a light mode`,
    `  in Settings, and ONE look must serve both. applyChrome toggles "light" on #os from getShell().theme; the`,
    `  OS then swaps --bg / --surface / --surface-2 / --fg / --muted / --line / --line-2 / --ground (dark values`,
    `  on :root, light ones on :root:has(.os.light)). So take every colour from those variables, or — for colours`,
    `  of your own (a tinted panel, a wallpaper, a shadow, a glass fill) — declare them TWICE: one set under`,
    `  #os:not(.light) and one under #os.light. Never redefine the OS variables on :root with one fixed set, and`,
    `  never force the "light" class on or off. A request that names a light look ("like Windows 11", "paper")`,
    `  or a dark one ("terminal", "neon") sets the look's CHARACTER; it still needs a fitting version for the`,
    `  other mode (the same shapes, materials and accent, on a dark or a light ground). The wallpaper too: see`,
    `  how reference-skin.js picks a preset per mode. The gate loads the home in BOTH modes: the light one must`,
    `  be clearly brighter than the dark one, and the shell's text readable in each.`,
    `- renderRail(): fill #rail from getWorkspaces(); a click calls switchWs(name); mark the`,
    `  active one. (Do NOT add a Purge/reset button — it's a dev-only action, kept out of the UI.)`,
    `- renderStage(): clear #stage, set its className ("stage home" or "stage work") + #ws-name;`,
    `  home → greeting + widgets (activeWs().panels: source.app → mountWidgetApp(el, id), else a`,
    `  lens via shellQuery); work → the panels. Keep a render-sequence guard like the reference.`,
    `  WIDGET BOARD (CORE-owned layout — do not fight it): put ALL home widget tiles as DIRECT children of`,
    `  ONE container element with class "soft-row", each tile carrying data-pid = the panel's id (set it`,
    `  BEFORE calling mountWidgetApp). After every renderStage the core turns that row into a grid: each`,
    `  tile is one of a fixed list of sizes (whole 80px cells, 12px gap), tiles never overlap, the column`,
    `  count follows the row's width (it reflows by itself on a phone or in a narrow column), and the user`,
    `  drags a tile by its grip (a child with class "wgrip") to reorder. So the skin decides ONLY how a`,
    `  tile LOOKS (fill, border, radius, shadow, blur) and WHERE the row sits (give it the width it may`,
    `  use). NEVER set width/height/min-/max- sizes, margins, grid/flex placement or position on the tiles,`,
    `  never set display/flex-direction/columns on the row, and do not implement your own drag-reorder.`,
    `  IF you render a home greeting/salutation line, it MUST respect the owner toggle: only render it`,
    `  when getShell().homeGreeting !== false (so "bỏ/ẩn lời chào" via set_home actually hides it).`, // i18n-ok: example of what the owner says
    `  Likewise honor homeClock !== false for the big time and homeHint !== false for the hint line.`,
    `- Theme via CSS variables (var(--bg) …) or your own injected <style>. Do NOT load external`,
    `  resources, do NOT fetch other hosts, do NOT inject <script> (the shell CSP forbids it).`,
    ``,
    `Write ONLY skin.js. Do not create other files. Do not run build commands.`,
  ].join("\n");

// Repair prompt: the skin the agent just wrote failed the gate — it reads its own skin.js in
// the workdir + the failure reason and fixes it in place. This IS the recovery/repair-agent
// (spec §4), at build time: a broken skin is never offered, and the agent gets to self-correct
// before giving up (the same error-informed retry the app pipeline uses).
export const skinRepairPrompt = (text: string, reason: string, broken: string) =>
  [
    `The skin.js you wrote did NOT pass a check and must be fixed.`,
    `Problem (from a boot gate AND/OR a vision review of a screenshot): ${String(reason || "").slice(0, 900)}`,
    broken ? `(For reference, the failing skin is reproduced below.)` : ``,
    ``,
    `Fix skin.js in this directory to resolve the problem above (if it mentions layout/overlap/`,
    `cut-off, fix your CSS/structure accordingly). It must still BOOT and pass the gate. Keep the SAME hard`,
    `contract (read reference-skin.js again if unsure): export const initSkin = (core) => ({`,
    `applyChrome, renderRail, renderStage }); end with globalThis.__PAI_SKIN = initSkin; NO`,
    `imports; only touch #os/#stage/#rail/#ws-name (never the kernel #cmd-mount); no external`,
    `resources/fetch/<script> (CSP). Common causes: a thrown error during initSkin or the first`,
    `render (so the OS auto-reverts), or missing required DOM. The original request was:`,
    `"${String(text || "").slice(0, 400)}"`,
    broken ? `\n----- current skin.js -----\n${String(broken).slice(0, 6000)}` : ``,
  ]
    .filter(Boolean)
    .join("\n");

// Modify the CURRENTLY-APPLIED skin in place for a small change — keep everything else. This
// is why a redesign builds ON the current look, not from the baseline (the bug: "it edits the
// old baseline, not the new UI I'm using").
export const skinModifyPrompt = (text: string) =>
  [
    `skin.js in this directory is the CURRENTLY-APPLIED skin (read it first). EDIT IT IN PLACE`,
    `for this change — keep EVERYTHING ELSE exactly as is; change ONLY what is asked:`,
    ``,
    `CHANGE: "${String(text || "").slice(0, 500)}"`,
    ``,
    `Do NOT rewrite from scratch — preserve the current look + layout. Keep the hard contract`,
    `(export const initSkin = (core) => ({ applyChrome, renderRail, renderStage }); end with`,
    `globalThis.__PAI_SKIN = initSkin; NO imports; only style #os / #topbar / #rail / #stage /`,
    `#may / #ws / #stagewrap — NEVER the kernel #cmd-mount; no external resources/fetch/<script>).`,
    `Read reference-index.html for the real chrome DOM + class names. Self-contained + bootable.`,
    `RESPONSIVE: the result MUST still work on a narrow phone (~380px) with NO horizontal scroll — if the`,
    `skin has a multi-column home, ensure an @media (max-width: 640px) stacks it into one column.`,
    `DARK AND LIGHT: the look must serve BOTH of the owner's modes ("light" class on #os, toggled by applyChrome`,
    `from getShell().theme). Any colour you add or change comes from the OS variables (var(--bg), --surface,`,
    `--fg, --muted, --line) or is declared twice, under #os:not(.light) and under #os.light. If the current skin`,
    `has only one mode (one fixed palette on :root, or "light" forced on), do not make that worse; when the`,
    `CHANGE asks for both modes, give its own colours a second set and stop forcing the class.`,
    `LANGUAGE: any chrome string you render (rail eyebrow/labels, greeting, hints) must follow the OS`,
    `language from getShell().lang (${LANG_CODES}) — branch on it (EN ? "WORKSPACES" : "KHÔNG GIAN"), default`, // i18n-ok: code sample of the vi/en branch
    `${langName(DEFAULT_LANG)}. If the current skin hardcodes Vietnamese chrome text, CONVERT it to this lang branch.`,
    `core provides (use these, don't invent): getShell(), getWorkspaces(), activeWs(), switchWs(name),`,
    `t(key, vars) (the OS's own strings in the owner's language — keep the reference skin's t(...) calls),`,
    `doPurge(), clearWidgetApps(), mountWidgetApp(el,id), shellQuery(f), shellCommit(ops), sysCard(),`,
    `listApps()->[{id,label}], openApp(id), appIconEl(app)->Element. For an app's icon in a dock/launcher`,
    `ALWAYS use appIconEl(a) (its real SVG icon or a tinted monogram) — never render a.name[0]/a.label[0]`,
    `yourself; if the current skin builds a letter glyph for app icons, REPLACE it with appIconEl(a).`,
  ].join("\n");

/** The critic that looks at the screenshot of a new skin: is the layout clean, and did the change show. */
export const skinCriticPrompt = (name: string, text: string) =>
  `Read the image "${name}" in this directory — a screenshot of the REAL home of a personal OS shell ` +
  `(with its actual widget tiles mounted) after a skin redesign requested as: "${String(text || "").slice(0, 300)}".\n` +
  `Judge TWO things like a user:\n` +
  `1) LAYOUT: look HARD for OVERLAP — any region covering another (the workspace rail over the top bar, ` +
  `over the stage, or over the chat panel "Máy" on the right; panels stacked; the command input hidden); ` + // i18n-ok: the chat panel's product name
  `also cut-off/clipped text, content overflowing its box, weird gaps, anything unreadable or unusable.\n` +
  `2) INTENT — did the requested change ACTUALLY TAKE VISIBLE EFFECT? If the request names a specific ` +
  `visual treatment (glass/blur, a color, a border, a shadow, rounding, translucency) look at the elements ` +
  `it targets and check you can SEE it. If you CANNOT see it, that is a FAILURE — describe what you actually ` +
  `see on those elements, and give your best explanation for why the requested change is not showing.\n` +
  `Reply ONLY JSON: {"good": true|false, "issues": ["specific, fixable problem"], "owner_note": "..."}. good=true ` +
  `ONLY if the layout is clean AND the requested change is actually visible in the screenshot.\n` +
  `"issues" are read by the engineer who fixes the skin: be precise (which element, where). "owner_note" is read ` +
  `by the OWNER in the chat: one or two short sentences in ${langName()} saying what still looks wrong, in everyday ` +
  `words — no pixel numbers, no coordinates, no CSS or element names. Leave it "" when good is true.`;
