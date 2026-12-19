// Fixture app written in JavaScript, for the shell's tests: it takes what is dragged onto its window from
// another app (it declares accepts = ["text"]) and shows what arrived. Static, English.
// Source of host-web/e2e/fixtures/apps/gate-drop.
import { present } from 'pai:os/view@0.1.0';

let dropped = 'nothing';

const render = () =>
  present(
    JSON.stringify({
      style: '.wrap{font-family:system-ui,sans-serif;padding:16px}.zone{border:2px dashed #888;padding:24px}',
      root: {
        t: 'div',
        c: 'wrap',
        ch: [
          { t: 'div', c: 'zone', txt: 'Drop text here' },
          { t: 'div', c: 'dropped', txt: 'Dropped: ' + dropped },
        ],
      },
    }),
  );

export function init() {
  render();
}

export function onEvent(eventJson) {
  let e;
  try {
    e = JSON.parse(eventJson);
  } catch {
    return; // not JSON: nothing to do
  }
  if (e.source === 'drop') dropped = [e.kind, e.name, e.text].join(' | ');
  render();
}
