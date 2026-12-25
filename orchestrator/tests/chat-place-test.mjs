// Where the chat panel is and how large (host-web/js/chat-place.js): the rules the shell lays it out by.
//   node orchestrator/tests/chat-place-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const { CHAT_MIN, chatBox, dockAt, dockOf, dockedSize, floatOf, floatRect } = await import("../../host-web/js/chat-place.js");
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

ok(
  ["right", "left", "bottom", "float"].every((d) => dockOf(d) === d),
  "the four places are places",
);
ok(dockOf("hidden") === "right" && dockOf(undefined) === "right" && dockOf("top") === "right", "anything else is the right");

ok(
  eq(chatBox(undefined), { width: 0, height: 0, float: { x: 1, y: 1, w: 0, h: 0 } }),
  "no stored sizes: nothing chosen, floating in the lower right",
);
ok(
  eq(chatBox({ width: "400", height: -5, float: { x: 2, y: "a", w: 300.4, h: null } }), {
    width: 400,
    height: 0,
    float: { x: 1, y: 1, w: 300, h: 0 },
  }),
  "whatever is stored comes out as numbers that can be used",
);

const area = { width: 1200, height: 800 };
let r = floatRect({ x: 1, y: 1, w: 0, h: 0 }, area);
ok(
  r.width === 360 && r.height === 520 && r.left === 1200 - 360 - 8 && r.top === 800 - 520 - 8,
  "a floating panel with nothing chosen: its default size, in the lower right",
  JSON.stringify(r),
);
r = floatRect({ x: 0, y: 0, w: 300, h: 400 }, area);
ok(r.left === 8 && r.top === 8 && r.width === 300 && r.height === 400, "x 0, y 0 is the upper left", JSON.stringify(r));
r = floatRect({ x: 0.5, y: 0.5, w: 5000, h: 5000 }, area);
ok(
  r.width === 1200 - 16 && r.height === 800 - 16 && r.left === 8 && r.top === 8,
  "a size larger than the work area is cut to it",
  JSON.stringify(r),
);
r = floatRect({ x: 1, y: 1, w: 10, h: 10 }, area);
ok(r.width === CHAT_MIN.floatWidth && r.height === CHAT_MIN.floatHeight, "a size under the least is raised to it", JSON.stringify(r));
r = floatRect({ x: 1, y: 1, w: 300, h: 100 }, area, 330);
ok(r.height === 330, "the panel is never shorter than its own content needs", JSON.stringify(r));
r = floatRect({ x: 1, y: 1, w: 360, h: 520 }, { width: 300, height: 300 });
ok(
  r.left >= 0 && r.top >= 0 && r.left + r.width <= 300 && r.top + r.height <= 300,
  "in a work area smaller than the panel it still fits inside",
  JSON.stringify(r),
);

// A place survives being stored and laid out again, on the same screen and on another.
const placed = { left: 500, top: 200, width: 320, height: 400 };
const stored = floatOf(placed, area);
ok(eq(floatRect(stored, area), placed), "a box stored as shares comes back to the same pixels", JSON.stringify(stored));
const small = floatRect(stored, { width: 800, height: 600 });
ok(
  small.left + small.width <= 800 - 8 && small.top + small.height <= 600 - 8 && small.width === 320,
  "…and to a place inside a smaller screen",
  JSON.stringify(small),
);

ok(
  dockAt(10, 400, area) === "left" && dockAt(1195, 400, area) === "right" && dockAt(600, 790, area) === "bottom",
  "let go near an edge, the panel docks there",
);
ok(dockAt(600, 400, area) === "float" && dockAt(600, 5, area) === "float", "anywhere else it floats (the top edge is not a place to dock)");

ok(
  dockedSize(300, 220, 1000) === 300 && dockedSize(50, 220, 1000) === 220 && dockedSize(900, 220, 1000) === 700,
  "a docked size stays between its least and 70% of the window",
);
ok(dockedSize(Infinity, 220, 1000) === 700, "…and the most it may be is asked for the same way");

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
