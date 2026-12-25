// Where the chat panel is and how large (host-web/js/chat-place.js): the rules the shell lays it out by.
//   node orchestrator/tests/chat-place-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const { CHAT_MIN, DOCK_SNAP_PX, chatBox, dockAt, dockOf, dockedSize, floatOf, floatRect, mergeChat } =
  await import("../../host-web/js/chat-place.js");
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

// The distance from an edge within which a dropped panel docks: 28 px, and not one more.
ok(
  DOCK_SNAP_PX === 28 &&
    dockAt(28, 400, area) === "left" &&
    dockAt(29, 400, area) === "float" &&
    dockAt(area.width - 28, 400, area) === "right" &&
    dockAt(area.width - 29, 400, area) === "float" &&
    dockAt(600, area.height - 28, area) === "bottom" &&
    dockAt(600, area.height - 29, area) === "float",
  "a panel docks when dropped within 28 px of an edge, and floats one pixel further in",
);

// A change laid over the stored sizes: the sides it does not name are kept.
ok(
  eq(mergeChat({ width: 400, height: 250, float: { x: 0, y: 0, w: 300, h: 400 } }, { width: 320 }), {
    width: 320,
    height: 250,
    float: { x: 0, y: 0, w: 300, h: 400 },
  }) &&
    eq(mergeChat({ width: 400, float: { x: 0, w: 300 } }, { float: { w: 350 } }), { width: 400, float: { x: 0, w: 350 } }) &&
    eq(mergeChat(undefined, { height: 200 }), { height: 200, float: {} }) &&
    eq(mergeChat("junk", null), { float: {} }),
  "a change of one side keeps the others, whatever was stored",
);

// The orchestrator keeps the sizes the same way (shell/layout.ts): a device sends the side it changed, and a
// change the assistant works out from the settings is made from the settings as they are.
{
  const { createShellLayout } = await import("../shell/layout.ts");
  const shell = {
    id: "ent_shell",
    type: "shell",
    data: { dock: "right", chat: { width: 400, height: 250, float: { x: 0, y: 0, w: 300, h: 400 } } },
  };
  const events = [];
  const entities = {
    shellSettings: () => shell,
    workspaces: () => [],
    get: ({ id }) => ({ entity: id === shell.id ? shell : null }),
    commit: ({ ops }) => {
      for (const op of ops) if (op.kind === "patch" && op.id === shell.id) shell.data = { ...shell.data, ...op.patch };
      return { ok: true };
    },
  };
  const layout = createShellLayout({
    db: { allApps: () => [] },
    entities,
    storedLang: () => "en",
    syncLang: () => 0,
    LAYOUT_TYPES: new Set(["workspace", "shell"]),
    broadcast: (m) => events.push(m),
    tx: (k) => k,
  });
  // A device that last saw the sizes long ago drags the column wider: it sends the width, nothing else.
  const r = layout.handleShellCommit({ ops: [{ kind: "patch", id: shell.id, patch: { chat: { width: 320 } } }] });
  ok(
    r.ok && eq(shell.data.chat, { width: 320, height: 250, float: { x: 0, y: 0, w: 300, h: 400 } }),
    "a device's change of one side is laid over the stored sizes, not written in their place",
    JSON.stringify(shell.data.chat),
  );
  layout.handleShellCommit({ ops: [{ kind: "patch", id: shell.id, patch: { dock: "float", chat: { float: { x: 1, w: 350 } } } }] });
  ok(
    shell.data.dock === "float" && eq(shell.data.chat, { width: 320, height: 250, float: { x: 1, y: 0, w: 350, h: 400 } }),
    "…and so is a change inside the floating box",
    JSON.stringify(shell.data),
  );
  ok(eq(events.at(-1), { type: "shell-change", keys: ["dock", "chat"] }), "the devices are told which settings changed");
  // patchShell with a function: it is given the settings as they are, and what it returns is written.
  events.length = 0;
  let seen = null;
  layout.patchShell((current) => {
    seen = current;
    return { dock: "bottom", chat: { ...current.chat, height: 180 } };
  });
  ok(
    seen && seen.dock === "float" && shell.data.dock === "bottom" && shell.data.chat.height === 180 && shell.data.chat.width === 320,
    "a change made from the settings as they are is given them and written",
    JSON.stringify(shell.data),
  );
  ok(eq(events, [{ type: "shell-change", keys: ["dock", "chat"] }]), "…and the devices are told its keys");
  // A change that comes out as nothing writes nothing and tells nobody (an event with no keys made every
  // device redraw its whole stage).
  events.length = 0;
  const before = JSON.stringify(shell.data);
  layout.patchShell(() => ({}));
  ok(events.length === 0 && JSON.stringify(shell.data) === before, "a change that comes out as nothing is not written and not announced");
  layout.patchShell({ dock: "right" });
  ok(shell.data.dock === "right" && events.length === 1, "a plain patch is written as before");
}

// The look gate's check that a look leaves the panel where the settings put it (host-web/e2e/look-chat.mjs).
{
  const { CHAT_ASKS, chatProblems } = await import("../../host-web/e2e/look-chat.mjs");
  const work = { left: 0, top: 87, width: 1440, height: 813 };
  const [floating, column, strip] = CHAT_ASKS;
  ok(
    chatProblems(floating, { left: 8, top: 95, width: 320, height: 300, area: work }).length === 0 &&
      chatProblems(column, { left: 1090, top: 87, width: 350, height: 813, area: work }).length === 0 &&
      chatProblems(strip, { left: 0, top: 540, width: 1440, height: 360, area: work }).length === 0,
    "look check: a panel where the settings put it, in each place, is no problem",
  );
  // What a real look did: the lower right corner at one size, whatever was asked.
  const pinned = { left: 1040, top: 288, width: 400, height: 612, area: work };
  const said = chatProblems(floating, pinned);
  ok(
    said.length === 1 && /400px wide where 320px/.test(said[0]) && /612px high where 300px/.test(said[0]) && /does not float/.test(said[0]),
    "look check: a panel pinned to a corner at one size is named, with what was measured",
    said[0]?.slice(0, 200),
  );
  ok(
    /Remove every rule and every line of code/.test(said[0] || "") && /#may/.test(said[0] || ""),
    "…and the look is told what to take out",
  );
  ok(
    /takes the height of the work area/.test(chatProblems(column, { ...pinned, width: 350 })[0] || ""),
    "look check: a column that is not as tall as the work area is named",
  );
  ok(chatProblems(column, null).length === 1, "look check: a page with no chat panel is a problem");
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
