// Camera controls a graphics app may import:  import { orbitControls } from "shedware/orbit";
//
// three.js's own OrbitControls expects a page element, and the app runs in a worker. This does the same job
// with what a worker has: pointer and wheel events on the canvas. One finger or the mouse turns the camera
// around a point, two fingers or the wheel move it closer and farther. It is part of the app's code (it runs
// in the worker with it) and imports nothing: the camera is any object with position.set() and lookAt().

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * @param {{position: {set: Function}, lookAt: Function}} camera a three.js camera
 * @param {EventTarget} canvas the canvas given to start(canvas, env)
 * @param {Object} [o]
 * @param {number[]} [o.target] the point looked at, [x, y, z]
 * @param {number} [o.distance] how far the camera is from it
 * @param {number} [o.minDistance]
 * @param {number} [o.maxDistance]
 * @param {number} [o.azimuth] the angle around the vertical axis, in radians
 * @param {number} [o.polar] the angle down from straight above, in radians (0 = from above)
 * @param {number} [o.minPolar]
 * @param {number} [o.maxPolar]
 * @param {number} [o.rotateSpeed]
 * @param {number} [o.zoomSpeed]
 * @param {number} [o.damping] 0 = follow at once, towards 1 = glide longer
 * @returns {{update: (dt?: number) => void, dispose: () => void, target: number[], distance: number, azimuth: number, polar: number, enabled: boolean, dragging: boolean}}
 */
export const orbitControls = (camera, canvas, o = {}) => {
  const c = {
    target: Array.isArray(o.target) ? o.target.slice(0, 3).map(Number) : [0, 0, 0],
    distance: o.distance ?? 6,
    azimuth: o.azimuth ?? 0.6,
    polar: o.polar ?? 1.0,
    enabled: true,
    dragging: false,
  };
  const minD = o.minDistance ?? 1;
  const maxD = o.maxDistance ?? 100;
  const minP = o.minPolar ?? 0.05;
  const maxP = o.maxPolar ?? Math.PI / 2 - 0.02;
  const rotate = (o.rotateSpeed ?? 1) * 0.006;
  const zoom = o.zoomSpeed ?? 1;
  const damping = clamp(o.damping ?? 0.12, 0, 0.95);
  // What is shown glides towards what was asked for.
  const now = { distance: c.distance, azimuth: c.azimuth, polar: c.polar };
  /** @type {Map<number, {x: number, y: number}>} */
  const pointers = new Map();
  let pinch = 0;

  const spread = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const down = (e) => {
    if (!c.enabled) return;
    pointers.set(e.pointerId ?? 0, { x: e.clientX, y: e.clientY });
    c.dragging = true;
    if (pointers.size === 2) pinch = spread();
  };
  const move = (e) => {
    const p = pointers.get(e.pointerId ?? 0);
    if (!p || !c.enabled) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 1) {
      c.azimuth -= dx * rotate;
      c.polar = clamp(c.polar - dy * rotate, minP, maxP);
    } else if (pointers.size === 2 && pinch > 0) {
      const d = spread();
      if (d > 0) c.distance = clamp((c.distance * pinch) / d, minD, maxD);
      pinch = d;
    }
  };
  const up = (e) => {
    pointers.delete(e.pointerId ?? 0);
    c.dragging = pointers.size > 0;
    pinch = pointers.size === 2 ? spread() : 0;
  };
  const wheel = (e) => {
    if (!c.enabled) return;
    c.distance = clamp(c.distance * Math.exp((e.deltaY || 0) * 0.001 * zoom), minD, maxD);
  };
  const listeners = [
    ["pointerdown", down],
    ["pointermove", move],
    ["pointerup", up],
    ["pointercancel", up],
    ["wheel", wheel],
  ];
  for (const [name, fn] of listeners) canvas.addEventListener(name, fn);

  /** Place the camera. Call once a frame, with the seconds since the last frame. */
  c.update = (dt = 1 / 60) => {
    c.distance = clamp(c.distance, minD, maxD);
    c.polar = clamp(c.polar, minP, maxP);
    const k = damping ? 1 - Math.pow(damping, clamp(dt, 0, 0.1) * 60) : 1;
    now.distance += (c.distance - now.distance) * k;
    now.azimuth += (c.azimuth - now.azimuth) * k;
    now.polar += (c.polar - now.polar) * k;
    const [tx, ty, tz] = c.target;
    const s = Math.sin(now.polar) * now.distance;
    camera.position.set(tx + s * Math.sin(now.azimuth), ty + Math.cos(now.polar) * now.distance, tz + s * Math.cos(now.azimuth));
    camera.lookAt(tx, ty, tz);
  };
  c.dispose = () => {
    for (const [name, fn] of listeners) canvas.removeEventListener(name, fn);
    pointers.clear();
  };
  c.update(0.1);
  return c;
};
