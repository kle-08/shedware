// Every drawing of the game, typed or computed pixel by pixel. No three.js here: this file fills 2D canvases.
import { paintText } from "./font.mjs";

export const C = { bg: "#0c0d10", panel: "#14161b", ink: "#ece7da", shade: "#8f8b80", text: "#a8a498", dim: "#5d5c5a", line: "#34363c", faint: "#1d1f25", accent: "#ffae2b", burnt: "#a8661a" };

// W light, S shade, A accent, B dark accent, K hole, H/h the headphones (h stands proud of the head), E eye, D dim
const COLORS = { W: C.ink, S: C.shade, A: C.accent, B: C.burnt, K: C.bg, D: C.dim, P: C.panel };

export const newCanvas = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

export const drawRows = (g, rows, x = 0, y = 0, colors = COLORS) => {
  rows.forEach((row, r) => {
    for (let i = 0; i < row.length; i++) {
      const color = colors[row[i]];
      if (!color) continue;
      g.fillStyle = color;
      g.fillRect(x + i, y + r, 1, 1);
    }
  });
};

// ---------------------------------------------------------------- the dinosaur: a lean raptor in headphones
export const DINO = { w: 34, h: 26 };

const HEAD_BODY = [
  "...................hhhh...........",
  "..................WHHWWWWW........",
  ".................WWHHWWWWWWWW.....",
  "................AWHHHHWEEWWWWWWW..",
  "................WWHKKHWEKWWWWWWWW.",
  "...............AWWHKKHWWWWWWWWWWW.",
  "...............WWWHHHHWWWWWWWWWWW.",
  "..............AWWWWWWWWWKKKKKKKK..",
  "W.............WWWWWWWWWWWWWWWWW...",
  "WW...........AWWWWWWWSSSSSSSSS....",
  ".WW..........WWWWWWWS.............",
  ".WWW.......AWWWWWWWWS.............",
  "..WWWW.A.AWWWWWWWWWWWWWWW.........",
  "...WWWWWWWWWWWWWWWWWSSS.W.........",
  "....SWWWWWWWWWWWWWWWS..W..........",
  "......SSWWWWWWWWWWWWS.............",
  "........SSSWWWWWWWSS..............",
];
const DEAD_BODY = [
  "..................................",
  "..................WWWWWWWW........",
  ".................WWWWWWWWWWWW.....",
  "................AWWWWWWKWKWWWWWW..",
  "................WWWWWWWWKWWWWWWWW.",
  "...............AWWWWWWWKWKWWWWWWW.",
  "...............WWWWWWWWWWWWWWWWS..",
  "..............AWWWWWWWWKKKKKK.....",
  "..............WWWWWWWWWKKKKK......",
  "W............AWWWWWWWWWWWWKK......",
  "WW...........WWWWWWWWWWWWWWWWW....",
  ".WW........AWWWWWWWWSSSSSSSSS.....",
  ".WWWWW.A.AWWWWWWWWWWWWWW..........",
  "...WWWWWWWWWWWWWWWWWSSWW..........",
  "....SWWWWWWWWWWWWWWWS.............",
  "......SSWWWWWWWWWWWWS.............",
  "........SSSWWWWWWWSS..............",
];
const DUCK_BODY = [
  "......................hhhh........",
  "............A..A..A..WHHWWWWW.....",
  "W......A.AWWWWWWWWWWWWHHWWWWWWWW..",
  "WWW...AWWWWWWWWWWWWWWHHHHWEEWWWWWW",
  ".WWWWWWWWWWWWWWWWWWWWHKKHWEKWWWWWW",
  "...WWWWWWWWWWWWWWWWWWHKKHWWWWWWWWW",
  ".....SWWWWWWWWWWWWWWWHHHHWWKKKKKK.",
  ".......SSWWWWWWWWWSSSWWWWWWWWWWW..",
  ".........SSSWWWWSS....SSSSSSSSS...",
];
export const HEADPHONES = [
  ".AAAA...",
  "AA..AA..",
  "A....A..",
  "AAA..AAA",
  "AKA..AKA",
  "AKA..AKA",
  "AAA..AAA",
];

const alive = { ...COLORS, H: C.accent, h: C.accent, E: C.bg };
const blink = { ...alive, E: C.shade };

