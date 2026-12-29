// What moves in the picture: the backdrop, the ground, the obstacles, the dinosaur, the dust and the crash.
import { C, DINO, GROUND, HEADPHONES, RUN_FRAMES, drawRows, newCanvas, paintDino, paintGround, paintObstacles, paintSky, paintSkyline } from "./art.mjs";
import { pixelTexture } from "./stage.mjs";

const BITS = 22;

export const makeWorld = (stage) => {
  const strip = (canvas, speed, order) => {
    const texture = pixelTexture(canvas, true);
    const board = stage.board(texture, canvas.width, canvas.height, order);
    return { texture, board, speed, w: canvas.width, h: canvas.height };
  };
  const sky = strip(paintSky(), 0.03, 0);
  const far = strip(paintSkyline(11, 34, 104, "#1a1c22", "#1e2027"), 0.1, 1);
  const near = strip(paintSkyline(5, 12, 56, "#25272e", "#2a2c34"), 0.24, 2);
  const ground = strip(paintGround(), 1, 3);
  const strips = [sky, far, near, ground];

  const pictures = {};
  for (const [name, frames] of Object.entries(paintObstacles()))
    pictures[name] = frames.map((c) => ({ texture: pixelTexture(c), w: c.width, h: c.height }));
  const pool = Array.from({ length: 12 }, () => {
    const p = pictures.bug[0];
    const b = stage.board(p.texture, p.w, p.h, 5);
    b.show(false);
    return b;
  });

  const sheet = paintDino();
  const dinoTexture = pixelTexture(sheet.canvas);
  dinoTexture.repeat.set(1 / sheet.count, 1);
  const dino = stage.board(dinoTexture, DINO.w, DINO.h, 6);

  const phones = newCanvas(8, 7);
  drawRows(phones.getContext("2d"), HEADPHONES);
  const headphones = stage.board(pixelTexture(phones), 8, 7, 8);
  headphones.show(false);
  const fly = { x: 0, y: 0, vx: 0, vy: 0, on: false };

  // Dust at take-off and landing, splinters at a crash: a fixed set of single pixels, used again and again.
  const dot = (color) => {
    const c = newCanvas(1, 1), g = c.getContext("2d");
    g.fillStyle = color;
    g.fillRect(0, 0, 1, 1);
    return pixelTexture(c);
  };
  const dust = dot(C.shade), spark = dot(C.accent);
  const bits = Array.from({ length: BITS }, () => {
    const board = stage.board(dust, 1, 1, 7);
    board.show(false);
    return { board, x: 0, y: 0, vx: 0, vy: 0, life: 0 };
  });
  let nextBit = 0;
  const burst = (n, x, y, spread, up, texture, size) => {
    for (let i = 0; i < n; i++) {
      const b = bits[nextBit++ % BITS];
      b.x = x;
      b.y = y;
      b.vx = (Math.random() - 0.5) * spread;
      b.vy = Math.random() * up;
      b.life = 0.25 + Math.random() * 0.35;
      b.board.map(texture, size, size);
    }
  };

  let stride = 0, clock = 0, scroll = 0, squash = 0;

  return {
    dust: (g, n) => burst(n, g.dinoX + 13, 1, 90, 50, dust, 1),
    land: () => { squash = 0.07; },
    crash: (g) => {
      burst(14, g.dinoX + 27, g.y + 14, 190, 170, spark, 2);
      Object.assign(fly, { x: g.dinoX + 17, y: g.y + 20, vx: -34, vy: 190, on: true });
    },
    reset: () => {
      fly.on = false;
      for (const b of bits) b.life = 0;
    },
    /** moving: the run is on; dead: the crash pose; time runs on in both, for the dust and the headphones. */
    update(g, dt, { moving, dead, idle, frozen }) {
      const base = stage.ground;
      if (!frozen) clock += dt;
      if (moving) {
        scroll += g.speed * dt;
        stride += (g.speed * dt) / 37; // one cycle of the legs per 37 units, so the feet hold the ground
        squash = Math.max(0, squash - dt);
      }
      for (const s of strips) {
        const x = stage.snap((scroll * s.speed) % s.w);
        s.texture.repeat.x = stage.w / s.w;
        s.texture.offset.x = x / s.w;
        s.board.mesh.scale.x = stage.w;
      }
      ground.board.at(0, base + 1 - GROUND.h);
      far.board.at(0, base + 1);
      near.board.at(0, base + 1);
      sky.board.at(0, Math.max(base + 1, stage.h - sky.h));

      const tick = Math.floor(clock * 8) % 2;
      pool.forEach((b, i) => {
        const o = g.obstacles[g.obstacles.length - 1 - i];
        const on = Boolean(o) && !idle && o.x > -60 && o.x < stage.w;
        b.show(on);
        if (!on) return;
        const p = pictures[o.name][tick];
        b.map(p.texture, p.w, p.h);
        b.at(o.x, base + o.y);
      });

      let pose = "idle";
      if (dead) pose = "dead";
      else if (idle) pose = clock % 3.1 > 2.95 ? "blink" : "idle";
      else if (!g.grounded) pose = g.vy > 0 ? "jump" : "fall";
      else {
        const f = Math.floor(stride * RUN_FRAMES) % RUN_FRAMES;
        pose = `${g.ducking ? "duck" : "run"}${f}`;
      }
      dinoTexture.offset.x = sheet.frames[pose] / sheet.count;
      const low = squash > 0 && g.grounded && !dead ? 2 : 0; // the knees give on landing
      dino.mesh.scale.y = DINO.h - low;
      dino.at(g.dinoX, base + g.y);

      if (fly.on && !frozen) {
        fly.vy -= 620 * dt;
        fly.x += fly.vx * dt;
        fly.y += fly.vy * dt;
        if (fly.y < 0) {
          fly.y = 0;
          fly.vy = fly.vy < -50 ? -fly.vy * 0.42 : 0;
          fly.vx *= 0.5;
        }
      }
      headphones.show(fly.on);
      headphones.at(Math.max(2, fly.x), base + fly.y);

      for (const b of bits) {
        if (b.life > 0 && !frozen) {
          b.life -= dt;
          b.vy -= 420 * dt;
          b.x += b.vx * dt;
          b.y = Math.max(0, b.y + b.vy * dt);
        }
        b.board.show(b.life > 0);
        b.board.at(b.x, base + b.y);
      }
    },
  };
};
