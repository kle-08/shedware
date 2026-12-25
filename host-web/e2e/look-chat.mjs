// Does a look leave the chat panel's place and size to the OS? Measured from the screen, as look-modes.mjs
// does. The owner (by dragging) and the assistant (set_chat_position) put the panel on the right, on the left,
// along the bottom or floating, at a size: settings of the OS (`dock`, `chat`). A look that sets a size or a
// place on #may of its own made the panel impossible to resize: the handles showed and nothing moved (a real
// skin pinned it to the lower right at one height, with !important, from its own code). Used by the look gate
// (skin-gate.mjs).

/** How far a measured side may be from what was asked, in pixels. */
const NEAR = 6;

/** The places and sizes the check asks for, as the settings that ask for them. */
export const CHAT_ASKS = [
  {
    name: "floating",
    patch: { dock: "float", chat: { float: { x: 0, y: 0, w: 320, h: 300 } } },
    want: { width: 320, height: 300, side: "top-left" },
  },
  { name: "a column on the right", patch: { dock: "right", chat: { width: 350 } }, want: { width: 350, side: "right", tall: true } },
  // Tall enough to be above the least the OS itself allows the strip (its header, tabs and message box, plus a
  // few lines of the conversation), which grows with a look's larger type.
  { name: "a strip along the bottom", patch: { dock: "bottom", chat: { height: 360 } }, want: { height: 360, side: "bottom" } },
];

/**
 * Where the chat panel is on the page, and the work area it lives in.
 * @param {import("playwright").Page} page the shell
 * @returns {Promise<{left:number, top:number, width:number, height:number, area:{left:number, top:number, width:number, height:number}}|null>}
 */
export const measureChat = (page) =>
  page.evaluate(() => {
    const may = document.querySelector("#may"),
      ws = document.querySelector("#ws");
    if (!may || !ws) return null;
    const r = may.getBoundingClientRect(),
      a = ws.getBoundingClientRect();
    const box = (b) => ({ left: Math.round(b.left), top: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) });
    return { ...box(r), area: box(a) };
  });

/**
 * What is wrong with where the panel is, given what was asked. Empty = the look leaves it to the OS.
 * @param {{name:string, want:{width?:number, height?:number, side:string, tall?:boolean}}} ask one of CHAT_ASKS
 * @param {Awaited<ReturnType<typeof measureChat>>} seen
 * @returns {string[]}
 */
export const chatProblems = (ask, seen) => {
  if (!seen) return ["the chat panel (#may) is not on the page"];
  const near = (a, b) => Math.abs(a - b) <= NEAR;
  const { want } = ask;
  const a = seen.area;
  const wrong = [];
  if (want.width && !near(seen.width, want.width)) wrong.push(`it is ${seen.width}px wide where ${want.width}px was asked`);
  if (want.height && !near(seen.height, want.height)) wrong.push(`it is ${seen.height}px high where ${want.height}px was asked`);
  if (want.tall && seen.height < a.height * 0.9)
    wrong.push(`it is ${seen.height}px high where the column takes the height of the work area (${a.height}px)`);
  if (want.side === "right" && !near(seen.left + seen.width, a.left + a.width)) wrong.push("it does not stand against the right side");
  if (want.side === "bottom" && !near(seen.top + seen.height, a.top + a.height)) wrong.push("it does not lie along the bottom");
  if (want.side === "top-left" && (seen.left - a.left > 40 || seen.top - a.top > 40))
    wrong.push("it does not float where it was put (the upper left)");
  if (!wrong.length) return [];
  return [
    `the chat panel cannot be placed or sized by the owner: asked to be ${ask.name}, ${wrong.join(", ")}. ` +
      `WHERE the chat panel is and HOW LARGE belong to the OS (the owner drags it, the assistant sets it). ` +
      `Remove every rule and every line of code of yours that sets position, inset, top, right, bottom, left, width, height, min-/max-width, min-/max-height, flex, margin or transform on #may ` +
      `(in the stylesheet AND in code that writes #may's style), in every dock (#os.dock-right, .dock-left, .dock-bottom, .dock-float). Style its colours, borders, fonts and inner parts only`,
  ];
};
