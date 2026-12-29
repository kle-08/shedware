// Words, numbers and buttons. Everything the player reads is here, in English.
import { C, ICONS, drawRows, newCanvas } from "./art.mjs";
import { CHAR_W, paintText, textWidth } from "./font.mjs";

const PANEL = { w: 178, h: 112 };
const LINE = 10;
const MARGIN = 8;
const pad = (n) => String(n).padStart(5, "0");

const KEYS = [["SPACE/UP", "jump"], ["hold", "jump higher"], ["DOWN", "duck"], ["P / M", "pause / mute"]];
const TOUCH = [["TAP", "jump"], ["hold", "jump higher"], ["SWIPE DOWN", "duck"]];

/** The last words of a run, by what it ran into. At most 27 letters a line. */
const REASONS = {
  bug: "BugError: not a feature",
  bugs: "BugError: 2 bugs, 0 fixes",
  swarm: "BugError: it's a swarm",
  brace: "SyntaxError: unexpected '{'",
  braces: "SyntaxError: unexpected '}'",
  merge: "CONFLICT: merge failed",
  e404: "HTTP 404: dino not found",
  e500: "HTTP 500: dino went down",
};

export const makeHud = (stage) => {
  const score = stage.paper(newCanvas(84, 8), 20);
  const icon = () => stage.paper(newCanvas(11, 11), 20);
  const mute = icon(), pause = icon();
  const duck = stage.paper(newCanvas(34, 26), 20);
  const panel = stage.paper(newCanvas(PANEL.w, PANEL.h), 21);

  const place = () => {
    const top = stage.h - MARGIN;
    score.at(stage.w - MARGIN - 83, top - 9);
    mute.at(MARGIN, top - 11);
    pause.at(MARGIN + 25, top - 11);
    duck.at(stage.w - MARGIN - 34, Math.min(MARGIN, stage.ground - 32));
  };

  /** Lines of [text, colour] pairs, painted from the top left of the panel. */
  const paintLines = (g, lines, x, y) => {
    for (const line of lines) {
      let cx = x;
      for (const [text, color] of line) {
        paintText(g, text, cx, y, color);
        cx += text.length * CHAR_W;
      }
      y += LINE;
    }
  };
  const sheet = (g, w, h) => {
    g.fillStyle = C.bg;
    g.fillRect(5, 0, w - 5, h); // the first columns stay clear: in a low window the dinosaur's nose is there
  };
  const box = (g, w, h, title) => {
    g.fillStyle = C.dim;
    g.fillRect(0, 0, w, h);
    g.fillStyle = C.panel;
    g.fillRect(1, 1, w - 2, 11);
    g.fillStyle = C.bg;
    g.fillRect(1, 13, w - 2, h - 14);
    paintText(g, title, 6, 3, C.shade);
    g.fillStyle = C.accent;
    g.fillRect(w - 9, 5, 4, 4);
  };

  /** Centres the panel over the sky; when the window is too low for that, beside the dinosaur. */
  const putPanel = (w, h, dinoRight) => {
    const floor = stage.ground + 34, ceiling = stage.h - 24, room = ceiling - floor;
    let x = Math.round((stage.w - w) / 2), y;
    if (room >= h) y = Math.round(floor + (room - h) * (stage.h > stage.w ? 0.45 : 0.6));
    else {
      y = Math.max(2, Math.min(ceiling - h, stage.ground + 4));
      x = Math.max(x, Math.min(dinoRight + 6, Math.floor(stage.w - w - 3)));
    }
    panel.at(Math.max(2, x), y - (PANEL.h - h)); // the painted part sits at the top of the canvas
  };

  const hitBox = (board, w, h) => {
    const p = board.mesh.position, need = 44 / stage.css; // a finger wants 44 CSS pixels
    const mx = Math.max(0, (Math.min(need, 25 + (need - 25) * 0.5) - w) / 2), my = Math.max(0, (need - h) / 2);
    return (x, y) => x >= p.x - mx && x <= p.x + w + mx && y >= p.y - my && y <= p.y + h + my;
  };

  return {
    place,
    /** Which button is at this place (units from the bottom left), or null. */
    button(x, y, touch) {
      if (hitBox(mute, 11, 11)(x, y)) return "mute";
      if (hitBox(pause, 11, 11)(x, y)) return "pause";
      if (touch && hitBox(duck, 34, 26)(x, y)) return "duck";
      return null;
    },
    update({ mode, game, best, record, muted, touch, duckDown, clock, modeTime, flash, count }) {
      const lit = flash > 0 && Math.floor(flash * 8) % 2 === 0;
      const now = pad(game.score), hi = `HI ${pad(best)} `;
      score.paint(`${hi}${now}${lit}`, (g) => {
        paintText(g, hi, 0, 0, C.shade);
        paintText(g, now, hi.length * CHAR_W, 0, lit ? C.accent : C.ink);
      });
      const tint = { W: C.text };
      mute.paint(muted, (g) => drawRows(g, muted ? ICONS.muted : ICONS.sound, 0, 0, tint));
      const canPause = mode === "run" || mode === "count" || mode === "paused";
      pause.show(canPause);
      pause.paint(mode === "paused", (g) => drawRows(g, mode === "paused" ? ICONS.play : ICONS.pause, 0, 0, tint));
      duck.show(touch);
      duck.paint(duckDown, (g) => {
        g.fillStyle = duckDown ? C.accent : C.dim;
        g.fillRect(1, 0, 32, 26);
        g.fillRect(0, 1, 34, 24);
        g.fillStyle = C.bg;
        g.fillRect(1, 1, 32, 24);
        drawRows(g, ICONS.duck, 12, 2, { W: duckDown ? C.accent : C.text });
        paintText(g, "DUCK", 6, 16, duckDown ? C.accent : C.text);
      });

      const right = game.dinoX + 32;
      const cursor = Math.floor(clock * 2) % 2 ? "_" : " ";
      panel.show(mode !== "run");
      if (mode === "ready") {
        const rows = touch ? TOUCH : KEYS, w = 156, h = 40 + rows.length * LINE + 10;
        const go = touch ? "> TAP to run" : "> SPACE to run";
        panel.paint(`ready${touch}${cursor}`, (g) => {
          sheet(g, w, h);
          const x = Math.floor((w - textWidth("DINO.DEV", 3)) / 2);
          paintText(g, "DINO", x, 3, C.ink, 3);
          paintText(g, ".DEV", x + 72, 3, C.accent, 3);
          paintLines(g, rows.map(([key, what]) => [[key.padEnd(12), C.ink], [what, C.text]]), x, 32);
          paintLines(g, [[[go + cursor, C.accent]]], x, 36 + rows.length * LINE);
        });
        putPanel(w, h, right);
      } else if (mode === "paused") {
        const w = 150, h = 40;
        const go = touch ? "> TAP to resume" : "> P to resume";
        panel.paint(`paused${touch}${cursor}`, (g) => {
          box(g, w, h, "paused");
          paintLines(g, [[["[1]+  Stopped   dino", C.ink]], [[go + cursor, C.accent]]], 6, 18);
        });
        putPanel(w, h, right);
      } else if (mode === "count") {
        panel.paint(`count${count}`, (g) => {
          paintText(g, String(count), 4, 3, C.accent, 3);
        });
        putPanel(23, 27, right);
      } else if (mode === "dead") {
        const w = PANEL.w, lines = [
          [["Segmentation fault", C.ink]],
          [[REASONS[game.killer?.name] || "Error: unknown", C.accent]],
          [[`  at dino.js:${game.score}`, C.shade]],
          [],
          [["score ", C.text], [pad(game.score), C.ink], ...(record ? [["  new best!", C.accent]] : [["  best ", C.text], [pad(best), C.ink]])],
          [[`${touch ? "> TAP" : "> SPACE"} to restart`, C.accent]],
        ];
        const h = 18 + lines.length * LINE + 4;
        // It prints like a terminal: a line every few hundredths of a second, then the cursor waits.
        const printed = Math.min(lines.length, 1 + Math.floor(modeTime / 0.05));
        const end = printed === lines.length ? cursor : "";
        panel.paint(`dead${touch}${printed}${end}${game.score}${game.killer?.id}${best}`, (g) => {
          box(g, w, h, "dino.js: exit code 139");
          const out = lines.slice(0, printed).map((l) => [...l]);
          if (end) out[out.length - 1].push([end, C.accent]);
          paintLines(g, out, 6, 18);
        });
        putPanel(w, h, right);
      }
    },
  };
};
