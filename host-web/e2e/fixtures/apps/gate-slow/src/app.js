// Fixture app written in JavaScript, for the flow runner's test (host-web/e2e/flow-run-test.mjs): a working app
// that is slow, the way a large app is on a busy machine. Its first screen comes 6 s after it starts, and a press
// of "Later +1" shows its result only on a timer tick about a second later. Static, English.
import { present } from 'pai:os/view@0.1.0';

const START_MS = 6000;
const LATER_MS = 1200;
let later = 0;
let due = 0; // when the pending press shows (0: none)

const render = () =>
  present(
    JSON.stringify({
      style: '.wrap{font-family:system-ui,sans-serif;padding:16px}',
      root: {
        t: 'div',
        c: 'wrap',
        ch: [
          { t: 'div', c: 'h', txt: 'Gate Slow' },
          { t: 'div', c: 'later', txt: 'Later: ' + later },
          { t: 'button', c: 'inc', txt: 'Later +1', x: { click: 'later' } },
        ],
      },
    }),
  );

export function init() {
  const t0 = Date.now();
  while (Date.now() - t0 < START_MS) {
    /* a slow start: nothing is drawn until it is over */
  }
  render();
}

export function onEvent(eventJson) {
  let e;
  try {
    e = JSON.parse(eventJson);
  } catch {
    return; // not JSON: nothing to do
  }
  if (e.action === 'later') due = Date.now() + LATER_MS;
  if (e.source === 'timer' && due && Date.now() >= due) {
    due = 0;
    later++;
  }
  render();
}
