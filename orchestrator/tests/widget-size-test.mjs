// Deterministic tests for the fixed widget sizes: the catalog and its board maths, the master's size
// arguments, and the build spec (a widget stays a widget — at its size — when it is edited).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  WIDGET_SIZES,
  CELL,
  GAP,
  sizeBox,
  narrowBox,
  boardCols,
  isWidgetSize,
  sizeName,
  sizeCatalogText,
  DEFAULT_APP_SIZE,
  layoutPanels,
  isFree,
  nearestFree,
  resolveWant,
} from "../../host-web/js/widget-sizes.mjs";
import { validatePlan } from "../master/master.mjs";
import { specFromRequest } from "../build/builder.mjs";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

// ── catalog ──
const names = Object.keys(WIDGET_SIZES);
check("8-10 sizes", names.length >= 8 && names.length <= 10, String(names.length));
check(
  "not every size is square",
  names.some((n) => WIDGET_SIZES[n].cols !== WIDGET_SIZES[n].rows),
);
check(
  "every size is whole cells",
  names.every(
    (n) =>
      Number.isInteger(WIDGET_SIZES[n].cols) &&
      Number.isInteger(WIDGET_SIZES[n].rows) &&
      WIDGET_SIZES[n].cols >= 1 &&
      WIDGET_SIZES[n].rows >= 1,
  ),
);
check("no two sizes share a box", new Set(names.map((n) => `${WIDGET_SIZES[n].cols}x${WIDGET_SIZES[n].rows}`)).size === names.length);
check("box = cells + gaps", sizeBox("wide").w === 4 * CELL + 3 * GAP && sizeBox("wide").h === 2 * CELL + GAP);
check("default size is in the catalog", isWidgetSize(DEFAULT_APP_SIZE));
check(
  "unknown size falls back",
  sizeName("huge") === DEFAULT_APP_SIZE && sizeBox(undefined).name === DEFAULT_APP_SIZE && !isWidgetSize("toString"),
);
check(
  "catalog text lists every size",
  names.every((n) => sizeCatalogText().includes(`${n} ${sizeBox(n).w}x${sizeBox(n).h}px`)),
);

// ── board ──
check("wide board: fixed cells, as many as fit", boardCols(900).cols === 9 && boardCols(900).fluid === false);
check("exactly four cells is still fixed", boardCols(4 * CELL + 3 * GAP).fluid === false && boardCols(4 * CELL + 3 * GAP).cols === 4);
check("phone board: four fluid columns", boardCols(340).cols === 4 && boardCols(340).fluid === true);
check("slim column: two fluid columns", boardCols(240).cols === 2 && boardCols(240).fluid === true);
check(
  "every size fits a 4-column board once clamped",
  names.every((n) => Math.min(WIDGET_SIZES[n].cols, 4) <= 4),
);
check(
  "narrow box keeps the height, never wider than nominal",
  names.every((n) => narrowBox(n).h === sizeBox(n).h && narrowBox(n).w <= sizeBox(n).w),
);

// ── placement ──
const at = (l, id) => {
  const p = l.find((x) => x.id === id);
  return `${p.c},${p.r}`;
};
const noOverlap = (l) =>
  l.every((a, i) => l.every((b, j) => i >= j || !(a.c < b.c + b.cols && b.c < a.c + a.cols && a.r < b.r + b.rows && b.r < a.r + a.rows)));
