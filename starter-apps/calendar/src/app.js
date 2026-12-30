// Lịch tháng: chỉ để xem ngày dương và ngày âm. Không sự kiện, không lưu gì.
import { present } from 'pai:os/view@0.1.0';
import { toLunar, canChi } from './lunar.js';
import { CSS } from './style.js';

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MIN_YEAR = 1900, MAX_YEAR = 2100;

let today = null; // { d, m, y }, m từ 1 đến 12
let view = null;  // { m, y }

function deviceDate() {
  const n = new Date();
  return { d: n.getDate(), m: n.getMonth() + 1, y: n.getFullYear() };
}
const isCurrent = () => view.m === today.m && view.y === today.y;
const goToday = () => { view = { m: today.m, y: today.y }; };

// Trả về true khi ngày đã đổi. Đang xem tháng hiện tại thì đi theo sang tháng mới.
function setToday(next) {
  if (today && next.d === today.d && next.m === today.m && next.y === today.y) return false;
  const follow = !today || isCurrent();
  today = next;
  if (follow) goToday();
  return true;
}

function shifted(by) {
  const i = view.y * 12 + (view.m - 1) + by;
  return { m: (i % 12) + 1, y: Math.floor(i / 12) };
}
const inRange = (v) => v.y >= MIN_YEAR && v.y <= MAX_YEAR;

const icon = (d, size) => ({
  t: 'svg', a: { viewBox: '0 0 24 24', width: String(size), height: String(size), 'aria-hidden': 'true' },
  ch: [{ t: 'path', a: { d } }],
});
// Nhãn không hiện ra mắt, dành cho trình đọc màn hình.
const say = (txt) => ({ t: 'span', c: 'say', txt });

function navButton(action, by, label, path) {
  const a = { type: 'button', title: label };
  if (!inRange(shifted(by))) a.disabled = 'disabled';
  return { t: 'button', c: 'nav', k: action, a, x: { click: action }, ch: [icon(path, 22), say(label)] };
}

function dayCell(d) {
  const l = toLunar(d, view.m, view.y);
  const isToday = isCurrent() && d === today.d;
  let c = 'd';
  if (l.day === 1) c += ' first';
  if (l.month === 1 && !l.leap && l.day <= 3) c += ' tet';
  if (isToday) c += ' today';
  const lunar = l.day === 1 ? '1/' + l.month + (l.leap ? 'L' : '') : String(l.day);
  const node = { t: 'div', c, k: 'd' + d, ch: [{ t: 'span', c: 'n', txt: String(d) }, { t: 'span', c: 'a', txt: lunar }] };
  if (isToday) node.a = { 'aria-current': 'date' };
  return node;
}

function render() {
  const lead = new Date(view.y, view.m - 1, 1).getDay();
  const count = new Date(view.y, view.m, 0).getDate();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push({ t: 'div', k: 'e' + i });
  for (let d = 1; d <= count; d++) cells.push(dayCell(d));

  const title = { t: 'h2', txt: MONTHS[view.m - 1] + ' ' + view.y };
  const back = 'Back to current month';
  const name = isCurrent() ? title : {
    t: 'button', c: 'back', k: 'today', a: { type: 'button', title: back }, x: { click: 'today' },
    ch: [title, icon('M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11', 16), say(back)],
  };
  const t = toLunar(today.d, today.m, today.y);
  const sub = 'Today: lunar day ' + t.day + ', ' + (t.leap ? 'leap ' : '') + 'month ' + t.month + ', ' + canChi(t.year) + ' year';

  present(JSON.stringify({
    style: CSS,
    root: { t: 'main', c: 'lich', ch: [{ t: 'div', c: 'cal', ch: [
      { t: 'div', c: 'top', ch: [
        { t: 'div', c: 'name', ch: [name] },
        navButton('prev', -1, 'Previous month', 'M14.5 5.5 8 12l6.5 6.5'),
        navButton('next', 1, 'Next month', 'M9.5 5.5 16 12l-6.5 6.5'),
      ] },
      { t: 'p', c: 'sub', txt: sub },
      { t: 'div', c: 'wk', ch: WEEK.map((txt) => ({ t: 'span', txt })) },
      { t: 'div', c: 'grid', k: 'g' + view.y + '-' + view.m, ch: cells },
    ] }] },
  }));
}

export function init() {
  setToday(deviceDate());
  render();
}

export function onEvent(eventJson) {
  let e;
  try { e = JSON.parse(eventJson); } catch { return; }

  if (e.source === 'timer') {
    // Nhịp mỗi giây mang ngày theo đồng hồ thiết bị; chỉ vẽ lại khi sang ngày mới.
    const next = e.day && e.month && e.year ? { d: e.day, m: e.month, y: e.year } : deviceDate();
    if (setToday(next)) render();
    return;
  }
  if (e.source !== 'view') return;
  if (e.action === 'today') goToday();
  else if (e.action === 'prev' || e.action === 'next') {
    const v = shifted(e.action === 'prev' ? -1 : 1);
    if (!inRange(v)) return;
    view = v;
  } else return;
  render();
}
