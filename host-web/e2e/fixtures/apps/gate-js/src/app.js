// Fixture app written in JavaScript, for the shell's tests: a counter kept in storage and an amount of money,
// so a test can see the app runtime (orchestrator/runtime/js-engine) start, answer a press, store bytes and
// format a number; as a home tile it offers a row that opens the app at an item, and as a window it says which
// item it was opened at and offers a row that can be dragged into another app. Static, English. Source of host-web/e2e/fixtures/apps/gate-js.
import { present } from 'pai:os/view@0.1.0';
import { get, put } from 'pai:os/storage@0.1.0';

const enc = new TextEncoder();
const dec = new TextDecoder();
let count = 0;
let widget = false; // told by the first event: a home tile or a window
let opened = ''; // the item a tile asked this window to open at

const render = () =>
  present(
    JSON.stringify({
      style:
        '.wrap{font-family:system-ui,sans-serif;padding:16px}.h{font-size:20px;font-weight:700}' +
        // Three things that move, for the test that a redraw does not start a movement again (sdk.js renderView):
        // a loop on a keyed node, a loop on a node with no key, and a movement that plays once on a keyed node.
        '.loop,.bare,.once{width:10px;height:10px;background:#888}' +
        '.loop{animation:turn 40s linear infinite}.bare{animation:turn 40s linear infinite}.once{animation:turn 40s linear 1 forwards}' +
        // A bar whose width follows the count, twice: with a transition (which a redraw cannot run), and the way
        // the build prompt teaches: an animation from the old value to the new, on a node whose key changes.
        '.slide,.step{height:4px;background:#888}.slide{transition:width 30s linear}' +
        // A one-shot on a node with NO key, as most apps write it: a redraw must not play it again.
        '.fade{width:10px;height:10px;background:#888;animation:turn 40s linear 1 forwards}' +
        // …and a SHORT one, over long before the next redraw (a screen's "fade in"): not played again either.
        '.quick{width:10px;height:10px;background:#888;animation:turn .2s linear 1}' +
        // A movement the app itself switches off when the system asks for less motion (the owner's choice in
        // Settings decides instead: sdk.js).
        '.calm{width:10px;height:10px;background:#888;animation:turn 40s linear infinite}' +
        '@media (prefers-reduced-motion:reduce){.calm{animation:none}}' +
        // A box that scrolls, with rows in it: a redraw must leave it where the owner scrolled it to.
        '.scroller{height:60px;overflow:auto}.scroller .row{height:30px}' +
        '.step{animation:grow 30s linear forwards}@keyframes grow{from{width:var(--from)}to{width:var(--to)}}' +
        '@keyframes turn{to{transform:rotate(360deg)}}',
      root: {
        t: 'div',
        c: 'wrap',
        // A tile is small: it shows only what it is and the row that opens the app.
        ch: widget
          ? [
              { t: 'div', c: 'mode', txt: widget ? 'tile' : 'window' },
              { t: 'div', c: 'open', txt: 'Open item 7', a: { 'open-app': 'item-7' } },
            ]
          : [
              { t: 'div', c: 'h', txt: 'Gate JS' },
              { t: 'div', c: 'count', txt: 'Count: ' + count },
              { t: 'div', c: 'money', txt: (count * 1234.5).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) },
              { t: 'div', c: 'world', txt: [typeof fetch, typeof document, typeof window].join(',') },
              { t: 'button', c: 'inc', txt: '+1', x: { click: 'inc' } },
              { t: 'div', c: 'loop', k: 'loop' },
              { t: 'div', c: 'bare' },
              { t: 'div', c: 'once', k: 'once' },
              { t: 'div', c: 'slide', k: 'slide', s: 'width:' + (10 + count * 10) + 'px' },
              { t: 'div', c: 'step', k: 'step-' + count, s: '--from:' + count * 10 + 'px;--to:' + (10 + count * 10) + 'px' },
              // One of the app's own pictures, by name (docs/graphics.md), and a name it does not have.
              { t: 'img', c: 'pic', k: 'pic', a: { picture: 'dot', alt: 'dot' } },
              { t: 'img', c: 'nopic', a: { picture: 'missing', alt: 'missing' } },
              // The same picture a second and a third time on one screen (three enemies of one kind).
              { t: 'img', c: 'pic2', a: { picture: 'dot', alt: 'dot' } },
              { t: 'img', c: 'pic3', a: { picture: 'dot', alt: 'dot' } },
              { t: 'div', c: 'fade' },
              { t: 'div', c: 'quick' },
              { t: 'div', c: 'scroller', ch: Array.from({ length: 12 + (count > 3 ? 1 : 0) }, (_, i) => ({ t: 'div', c: 'row', txt: 'Row ' + i })) },
              { t: 'div', c: 'calm' },
              { t: 'div', c: 'opened', txt: 'Opened: ' + (opened || 'nothing') },
              { t: 'div', c: 'mode', txt: widget ? 'tile' : 'window' },
              { t: 'div', c: 'open', txt: 'Open item 7', a: { 'open-app': 'item-7' } },
              // What another app's window can take from this one: the shell carries it across (share-dnd.js).
              { t: 'div', c: 'drag', txt: 'Drag me', a: { drag: JSON.stringify({ kind: 'text', text: 'hello from gate-js', name: 'greeting' }) } },
              { t: 'div', c: 'dragimg', txt: 'Drag picture', a: { drag: JSON.stringify({ kind: 'image', ref: 'pics/dot.png', name: 'dot' }) } },
            ],
      },
    }),
  );

export function init() {
  const saved = get('count');
  if (saved) count = Number(dec.decode(saved)) || 0;
  render();
}

export function onEvent(eventJson) {
  let e;
  try {
    e = JSON.parse(eventJson);
  } catch {
    return; // not JSON: nothing to do
  }
  if (e.source === 'env') widget = !!e.widget;
  if (e.source === 'open') opened = String(e.item || '');
  if (e.action === 'inc') {
    count++;
    put('count', enc.encode(String(count)));
  }
  render();
}