const three = [
  { id: "clock", size: "small" },
  { id: "weather", size: "small" },
  { id: "news", size: "wide" },
];
let L = layoutPanels(three, 10);
check(
  "unplaced tiles fill the first free spots in order",
  at(L, "clock") === "0,0" && at(L, "weather") === "2,0" && at(L, "news") === "4,0" && L.every((p) => p.auto),
);
const pinned = [
  { id: "clock", size: "small", at: { c: 6, r: 0 } },
  { id: "weather", size: "small", at: { c: 8, r: 0 } },
  { id: "news", size: "wide", at: { c: 6, r: 2 } },
];
L = layoutPanels(pinned, 10);
check(
  "placed tiles stay exactly where they were put",
  at(L, "clock") === "6,0" && at(L, "weather") === "8,0" && at(L, "news") === "6,2" && L.every((p) => !p.auto),
);
L = layoutPanels([...pinned, { id: "new", size: "chip" }], 10);
check("a new tile does not move the placed ones", at(L, "clock") === "6,0" && at(L, "news") === "6,2" && at(L, "new") === "0,0");
L = layoutPanels(pinned, 4);
check(
  "phone: places that do not fit are re-flowed, top row first",
  noOverlap(L) && L.every((p) => p.c + p.cols <= 4) && L.find((p) => p.id === "news").r > L.find((p) => p.id === "clock").r,
);
L = layoutPanels(
  [
    { id: "a", size: "wide", at: { c: 0, r: 0 } },
    { id: "b", size: "wide", at: { c: 2, r: 0 } },
  ],
  10,
);
check("two tiles saved on the same cells never overlap", noOverlap(L) && at(L, "a") === "0,0" && L.find((p) => p.id === "b").auto);
check("a size wider than the board is clamped", layoutPanels([{ id: "x", size: "panel" }], 4)[0].cols === 4);
const mixed = names.map((n, i) => ({ id: "t" + i, size: n }));
check(
  "every size mixed on any width: no overlap, nothing off the board",
  [2, 4, 5, 7, 12].every((w) => {
    const l = layoutPanels(mixed, w);
    return noOverlap(l) && l.every((p) => p.c >= 0 && p.c + p.cols <= w && p.r >= 0);
  }),
);
check(
  "layout keeps the panels' order and count",
  layoutPanels(mixed, 6)
    .map((p) => p.id)
    .join() === mixed.map((p) => p.id).join(),
);

L = layoutPanels(pinned, 10);
check(
  "isFree: an empty spot is free, a taken one is not",
  isFree(L, { c: 0, r: 0, cols: 2, rows: 2 }, 10) && !isFree(L, { c: 7, r: 1, cols: 2, rows: 2 }, 10),
);
check(
  "isFree: a tile's own cells are free for itself",
  isFree(L, { c: 6, r: 0, cols: 2, rows: 2 }, 10, "clock") && !isFree(L, { c: 6, r: 0, cols: 2, rows: 2 }, 10),
);
check(
  "isFree: off the board is not free",
  !isFree(L, { c: 9, r: 0, cols: 2, rows: 1 }, 10) &&
    !isFree(L, { c: -1, r: 0, cols: 1, rows: 1 }, 10) &&
    !isFree(L, { c: 0, r: -1, cols: 1, rows: 1 }, 10),
);
check("nearestFree: the wanted cell when free", JSON.stringify(nearestFree(L, { cols: 2, rows: 2 }, 0, 0, 10)) === '{"c":0,"r":0}');
check(
  "nearestFree: next to it when taken",
  (() => {
    const s = nearestFree(L, { cols: 2, rows: 2 }, 6, 0, 10);
    return isFree(L, { ...s, cols: 2, rows: 2 }, 10) && s.r === 0;
  })(),
);

// "put news under the other two": the case the order-only board could not do.
const row = [
  { id: "clock", size: "small", at: { c: 0, r: 0 } },
  { id: "weather", size: "small", at: { c: 2, r: 0 } },
  { id: "news", size: "wide", at: { c: 4, r: 0 } },
];
L = layoutPanels(row, 10);
check("below: directly under the target, same column", JSON.stringify(resolveWant(L, "news", "below", "weather", 10)) === '{"c":2,"r":2}');
check("below the first: under it", JSON.stringify(resolveWant(L, "news", "below", "clock", 10)) === '{"c":0,"r":2}');
check("right_of: the cells right after the target", JSON.stringify(resolveWant(L, "clock", "right_of", "news", 10)) === '{"c":8,"r":0}');
check(
  "left_of: taken → the nearest free spot, not on top of a tile",
  (() => {
    const s = resolveWant(L, "news", "left_of", "weather", 10);
    return isFree(L, { ...s, cols: 4, rows: 2 }, 10, "news");
  })(),
);
check("above the top row: nearest free spot, never a negative row", resolveWant(L, "news", "above", "clock", 10).r >= 0);
check("first: top-left when free", JSON.stringify(resolveWant(layoutPanels(pinned, 10), "news", "first", null, 10)) === '{"c":0,"r":0}');
check("last: on a row under everything", resolveWant(L, "clock", "last", null, 10).r >= 2);
// A crowded board: the cells under the target are taken and the closest hole is at the very top.
const crowded = [
  ["clock", { c: 0, r: 13 }, "chip"],
  ["count", { c: 2, r: 0 }, "small"],
  ["a1", { c: 8, r: 0 }, "small"],
  ["a2", { c: 0, r: 1 }, "tall"],
  ["a3", { c: 2, r: 2 }, "large"],
  ["a4", { c: 0, r: 6 }, "banner"],
  ["a5", { c: 6, r: 2 }, "strip"],
  ["a6", { c: 6, r: 3 }, "poster"],
  ["a7", { c: 0, r: 8 }, "panel"],
  ["target", { c: 0, r: 5 }, "chip"],
].map(([id, at, size]) => ({ id, at, size }));
check(
  "below on a crowded board never lands above the target",
  resolveWant(layoutPanels(crowded, 10), "clock", "below", "target", 10).r >= 6,
);
check("above never lands under the target", resolveWant(layoutPanels(crowded, 10), "clock", "above", "a7", 10).r <= 7);
check(
  "unknown tile or target: no move",
  resolveWant(L, "x", "below", "clock", 10) === null && resolveWant(L, "news", "below", "x", 10) === null,
);

