// The rules of the run: no three.js here. Lengths are art pixels, times are seconds, y = 0 is the ground.

export const GRAVITY = 1094;
export const JUMP = 350; // a held jump tops out at 56
const CUT = 150; // letting go early keeps at most this much upward speed...
const CUT_FROM = 14; // ...but never below this height, so a tap still hops 24
const FAST_FALL = -430;
const BUFFER = 0.12; // a press this long before landing still counts
const MIN_GAP = 0.82; // longer than a whole jump (0.64 s) plus time to take off again

export const DINO_W = 32;
const STAND = [{ x: 9, y: 1, w: 11, h: 14 }, { x: 17, y: 13, w: 12, h: 10 }];
const DUCK = [{ x: 7, y: 0, w: 24, h: 11 }];

/** w, h: what is drawn. y: how high it flies. from: the score at which it may appear. f: its speed against the ground. */
export const KINDS = {
  bug: { w: 16, h: 11, y: 0, from: 0, f: 1, weight: 3, group: "bug" },
  brace: { w: 9, h: 20, y: 0, from: 0, f: 1, weight: 3, group: "brace" },
  bugs: { w: 34, h: 11, y: 0, from: 60, f: 1, weight: 2, group: "bug" },
  braces: { w: 23, h: 20, y: 0, from: 90, f: 1, weight: 2, group: "brace" },
  merge: { w: 33, h: 21, y: 0, from: 40, f: 1, weight: 3, group: "merge" },
  swarm: { w: 52, h: 11, y: 0, from: 300, f: 1, weight: 1.5, group: "bug" },
  e404: { w: 27, h: 16, y: 16, from: 130, f: 1.12, weight: 2.4, group: "card" },
  e500: { w: 27, h: 16, y: 16, from: 220, f: 1.12, weight: 2, group: "card" },
};

/** Whether a full jump gets over this thing at this speed, with a margin for a human thumb. */
export const clearable = (k, v) => {
  if (k.y > 0) return true; // ducked, not jumped
  const above = 2 * Math.sqrt((2 * ((JUMP * JUMP) / (2 * GRAVITY) - (k.h - 1))) / GRAVITY);
  return (k.w - 2 + STAND[0].w) / v + 0.09 <= above;
};

export const makeGame = (viewW) => {
  const g = { viewW, dinoX: 14, events: [] };
  resizeGame(g, viewW);
  resetGame(g);
  return g;
};

/** The top speed follows how far ahead the player can see: a narrow phone must not ask for faster reactions. */
export const resizeGame = (g, viewW) => {
  g.viewW = viewW;
  const x = Math.round(Math.min(44, Math.max(10, viewW * 0.08)));
  g.dinoX = x;
  const ahead = Math.max(110, viewW - x - DINO_W);
  g.v0 = Math.min(150, Math.max(100, ahead / 1.25));
  g.vMax = Math.max(g.v0 + 40, Math.min(340, ahead / 0.6));
};

export const resetGame = (g) => {
  Object.assign(g, {
    time: 0, dist: 0, score: 0, points: 0, speed: g.v0, y: 0, vy: 0, grounded: true,
    jumpHeld: false, cutDone: true, buffer: 0, duckHeld: g.duckHeld || false, ducking: false,
    obstacles: [], next: null, lastGroup: "", sameGroup: 0, killer: null, nextId: 1,
  });
  g.events.length = 0;
};

const takeOff = (g) => {
  g.vy = JUMP;
  g.grounded = false;
  g.ducking = false;
  g.buffer = 0;
  g.cutDone = false;
  g.events.push("jump");
};

export const pressJump = (g) => {
  g.jumpHeld = true;
  if (g.grounded) takeOff(g);
  else g.buffer = BUFFER;
};
export const releaseJump = (g) => { g.jumpHeld = false; };
export const setDuck = (g, on) => {
  if (on && !g.duckHeld && g.grounded) g.events.push("duck");
  if (on) g.buffer = 0;
  g.duckHeld = on;
};

const pickNext = (g, rand) => {
  const fits = Object.entries(KINDS).filter(([, k]) =>
    g.score >= k.from && clearable(k, g.speed) && !(k.group === g.lastGroup && g.sameGroup >= 2));
  let r = rand() * fits.reduce((s, [, k]) => s + k.weight, 0);
  const [name, k] = fits.find(([, f]) => (r -= f.weight) <= 0) || fits[0];
  g.sameGroup = k.group === g.lastGroup ? g.sameGroup + 1 : 1;
  g.lastGroup = k.group;
  const loose = 1.1 - 0.6 * Math.min(1, g.time / 90); // the breathing room shrinks, the minimum never does
  return { name, gap: MIN_GAP + rand() * loose };
};

/** Spawning is decided in TIME at the dinosaur, so a gap that is fair stays fair at any speed. */
const spawn = (g, rand) => {
  if (g.time < 0.8) return;
  g.next ||= pickNext(g, rand);
  const k = KINDS[g.next.name];
  const x = g.viewW + 12;
  const last = g.obstacles[g.obstacles.length - 1];
  const clear = last ? (last.x + last.w - g.dinoX) / (g.speed * last.f) : -9;
  if ((x - g.dinoX - DINO_W) / (g.speed * k.f) < clear + g.next.gap) return;
  g.obstacles.push({ id: g.nextId++, name: g.next.name, x, y: k.y, w: k.w, h: k.h, f: k.f });
  g.next = null;
};

const hits = (g) => {
  const boxes = g.ducking ? DUCK : STAND;
  return g.obstacles.find((o) => boxes.some((b) => {
    const bx = g.dinoX + b.x, by = g.y + b.y;
    return bx < o.x + o.w - 1 && bx + b.w > o.x + 1 && by < o.y + o.h - 1 && by + b.h > o.y + 1;
  }));
};

const move = (g, dt) => {
  if (g.grounded) {
    g.ducking = g.duckHeld;
    return;
  }
  g.buffer = Math.max(0, g.buffer - dt);
  if (g.duckHeld) g.vy = Math.min(g.vy, FAST_FALL);
  else if (!g.jumpHeld && !g.cutDone && g.y >= CUT_FROM) {
    g.vy = Math.min(g.vy, CUT);
    g.cutDone = true;
  }
  g.y += g.vy * dt - 0.5 * GRAVITY * dt * dt;
  g.vy -= GRAVITY * dt;
  if (g.y > 0) return;
  g.y = 0;
  g.vy = 0;
  g.grounded = true;
  g.ducking = g.duckHeld;
  if (g.buffer > 0) takeOff(g);
  else g.events.push("land");
};

/** One small step. Returns false once the run is over. */
export const step = (g, dt, rand = Math.random) => {
  g.time += dt;
  const target = g.v0 + (g.vMax - g.v0) * (1 - Math.exp(-g.time / 70));
  g.speed += Math.max(-60 * dt, Math.min(12 * dt, target - g.speed));
  g.dist += g.speed * dt;
  g.points += g.speed * dt * 0.075;
  const score = Math.floor(g.points);
  if (Math.floor(score / 100) > Math.floor(g.score / 100)) g.events.push("point");
  g.score = score;
  move(g, dt);
  for (const o of g.obstacles) o.x -= g.speed * o.f * dt;
  // Kept a while after it left the screen: the next gap is measured from it.
  if (g.obstacles.length && g.obstacles[0].x < -700) g.obstacles.shift();
  spawn(g, rand);
  const hit = hits(g);
  if (!hit) return true;
  g.killer = hit;
  g.events.push("die");
  return false;
};
