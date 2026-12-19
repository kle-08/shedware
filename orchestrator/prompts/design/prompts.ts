// The designer's prompts: a new design, a design from an installed app's source, and a revision of a draft.
// Moved out of builder.mjs verbatim (AUDIT.md Phase 4).
import { tr } from "../../build/builder-messages.ts";

// Design-spec gate: generate a cheap, medium-faithful MOCKUP (static view-tree + CSS screens + a
// transition map) for a spec — NO Rust, NO WASM, NO compile. The preview pane renders it; on approval
// agentBuilder implements the real app to produce these screens. Pure generation (no tools/keys).
export const designPrompt = (spec: any, langName: any) =>
  [
    `You are a senior product designer. Design a MOCKUP for an app in a personal AI OS — STATIC screens`,
    `ONLY, NO code, NO Rust, NO compile. The OS view engine will render your screens exactly as given.`,
    ``,
    `APP REQUEST: ${spec}`,
    ``,
    `MEDIUM (strict — this is what the real app will be built in, so design within it):`,
    `- Each screen is a "doc": {"style":"<css stylesheet>","root":<node>}.`,
    `- A node is {"t":tag,"c":class,"k":key,"s":inline-style,"a":{attrs},"x":{event:action},"txt":text,"ch":[children]}.`,
    `  Only "t" is required; use "txt" for a leaf or "ch" for children. Example:`,
    `  {"t":"div","c":"row","x":{"click":"open:1"},"ch":[{"t":"span","txt":"Beef pho"}]}`,
    `- Allowed tags: div span p h1 h2 h3 ul ol li button input label img svg (+ svg children) table thead tbody tr th td. NO script, NO raw HTML.`,
    `- A DESIGN SYSTEM is auto-loaded — USE its classes + tokens, don't reinvent: .ds-card .ds-row .ds-chip`,
    `  .ds-empty (+.ds-empty-ic) .ds-btn-primary .ds-btn-ghost .ds-tabbar (+.ds-tabbar-item) .ds-fab .ds-tabs`,
    `  .ds-seg .ds-grid .ds-photo. Tokens: --ds-s1..s7 (spacing) --ds-r1..r3 (radius) --ds-fs-xs/sm/md/lg/xl/hero`,
    `  (type) and colors --accent --fg --muted --bg --surface --line. Lean on these for consistency.`,
    `- NO external fonts or images (blocked by CSP). Icons = emoji or inline <svg>. A user-photo = a .ds-photo`,
    `  placeholder block (the real app shows uploaded images; mock them as blocks). Content = realistic ${langName}, never lorem.`,
    ``,
    `DESIGN BAR (quality — this is the whole point):`,
    `- Ground the palette + type in THIS app's subject. Do NOT default to generic dark + purple-gradient / card-soup.`,
    `- Cover the WHOLE JOB as MULTIPLE screens, not one: a real EMPTY state (icon + one line + a CTA), the main`,
    `  LOADED screen, a DETAIL screen, and the task "SESSION" where it applies (e.g. a cooking app → a step-by-step`,
    `  cook mode with per-step content + progress). The app IS the job done, not a viewer over text.`,
    `- Premium: consistent type scale + spacing, clear hierarchy, considered empty/loading states.`,
    ``,
    `OUTPUT: ONLY one JSON object (no prose, no markdown fence):`,
    `{"screens":[{"id":"home","label":"Home","doc":{"style":"...","root":{...}}}, ...],`,
    ` "transitions":{"<action used in some x handler>":"<target screen id>"},`,
    ` "start":"home",`,
    ` "flow":["home → detail (tap an item)", "detail → session", ...]}`,
    `Write every screen "label" and every "flow" line in ${langName} (the sample above only shows the shape).`,
    `The action ids in your nodes' "x" handlers MUST match the "transitions" keys so a click navigates screens.`,
    `3-6 screens. Keep each screen's doc well under 60KB.`,
  ].join("\n");

// A design for a CHANGE to an INSTALLED app: the designer reads the app's current source (a file in its
// folder) and starts from the UI as it is — the existing screens are reproduced, only the request is added.
// Without this the mock is a brand-new look the owner never asked for.
export const SCREEN_MEDIUM = (langName: any) => [
  `MEDIUM for your output (the OS view engine renders it exactly):`,
  `- Each screen is a "doc": {"style":"<css stylesheet>","root":<node>}.`,
  `- A node is {"t":tag,"c":class,"k":key,"s":inline-style,"a":{attrs},"x":{event:action},"txt":text,"ch":[children]}.`,
  `  Only "t" is required; use "txt" for a leaf or "ch" for children.`,
  `- Allowed tags: div span p h1 h2 h3 ul ol li button input label img svg (+ svg children) table thead tbody tr th td. NO script, NO raw HTML.`,
  `- NO external fonts or images (blocked by CSP). Icons = emoji or inline <svg>. Content = realistic ${langName}, never lorem.`,
];

