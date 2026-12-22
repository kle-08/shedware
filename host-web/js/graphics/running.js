// One graphics app draws at a time. A WebGL scene costs GPU for as long as it runs, so of the graphics windows
// that are open, the one in front runs and the others wait (their frames are told to pause: graphics/host.js).
// A minimised window waits too. The window that ran last keeps running when the owner moves to a plain app.
import { isGraphicsApp } from "./launch.js";

let lastRunning = null;

/**
 * Tell each graphics window to run or to wait.
 * @param {Iterable<{id: any, manifest?: Object, minimized?: boolean, closed?: boolean, handle?: {pause?: Function, resume?: Function}}>} wins
 * @param {any} focusedId the id of the window in front, or null
 */
export const settleGraphics = (wins, focusedId) => {
  const open = [...wins].filter((w) => isGraphicsApp(w.manifest) && !w.closed && !w.minimized && w.handle?.pause);
  const front = open.find((w) => w.id === focusedId);
  if (front) lastRunning = front.id;
  const runs = front || open.find((w) => w.id === lastRunning) || open[0] || null;
  if (runs) lastRunning = runs.id;
  for (const w of [...wins]) {
    if (!isGraphicsApp(w.manifest) || !w.handle?.pause) continue;
    if (w === runs) w.handle.resume();
    else w.handle.pause();
  }
};
