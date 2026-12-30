// Fixture app with a media player, for the shell's tests: it sets a playback speed as it starts (before its
// slot is drawn), offers a faster one and one outside the range, and shows the speed each player event reports.
// "Other slot" draws the slot under another id, which makes a new element; "Twin" draws it twice. Static, English.
import { present } from 'pai:os/view@0.1.0';
import { setRate } from 'pai:os/player@0.1.0';

let set = '';
let seen = 'none';
let slot = 'main';
let twin = false;

// A call the host refuses throws.
const tried = (rate) => {
  try {
    setRate(rate);
    return 'ok';
  } catch (err) {
    return 'err:' + err.message;
  }
};

const render = () =>
  present(
    JSON.stringify({
      style: '.wrap{font-family:system-ui,sans-serif;padding:16px}',
      root: {
        t: 'div',
        c: 'wrap',
        ch: [
          { t: 'div', c: 'h', txt: 'Gate Player' },
          { t: 'audio', a: { player: slot } },
          ...(twin ? [{ t: 'audio', a: { player: slot } }] : []),
          { t: 'div', c: 'set', txt: 'Set: ' + set },
          { t: 'div', c: 'seen', txt: 'Seen: ' + seen },
          { t: 'button', c: 'fast', txt: '2x', x: { click: 'fast' } },
          { t: 'button', c: 'bad', txt: '9x', x: { click: 'bad' } },
          { t: 'button', c: 'slot', txt: 'Other slot', x: { click: 'slot' } },
          { t: 'button', c: 'twin', txt: 'Twin', x: { click: 'twin' } },
          { t: 'button', c: 'slow', txt: '0.75x', x: { click: 'slow' } },
        ],
      },
    }),
  );

export function init() {
  set = 'init ' + tried(1.5);
  render();
}

export function onEvent(eventJson) {
  let e;
  try {
    e = JSON.parse(eventJson);
  } catch {
    return; // not JSON: nothing to do
  }
  if (e.source === 'player') seen = e.event + ' ' + e.rate;
  if (e.action === 'fast') set = 'fast ' + tried(2);
  if (e.action === 'bad') set = 'bad ' + tried(9);
  if (e.action === 'slot') slot = 'second';
  if (e.action === 'twin') twin = !twin;
  if (e.action === 'slow') set = 'slow ' + tried(0.1 + 0.65);
  render();
}
