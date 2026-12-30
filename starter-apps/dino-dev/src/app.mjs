// DINO.DEV: an endless runner for people who write code. This file joins the parts and runs the loop.
//   rules.mjs  the run itself (no drawing)      art.mjs, font.mjs  every pixel, painted in code
//   stage.mjs  boards on a whole-pixel grid     world.mjs, hud.mjs  what is seen    input.mjs, sound.mjs
import { C } from "./art.mjs";
import { makeHud } from "./hud.mjs";
import { listen } from "./input.mjs";
import { makeGame, pressJump, releaseJump, resetGame, resizeGame, setDuck, step } from "./rules.mjs";
import { makeSound } from "./sound.mjs";
import { makeStage } from "./stage.mjs";
import { makeWorld } from "./world.mjs";

const STEP = 1 / 120;
const RESTART_AFTER = 0.3; // so the press that came too late to save the dinosaur does not skip the crash
const COUNT = 0.4; // one number of the 3 2 1 after a pause

export const start = (canvas, env) => {
  const stage = makeStage(canvas, env, C.bg);
  stage.resize(env.width, env.height, env.dpr);
  const world = makeWorld(stage);
  const hud = makeHud(stage);
  const game = makeGame(stage.w);
  const sound = makeSound(env, env.storage.get("muted") === "1");

  const state = {
    mode: "ready", // ready, run, paused, count, dead
    modeTime: 0,
    clock: 0,
    flash: 0,
    best: Math.max(0, Math.floor(Number(env.storage.get("best")) || 0)),
    record: false,
    touch: Math.min(env.width, env.height) < 500 && env.width < 1000, // a guess, until the first key or touch
  };
  const enter = (mode) => {
    state.mode = mode;
    state.modeTime = 0;
  };
  const keepBest = () => {
    if (game.score <= state.best) return false;
    state.best = game.score;
    env.storage.set("best", String(state.best));
    return true;
  };

  const run = () => {
    resetGame(game);
    world.reset();
    state.record = false;
    state.flash = 0;
    enter("run");
  };
  const pauseGame = () => {
    if (state.mode !== "run" && state.mode !== "count") return;
    if (keepBest()) state.record = true;
    enter("paused");
  };
  /** Whatever starts or restarts: true when the press was used for that. */
  const proceed = () => {
    if (state.mode === "ready") {
      run();
      sound.play("start");
    } else if (state.mode === "paused") enter("count");
    else if (state.mode === "dead" && state.modeTime > RESTART_AFTER) {
      run();
      sound.play("start");
    }
  };

  const input = listen(canvas, {
    jump: () => (state.mode === "run" ? pressJump(game) : proceed()),
    jumpEnd: () => releaseJump(game),
    duck: (held) => setDuck(game, held),
    enter: proceed,
    pause: () => {
      if (state.mode === "paused") proceed();
      else if (state.mode === "run" || state.mode === "count") {
        pauseGame();
        sound.play("pause");
      }
    },
    mute: () => env.storage.set("muted", sound.toggle() ? "1" : "0"),
    blur: pauseGame,
    touch: (yes) => { state.touch = yes; },
    button: (x, y) => {
      const b = hud.button(x / stage.css, stage.h - y / stage.css, state.touch);
      return b === "pause" && (state.mode === "ready" || state.mode === "dead") ? null : b;
    },
  });
  const away = () => {
    input.release();
    pauseGame();
  };
  env.on("pause", away);

  const fit = (size) => {
    stage.resize(size.width, size.height, size.dpr ?? env.dpr);
    const before = game.dinoX;
    resizeGame(game, stage.w);
    for (const o of game.obstacles) o.x += game.dinoX - before; // what was ahead stays as far ahead
    hud.place();
  };
  env.on("resize", fit);
  hud.place();

  const handle = (event) => {
    if (event === "jump") {
      sound.play("jump");
      world.dust(game, 4);
    } else if (event === "land") {
      world.land();
      world.dust(game, 5);
    } else if (event === "duck") sound.play("duck");
    else if (event === "point") {
      sound.play("point");
      state.flash = 1;
    } else if (event === "die") {
      state.record = keepBest() || (state.record && game.score >= state.best);
      world.crash(game);
      sound.play("die");
      if (state.record) sound.play("best");
      enter("dead");
    }
  };

  let last = 0;
  stage.loop((now) => {
    const passed = (now - last) / 1000 || 0;
    // The loop stands still while the window is hidden: coming back to a run after that is coming back paused.
    if (last && passed > 1) away();
    last = now;
    const dt = Math.min(0.05, Math.max(0, passed));
    state.clock += dt;
    state.modeTime += dt;
    state.flash = Math.max(0, state.flash - dt);
    if (state.mode === "count" && state.modeTime >= COUNT * 3) enter("run");

    const moving = state.mode === "run";
    if (moving) {
      const steps = Math.max(1, Math.ceil(dt / STEP));
      for (let i = 0; i < steps && step(game, dt / steps); i++);
    }
    // Presses made between frames, and what the steps did, are heard and seen in this very frame.
    for (const event of game.events.splice(0)) if (state.mode === "run") handle(event);

    world.update(game, dt, {
      moving, dead: state.mode === "dead", idle: state.mode === "ready", frozen: state.mode === "paused" || state.mode === "count",
    });
    hud.update({
      mode: state.mode, game, best: state.best, record: state.record, muted: sound.muted, touch: state.touch, duckDown: game.duckHeld,
      clock: state.clock, modeTime: state.modeTime, flash: state.flash, count: 3 - Math.floor(state.modeTime / COUNT),
    });
    stage.render();
  });
};