// ── master plan ──
const ctx = { apps: [{ id: "weather", name: "Weather" }], openApp: null };
const one = (a) => validatePlan({ actions: [a] }, ctx).actions[0];
check(
  "create_app widget keeps a valid size",
  one({ tool: "create_app", surface: "widget", size: "tall", text: "a list" })?.size === "tall",
);
check(
  "create_app widget drops an unknown size",
  one({ tool: "create_app", surface: "widget", size: "gigantic", text: "x" })?.size === undefined,
);
check("create_app view ignores size", one({ tool: "create_app", surface: "view", size: "tall", text: "x" })?.size === undefined);
check("add_widget app keeps a valid size", one({ tool: "add_widget", app: "weather", title: "W", size: "small" })?.size === "small");
check("add_widget lens keeps a valid size", one({ tool: "add_widget", kind: "count", type: "note", size: "chip" })?.size === "chip");
check("resize_widget kept", one({ tool: "resize_widget", title: "Weather", size: "large" })?.size === "large");
check("resize_widget without a real size dropped", one({ tool: "resize_widget", title: "Weather", size: "bigger" }) === undefined);
check("move_widget relative kept with its target", one({ tool: "move_widget", title: "News", to: "below", of: "Clock" })?.of === "Clock");
check("move_widget relative without a target dropped", one({ tool: "move_widget", title: "News", to: "below" }) === undefined);
check("move_widget first/last kept", one({ tool: "move_widget", title: "News", to: "last" })?.to === "last");
check("move_widget with an unknown place dropped", one({ tool: "move_widget", title: "News", to: "middle" }) === undefined);
check("resize_widget without a title dropped", one({ tool: "resize_widget", size: "large" }) === undefined);

// ── build spec ──
const fresh = specFromRequest({ kind: "create_app", text: "weather tile", surface: "widget", size: "small", app_id: "w1" }, undefined);
check("fresh widget: flagged, sized, Rust", fresh.widget === true && fresh.widgetSize === "small" && fresh.runtime === "rust");
check(
  "fresh widget without a size gets the default",
  specFromRequest({ kind: "create_app", text: "x", surface: "widget", app_id: "w2" }, undefined).widgetSize === DEFAULT_APP_SIZE,
);
const prev = { caps: JSON.stringify({ storage: "own" }), version: "0.1.0", name: "Weather", runtime: "rust" };
const edit = specFromRequest(
  { kind: "modify_app", text: "also show humidity", app_id: "w1", prevWidget: true, prevWidgetSize: "small" },
  prev,
);
check("edited widget stays a widget at its size", edit.widget === true && edit.widgetSize === "small" && edit.runtime === "rust");
const plain = specFromRequest({ kind: "modify_app", text: "dark theme", app_id: "notes", prevWidget: false }, prev);
check("edited full app is not turned into a widget", plain.widget === false && plain.widgetSize === null);
const jsPrev = { ...prev, runtime: "js", caps: JSON.stringify({ storage: "own", runtime: "js" }) };
check(
  "edited JS app pinned as a widget keeps its language",
  specFromRequest({ kind: "modify_app", text: "x", app_id: "j1", prevWidget: true, prevWidgetSize: "wide" }, jsPrev).runtime === "js",
);
check(
  "a full app keeps the tile size it declared",
  specFromRequest({ kind: "modify_app", text: "x", app_id: "n1", prevWidget: false, prevWidgetSize: "large" }, prev).widgetSize === "large",
);