const limb = (g, x0, y0, x1, y1, thick, color) => {
  const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2) || 1;
  g.fillStyle = color;
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
    g.fillRect(Math.round(x - thick / 2), Math.round(y - 0.5), thick, 1);
  }
};
/** A bird's leg: thigh to the knee in front, shin back to the ankle, a foot. (fx, fy) is where the foot is. */
const leg = (g, hx, hy, fx, fy, color) => {
  const kx = (hx + fx) / 2 + 2.6, ky = (hy + fy) / 2 - 0.6;
  limb(g, hx, hy, kx, ky, 4, color);
  limb(g, kx, ky, fx, fy, 2, color);
  g.fillStyle = color;
  g.fillRect(Math.round(fx - 1), Math.round(fy), 4, 1);
};
const runLeg = (g, hx, hy, phase, reach, floor, color) => {
  const p = ((phase % 1) + 1) % 1;
  // Half the cycle the foot is on the ground, sliding back; the other half it swings forward, lifted.
  const x = p < 0.5 ? reach - p * 4 * reach : -reach + (p - 0.5) * 4 * reach;
  const lift = p < 0.5 ? 0 : Math.sin((p - 0.5) * 2 * Math.PI) * 4.4;
  leg(g, hx, hy, hx + x, floor - lift, color);
};

export const RUN_FRAMES = 8;
const FLOOR = DINO.h - 1;

/** One canvas with every pose in a row, and the column of each. */
export const paintDino = () => {
  const names = ["idle", "blink", "jump", "fall", "dead"];
  for (let i = 0; i < RUN_FRAMES; i++) names.push(`run${i}`, `duck${i}`);
  const canvas = newCanvas(DINO.w * names.length, DINO.h);
  const g = canvas.getContext("2d");
  const frames = {};
  names.forEach((name, i) => {
    frames[name] = i;
    g.save();
    g.translate(i * DINO.w, 0);
    const n = Number(name.slice(-1)) || 0;
    if (name.startsWith("run")) {
      const bob = n % 4 === 1 || n % 4 === 2 ? 1 : 0;
      runLeg(g, 14, 17 + bob, n / RUN_FRAMES + 0.5, 4.6, FLOOR, C.shade);
      drawRows(g, HEAD_BODY, 0, 1 + bob, alive);
      runLeg(g, 12, 17 + bob, n / RUN_FRAMES, 4.6, FLOOR, C.ink);
    } else if (name.startsWith("duck")) {
      const bob = n % 4 === 1 || n % 4 === 2 ? 1 : 0;
      runLeg(g, 15, 20, n / RUN_FRAMES + 0.5, 4.6, FLOOR, C.shade);
      drawRows(g, DUCK_BODY, 0, 12 + bob, alive);
      runLeg(g, 12, 20, n / RUN_FRAMES, 4.6, FLOOR, C.ink);
    } else if (name === "jump" || name === "fall") {
      const up = name === "jump";
      leg(g, 15, 17, up ? 13 : 19, up ? 23 : 24, C.shade);
      drawRows(g, HEAD_BODY, 0, 1, alive);
      leg(g, 12, 17, up ? 8 : 13, up ? 24 : 25, C.ink);
    } else {
      leg(g, 15, 18, 17, FLOOR, C.shade);
      drawRows(g, name === "dead" ? DEAD_BODY : HEAD_BODY, 0, 1, name === "blink" ? blink : alive);
      leg(g, 11, 18, 10, FLOOR, C.ink);
    }
    g.restore();
  });
  return { canvas, frames, count: names.length };
};

// ---------------------------------------------------------------- the obstacles
const BUG_TOP = [
  "A..A............",
  ".A..A...AAAAA...",
  "..A..A.AAKAAAA..",
  "..AAAAAAAKAABAA.",
  ".AAAAAKAAKABBAAA",
  ".AKAAAKAAKAAAAAA",
  ".AAAAAKABKAAABAA",
  "..AAAAKAAAKAAAA.",
];
const BUG_LEGS = [
  ["...A..A...A..A..", "..A...A...A...A.", "..A..A.....A..A."],
  ["....A.A...A.A...", "....A..A.A..A...", "...A...A.A...A.."],
];
const HALF_BRACE = [
  ".....AAAA",
  "...AAAAAA",
  "..AAAAB..",
  "..AAAB...",
  "..AAAB...",
  "..AAAB...",
  "..AAAB...",
  "..AAAB...",
  ".AAAB....",
  "AAAB.....",
];
const BRACE = [...HALF_BRACE, ...[...HALF_BRACE].reverse()];
const mirror = (rows) => rows.map((r) => [...r].reverse().join(""));

