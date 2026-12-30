// Keys, mouse and fingers turned into the game's few actions. A press acts at once, on the way down.

const JUMP_KEYS = new Set(["Space", "ArrowUp", "KeyW"]);
const DUCK_KEYS = new Set(["ArrowDown", "KeyS"]);
const SWIPE = 16; // CSS pixels downward that turn a touch into a duck

/** on: { jump(), jumpEnd(), duck(bool), pause(), mute(), enter(), blur(), touch(bool), button(x, y) } */
export const listen = (canvas, on) => {
  const jumps = new Set(), ducks = new Set(), down = new Set(); // who is holding what: key codes and pointer ids
  const fingers = new Map();
  const press = (who) => { jumps.add(who); on.jump(); };
  const unpress = (who) => { if (jumps.delete(who) && !jumps.size) on.jumpEnd(); };
  const crouch = (who) => { ducks.add(who); on.duck(true); };
  const uncrouch = (who) => { if (ducks.delete(who) && !ducks.size) on.duck(false); };

  const codeOf = (e) => e.code || (e.key === " " ? "Space" : /^[a-z]$/i.test(e.key || "") ? `Key${e.key.toUpperCase()}` : e.key);
  window.addEventListener("keydown", (e) => {
    const code = codeOf(e);
    if (JUMP_KEYS.has(code) || DUCK_KEYS.has(code)) e.preventDefault?.();
    if (e.repeat || down.has(code) || e.ctrlKey || e.metaKey || e.altKey) return;
    down.add(code);
    on.touch(false);
    if (JUMP_KEYS.has(code)) press(code);
    else if (DUCK_KEYS.has(code)) crouch(code);
    else if (code === "KeyP" || code === "Escape") on.pause();
    else if (code === "KeyM") on.mute();
    else if (code === "Enter" || code === "NumpadEnter") on.enter();
  });
  window.addEventListener("keyup", (e) => {
    const code = codeOf(e);
    down.delete(code);
    unpress(code);
    uncrouch(code);
  });

  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault?.();
    if (e.button > 0) return;
    const id = `p${e.pointerId ?? 0}`;
    if (e.pointerType) on.touch(e.pointerType !== "mouse");
    const button = on.button(e.clientX, e.clientY);
    if (button === "mute") on.mute();
    else if (button === "pause") on.pause();
    else if (button === "duck") crouch(id);
    else {
      fingers.set(id, e.clientY);
      press(id);
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    const id = `p${e.pointerId ?? 0}`, from = fingers.get(id);
    if (from === undefined || e.pointerType === "mouse") return;
    if (e.clientY < from) fingers.set(id, e.clientY); // measured from the highest point the finger reached
    else if (e.clientY - from > SWIPE && !ducks.has(id)) {
      unpress(id);
      crouch(id);
    }
  });
  const lift = (e) => {
    const id = `p${e.pointerId ?? 0}`;
    fingers.delete(id);
    unpress(id);
    uncrouch(id);
  };
  for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, lift);

  /** Forget everything held: the key's or the finger's end is not heard while the window is away. */
  const release = () => {
    jumps.clear();
    ducks.clear();
    down.clear();
    fingers.clear();
    on.jumpEnd();
    on.duck(false);
  };
  window.addEventListener("blur", () => { release(); on.blur(); });
  return { release };
};
