// Clock: a seven-segment LCD clock with a seconds bar and one AM/PM + date line.
import { present } from 'pai:os/view@0.1.0';

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

// --sec is one mid blue that stays readable on both light and dark surfaces.
const STYLE = `
.clock{--sec:#2f7df6;width:100%;height:100%;box-sizing:border-box;overflow:hidden;padding:12px 16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:var(--surface);color:var(--fg)}
.clock.win{height:100vh;padding:24px;gap:20px;background:var(--bg)}
.lcd{display:block;flex:0 1 auto;min-height:0;width:100%;max-width:720px;aspect-ratio:324/100}
.seg{fill:var(--fg);opacity:.09}
.seg.sec{fill:var(--sec);opacity:.15}
.seg.on{opacity:1}
.bar{flex:none;width:100%;max-width:720px;height:4px;display:flex;gap:2px}
.dash{flex:1 1 0;min-width:0;border-radius:1px;background:var(--sec);opacity:.2}
.dash.on{opacity:1}
.foot{flex:none;width:100%;max-width:720px;display:flex;justify-content:space-between;font-size:14px;line-height:18px;font-weight:600;letter-spacing:.08em;white-space:nowrap}
.win .bar{height:8px}
.win .foot{font-size:20px;line-height:26px}
`;

let widget = true;
let now;

function readClock() {
  const d = new Date();
  now = { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds(), wd: d.getDay(), day: d.getDate(), mon: d.getMonth() + 1 };
}

const pad = (n) => String(n).padStart(2, '0');

// One digit is a W x H box; every segment is a hexagon of thickness 2*R, G away from its neighbours.
const W = 44, H = 100, R = 4.5, G = 0.8;
const across = (y) => [[R + G, y], [2 * R + G, y - R], [W - 2 * R - G, y - R], [W - R - G, y], [W - 2 * R - G, y + R], [2 * R + G, y + R]];
const down = (x, y1, y2) => [[x, y1 + G], [x + R, y1 + R + G], [x + R, y2 - R - G], [x, y2 - G], [x - R, y2 - R - G], [x - R, y1 + R + G]];
const SEGMENTS = {
  a: across(R), g: across(H / 2), d: across(H - R),
  f: down(R, R, H / 2), b: down(W - R, R, H / 2),
  e: down(R, H / 2, H - R), c: down(W - R, H / 2, H - R),
};
const LIT = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abcdfg'];

const digit = (n, x, cls) => Object.entries(SEGMENTS).map(([name, pts]) => ({
  t: 'polygon', c: `seg${cls}${LIT[n].includes(name) ? ' on' : ''}`,
  a: { points: pts.map(([px, py]) => `${(px + x).toFixed(1)},${py.toFixed(1)}`).join(' ') },
}));
const pair = (n, x, cls = '') => [...digit(Math.floor(n / 10), x, cls), ...digit(n % 10, x + W + 8, cls)];
const colon = (x) => [32, 68].map((y) => ({
  t: 'rect', c: 'seg on', a: { x: String(x - R), y: String(y - R), width: String(2 * R), height: String(2 * R) },
}));

function render() {
  const { h, m, s, wd, day, mon } = now;
  const h12 = h % 12 || 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  present(JSON.stringify({
    style: STYLE,
    root: {
      t: 'div', c: widget ? 'clock' : 'clock win', ch: [
        {
          t: 'svg', c: 'lcd', k: 'lcd', a: { viewBox: '0 0 324 100', role: 'img', 'aria-label': `${pad(h12)}:${pad(m)}:${pad(s)} ${ampm}` },
          ch: [...pair(h12, 0), ...colon(105), ...pair(m, 114), ...colon(219), ...pair(s, 228, ' sec')],
        },
        {
          t: 'div', c: 'bar', k: 'bar', a: { 'aria-hidden': 'true' },
          ch: Array.from({ length: 60 }, (_, i) => ({ t: 'span', c: i <= s ? 'dash on' : 'dash' })),
        },
        {
          t: 'div', c: 'foot', k: 'foot',
          ch: [{ t: 'span', txt: ampm }, { t: 'span', txt: `${WEEKDAYS[wd]} ${pad(day)}/${pad(mon)}` }],
        },
      ],
    },
  }));
}

export function init() {
  readClock();
  render();
}

export function onEvent(eventJson) {
  let e;
  try { e = JSON.parse(eventJson); } catch { return; }
  if (e.source === 'env') {
    widget = !!e.widget;
    readClock();
  } else if (e.source === 'timer') {
    now = { h: e.h24, m: e.minute, s: e.second, wd: e.weekday, day: e.day, mon: e.month };
  } else {
    return;
  }
  render();
}