export const designFromAppPrompt = (spec: any, current: any, langName: any) =>
  [
    `You are a senior product designer working on an app that is ALREADY BUILT AND IN USE in a personal AI OS.`,
    `The owner wants a CHANGE to it and wants to see that change as a MOCKUP first — static screens, no code.`,
    ``,
    `THE CHANGE REQUESTED: ${spec}`,
    ``,
    `THE CURRENT APP: its source is in this folder as "${current.file}" (${current.runtime === "rust" ? "Rust" : "JavaScript"}).`,
    `READ IT IN FULL with the Read tool BEFORE designing. It builds its screens as view-tree nodes plus a CSS`,
    `stylesheet — the same medium you output — so you can lift its stylesheet, class names, structure, labels,`,
    `icons and palette directly.`,
    ``,
    `RULES (the whole point — the owner does NOT want a redesign):`,
    `- START FROM THE CURRENT UI. Every existing screen you show must look like it does today: same stylesheet`,
    `  (reuse the app's own CSS and class names), same layout, same wording, same colours, same controls. Fill`,
    `  dynamic parts with realistic sample content; never restyle, rename or rearrange what is already there.`,
    `- ADD ONLY what the request needs: a new screen, a new state of an existing screen, or a new control placed`,
    `  where it fits the existing layout. New parts use the app's existing visual language (its classes, spacing,`,
    `  type and colours) so they look like they were always part of it.`,
    `- Show the existing screens the change connects to (where the user enters and leaves the new part) so the`,
    `  flow is clickable end to end; you need not include screens the change does not touch.`,
    `- List in "changed" the id of every screen that is NEW or differs from the current app. Existing screens`,
    `  shown only for context are NOT listed.`,
    ``,
    ...SCREEN_MEDIUM(langName),
    ``,
    `OUTPUT: ONLY one JSON object (no prose, no markdown fence):`,
    `{"screens":[{"id":"home","label":"Home","doc":{"style":"...","root":{...}}}, ...],`,
    ` "transitions":{"<action used in some x handler>":"<target screen id>"},`,
    ` "start":"<id of the screen where the change is first visible>",`,
    ` "changed":["<ids of new/changed screens>"],`,
    ` "flow":["home → library (tap Change book)", ...]}`,
    `Write every screen "label" and every "flow" line in ${langName} (the sample above only shows the shape; keep the labels the current app already uses).`,
    `The action ids in your nodes' "x" handlers MUST match the "transitions" keys so a click navigates screens.`,
    `2-6 screens. Keep each screen's doc well under 60KB.`,
  ].join("\n");

// Refine an EXISTING draft from feedback — keeps the current design and applies only the change, so
// live edits don't lose prior tweaks (and don't drift into a brand-new unrelated design).
export const designEditPrompt = (feedback: any, prior: any, langName: any) =>
  [
    `You are refining an existing app-design MOCKUP based on user feedback. Keep the current design and`,
    `apply ONLY the requested change; return the FULL updated design in the SAME JSON shape. Keep screen ids`,
    `stable where possible so the open preview updates smoothly.`,
    ``,
    `CURRENT DESIGN (screens = view-tree + CSS, transitions, flow):`,
    JSON.stringify({ screens: prior.screens, transitions: prior.transitions, flow: prior.flow }).slice(0, 48000),
    ``,
    `USER FEEDBACK (apply this, in ${langName} context): ${feedback}`,
    ``,
    `RULES (unchanged medium): nodes are {"t","c","s","a","x":{event:action},"txt","ch":[...]}; USE the`,
    `design-system classes (.ds-card/.ds-row/.ds-chip/.ds-empty/.ds-btn-primary/.ds-tabbar/.ds-fab/.ds-tabs...)`,
    `+ tokens (--ds-s*/--ds-r*/--ds-fs-*/--accent/--fg/--muted/--bg/--surface/--line); NO external fonts/images`,
    `(icons = emoji or inline svg); realistic ${langName} content.`,
    ...(Array.isArray(prior.changed)
      ? [
          `This design is a CHANGE to an existing app: screens ${JSON.stringify(prior.changed)} are the new/changed ones, the others reproduce the app as it is today — leave those untouched unless the feedback is about them. Return an updated "changed" list.`,
        ]
      : []),
    `OUTPUT: ONLY the full updated JSON {"screens":[...],"transitions":{...},"start":"...","flow":[...]${Array.isArray(prior.changed) ? `,"changed":[...]` : ""}} — no prose.`,
  ].join("\n");

/**
 * Which designer prompt applies: refine an open draft > change to an installed app > a new app.
 * @param {string} spec
 * @param {{prior?:Object|null, current?:{file:string, runtime:string}|null, langName:string}} o
 * @returns {string}
 */
export const designPromptFor = (spec: any, { prior = null, current = null, langName }: any) =>
  prior && Array.isArray(prior.screens) && prior.screens.length
    ? designEditPrompt(spec, prior, langName)
    : current
      ? designFromAppPrompt(spec, current, langName)
      : designPrompt(spec, langName);