const paintMerge = (g) => {
  g.fillStyle = C.shade;
  g.fillRect(0, 0, 33, 21);
  g.fillStyle = C.panel;
  g.fillRect(1, 1, 31, 20);
  const less = ["..A", ".A.", "A..", ".A.", "..A"], equal = ["...", "WWW", "...", "WWW", "..."];
  for (let i = 0; i < 7; i++) {
    drawRows(g, less, 3 + i * 4, 2);
    drawRows(g, equal, 3 + i * 4, 8);
    drawRows(g, mirror(less), 3 + i * 4, 14);
  }
};
const paintCard = (g, code, solid, frame) => {
  g.fillStyle = C.accent;
  g.fillRect(0, 0, 27, 16);
  if (!solid) {
    g.fillStyle = C.panel;
    g.fillRect(1, 4, 25, 11);
  }
  g.fillStyle = C.bg; // the dots and the edge of a window's title bar
  for (const x of [2, 4, 6]) g.fillRect(x, 1, 1, 2);
  if (solid) g.fillRect(1, 4, 25, 1);
  paintText(g, code, 5, 6, solid ? C.bg : C.accent);
  g.fillStyle = C.burnt; // the wake behind it
  [[3, 6], [8, 9], [12, 4]].forEach(([y, len], i) => g.fillRect(29 + ((frame + i) % 2) * 2, y, len - frame * 2, 1));
};

/** Two frames of each obstacle: { name: [canvas, canvas] }. */
export const paintObstacles = () => {
  const make = (w, h, paint) => [0, 1].map((frame) => {
    const c = newCanvas(w, h);
    paint(c.getContext("2d"), frame);
    return c;
  });
  const bugs = (n) => (g, frame) => {
    for (let i = 0; i < n; i++) drawRows(g, [...BUG_TOP, ...BUG_LEGS[(frame + i) % 2]], i * 18, 0);
  };
  return {
    bug: make(16, 11, bugs(1)),
    bugs: make(34, 11, bugs(2)),
    swarm: make(52, 11, bugs(3)),
    brace: make(9, 20, (g) => drawRows(g, BRACE)),
    braces: make(23, 20, (g) => { drawRows(g, BRACE); drawRows(g, mirror(BRACE), 14); }),
    merge: make(33, 21, paintMerge),
    e404: make(40, 16, (g, f) => paintCard(g, "404", false, f)),
    e500: make(40, 16, (g, f) => paintCard(g, "500", true, f)),
  };
};

// ---------------------------------------------------------------- the place it runs through
const random = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

/** Stars that are punctuation. */
export const paintSky = () => {
  const c = newCanvas(512, 256), g = c.getContext("2d"), rnd = random(7), marks = ".;:*+'`,.";
  for (let i = 0; i < 46; i++) paintText(g, marks[Math.floor(rnd() * marks.length)], Math.floor(rnd() * 500), Math.floor(rnd() * 246), rnd() < 0.3 ? C.line : "#26282f");
  return c;
};

/** A skyline of source files, seen the way an editor's minimap shows them: indented bars, one tower a file. */
export const paintSkyline = (seed, minH, maxH, bar, edge) => {
  const c = newCanvas(512, 112), g = c.getContext("2d"), rnd = random(seed);
  let x = 4;
  while (x < 480) {
    const w = 22 + Math.floor(rnd() * 26), h = minH + Math.floor(rnd() * (maxH - minH));
    g.fillStyle = C.bg;
    g.fillRect(x, 112 - h, w, h);
    g.fillStyle = edge;
    g.fillRect(x, 112 - h, w, 1);
    g.fillRect(x, 112 - h, 1, h);
    g.fillRect(x + w - 1, 112 - h, 1, h);
    let indent = 0;
    for (let y = 112 - h + 4; y < 109; y += 3) {
      if (rnd() < 0.16) { indent = 0; continue; }
      const room = w - 8 - indent * 3, len = Math.max(2, Math.floor(rnd() * room));
      g.fillStyle = bar;
      g.fillRect(x + 4 + indent * 3, y, len, 1);
      if (len < room - 6 && rnd() < 0.4) g.fillRect(x + 6 + indent * 3 + len, y, 3, 1);
      indent = Math.max(0, Math.min(3, indent + (rnd() < 0.5 ? 1 : -1)));
    }
    x += w + 3 + Math.floor(rnd() * 16);
  }
  return c;
};