// A tile resized by its edge takes the nearest fixed size that has room (host-web/js/widgets.js).
{
  const { nearestSize } = await import("../../host-web/js/widget-sizes.mjs");
  const { resizedBox } = await import("../../host-web/js/edge-resize.js").catch(() => ({ resizedBox: null }));
  const any = () => true;
  check("an edge dragged two cells right: small becomes wide", nearestSize(4, 2, any, "small") === "wide");
  check("…and two cells down as well: large", nearestSize(4, 4, any, "small") === "large");
  check("a drag that reaches no other size keeps the size", nearestSize(2.4, 2, any, "small") === "small");
  check(
    "on a tie the tile keeps the size it has",
    nearestSize(3, 2, any, "small") === "small" && nearestSize(3, 2, any, "wide") === "wide",
  );
  check(
    "a size with no room is not taken: the tile stays, or takes the nearest that fits",
    nearestSize(6, 2, (n) => n !== "banner", "wide") === "wide" &&
      nearestSize(6, 4, (n) => n !== "panel" && n !== "banner", "small") === "large",
  );
  check("with nothing else fitting, the size it has", nearestSize(6, 6, () => false, "chip") === "chip");
  if (resizedBox) {
    const start = { left: 100, top: 80, width: 400, height: 300 };
    const room = { width: 1000, height: 700, minWidth: 300, minHeight: 220 };
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    check("a window's right edge: the width only", eq(resizedBox(start, "e", 50, 99, room), { ...start, width: 450 }));
    check("its left edge: the right side stays", eq(resizedBox(start, "w", 60, 0, room), { left: 160, top: 80, width: 340, height: 300 }));
    check("its top-left corner: both", eq(resizedBox(start, "nw", -40, -30, room), { left: 60, top: 50, width: 440, height: 330 }));
    check("never smaller than the least size", eq(resizedBox(start, "w", 900, 0, room), { left: 200, top: 80, width: 300, height: 300 }));
    check(
      "never past the room it has",
      resizedBox(start, "se", 5000, 5000, room).width === 900 && resizedBox(start, "se", 5000, 5000, room).height === 620,
    );
    check(
      "never out of the top or the left",
      resizedBox(start, "nw", -5000, -5000, room).left === 0 && resizedBox(start, "nw", -5000, -5000, room).top === 0,
    );
  } else check("the box functions can be loaded outside a browser", false);
}

// ── every tile on a board has an id of its own ──
// Widgets added within the same second got the same id (it was the start of a ulid, which is the time), and the
// board then took two tiles for one: it moved them together and drew one under the other. A first start pins
// its three starter widgets one after the other.
{
  const { createShellLayout } = await import("../shell/layout.ts");
  const home = { id: "ent_home", type: "workspace", data: { name: "home", kind: "home", panels: [] } };
  let n = 0;
  const layout = createShellLayout({
    db: { allApps: () => [] },
    entities: {
      shellSettings: () => ({ id: "ent_shell", data: { active: "home" } }),
      workspaces: () => [home],
      // The same moment every time, as in one second; what follows the time differs, and repeats once.
      ulid: () => "01MB5PW1ZZ" + ["AAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBB", "CCCCCCCCCCCCCCCC"][Math.min(n++, 3)],
      commit: ({ ops }) => {
        for (const op of ops) if (op.kind === "patch" && op.id === home.id) home.data = { ...home.data, ...op.patch };
        return { ok: true };
      },
    },
    storedLang: () => "en",
    syncLang: () => 0,
    LAYOUT_TYPES: new Set(["workspace", "shell"]),
    broadcast: () => {},
    tx: (k) => k,
  });
  for (const id of ["calendar", "units", "clock"]) layout.pinAppWidget({ id, widget: true, nameVi: id });
  const ids = home.data.panels.map((p) => p.id);
  check(
    "three widgets pinned in the same moment get three ids (also when the random part repeats)",
    ids.length === 3 && new Set(ids).size === 3,
    ids.join(","),
  );
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