const LOG = [
  "fix: typo", "wip", "feat: add dino", "fix the fix", "revert \"wip\"", "chore: bump deps", "works on my machine",
  "refactor: rename x to y", "todo: remove this", "hotfix (friday 17:58)", "docs: explain nothing", "test: skip flaky test",
  "final", "final-2", "perf: delete code", "merge branch 'main'", "ci: please pass", "style: tabs to spaces",
];
export const GROUND = { w: 1024, h: 160 };
/** The ground line, and under it the strata: lanes of a git graph, dimmer with depth. */
export const paintGround = () => {
  const c = newCanvas(GROUND.w, GROUND.h), g = c.getContext("2d"), rnd = random(21);
  g.fillStyle = C.shade;
  g.fillRect(0, 0, GROUND.w, 1);
  for (let i = 0; i < 90; i++) {
    g.fillStyle = rnd() < 0.3 ? C.dim : C.line;
    g.fillRect(Math.floor(rnd() * 1016), 2 + Math.floor(rnd() * 5), 1 + Math.floor(rnd() * 6), 1);
  }
  const tones = [[C.line, "#55555a"], ["#2a2c32", "#404247"], ["#22242a", "#33353a"], ["#1d1f25", "#2a2c31"], ["#191b20", "#222429"], ["#16181c", "#1c1e23"]];
  tones.forEach(([line, text], lane) => {
    const y = 14 + lane * 24;
    g.fillStyle = line;
    g.fillRect(0, y, GROUND.w, 1);
    let x = 12 + lane * 37;
    while (x < 1000) {
      const hash = Math.floor(rnd() * 0xfffffff).toString(16).padStart(7, "0");
      const words = `${hash} ${LOG[Math.floor(rnd() * LOG.length)]}`;
      if (x + words.length * 6 > 1012) break;
      g.fillStyle = text;
      g.fillRect(x - 1, y - 2, 3, 5);
      g.fillRect(x - 2, y - 1, 5, 3);
      g.fillStyle = C.bg;
      g.fillRect(x, y - 1, 1, 3);
      g.fillRect(x - 1, y, 3, 1);
      paintText(g, words, x + 6, y + 5, text);
      const end = x + words.length * 6 + 14;
      if (lane < tones.length - 1 && rnd() < 0.45) { // a branch that leaves for the lane below
        g.fillStyle = line;
        for (let i = 0; i < 24; i++) g.fillRect(end - 6 + Math.floor(i / 2), y + i, 1, 1);
      }
      x = end + 12 + Math.floor(rnd() * 60);
    }
  });
  return c;
};

// ---------------------------------------------------------------- icons, one pixel thin
export const ICONS = {
  sound: ["....WW.....", "...W.W...W.", "..W..W....W", "WWW..W.W..W", "W....W..W.W", "W....W..W.W", "W....W..W.W", "WWW..W.W..W", "..W..W....W", "...W.W...W.", "....WW....."],
  muted: ["....WW.....", "...W.W.....", "..W..W.....", "WWW..W.W..W", "W....W.W..W", "W....W..WW.", "W....W..WW.", "WWW..W.W..W", "..W..W.W..W", "...W.W.....", "....WW....."],
  pause: ["...........", ".WWW...WWW.", ".W.W...W.W.", ".W.W...W.W.", ".W.W...W.W.", ".W.W...W.W.", ".W.W...W.W.", ".W.W...W.W.", ".W.W...W.W.", ".WWW...WWW.", "..........."],
  play: ["..W........", "..WWW......", "..W..WW....", "..W....WW..", "..W......W.", "..W.......W", "..W......W.", "..W....WW..", "..W..WW....", "..WWW......", "..W........"],
  duck: ["...........", ".....W.....", ".....W.....", ".....W.....", ".....W.....", ".W...W...W.", "..W..W..W..", "...W.W.W...", "....WWW....", ".....W.....", ".WWWWWWWWW."],
};
