// Notes: Markdown notes with checklists. One record type, markdown_note; the checklist is part of body.
import { present } from 'pai:os/view@0.1.0';
import { get, put } from 'pai:os/storage@0.1.0';
import { query, get as dataGet, commit } from 'pai:os/data@0.1.0';
import { write } from 'pai:os/log@0.1.0';
import { compose, split, parse, toggle, inline, plain, fold, marks } from './md.js';
import { highlight } from './highlight.js';
import { CSS, WCSS } from './style.js';

const TYPE = 'markdown_note';
const UNDO_MS = 5 * 60 * 1000;
const PAGE = 150;
const CHECKLIST = '# Checklist\n\n- [ ] ';

let tile = null;      // { w, h } when this mount is the home screen widget
let notes = [];
let loadErr = '';
let view = 'list';    // list | note | edit
let sel = null;
let q = '';
let qn = 0;           // part of the search input's name: a new number gives a fresh, empty input
let tag = '';
let shown = PAGE;
let ed = null;        // the note being written
let edn = 0;          // same trick for the Markdown field
let del = null;       // { rec, until }: the note Undo brings back
let msg = '';
let fx = '';          // the checkbox ticked last, so only that one animates
let sw = null;        // quick switcher: { n, val } while it is open
let hold = null;      // widget: keeps the rows in place for a moment after a tick

// ---------- storage + data ----------
const enc = new TextEncoder();
const dec = new TextDecoder();
const keep = (k, v) => { try { put(k, enc.encode(JSON.stringify(v))); } catch (e) { log(e); } };
const recall = (k) => { try { const b = get(k); return b && b.length ? JSON.parse(dec.decode(b)) : null; } catch { return null; } };
const log = (e) => write('error', String((e && e.message) || e));
const iso = () => new Date().toISOString();

function commitOp(op) {
  const r = JSON.parse(commit(JSON.stringify([op])));
  const one = r && r.results && r.results[0];
  if (!one || !one.ok) throw new Error((one && one.error) || 'The note store refused the change');
  return one.id;
}
const create = (data) => commitOp({ kind: 'create', type: TYPE, data });
const patch = (id, p) => commitOp({ kind: 'patch', id, patch: { ...p, updated: iso() } });

const cleanTag = (s) => String(s).trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_./-]/gu, '').slice(0, 32);

function toRec(e) {
  const d = e.data || {};
  const title = String(d.title ?? '').replace(/\s*\n\s*/g, ' ').replace(/^#\s+/, '').trim();
  let body = String(d.body ?? '').replace(/\r\n?/g, '\n');
  if (title && split(body).title === title && /^#\s/.test(body.trimStart())) body = split(body).body;
  const when = [d.updated, e.updated_at, d.created].map((x) => Date.parse(x)).find((x) => x > 0) || 0;
  const tags = [...new Set((Array.isArray(d.tags) ? d.tags : []).map(cleanTag).filter(Boolean))];
  return { id: e.id, title, body, tags, pinned: !!d.pinned, created: d.created || e.created_at, updated: when };
}
const toData = (r) => ({
  title: r.title, body: r.body, tags: r.tags, pinned: r.pinned,
  created: new Date(Date.parse(r.created) || Date.now()).toISOString(),
  updated: new Date(r.updated || Date.now()).toISOString(),
});
const source = (r) => compose(r.title, r.body);
const order = (a, b) => (b.pinned - a.pinned) || (b.updated - a.updated) || (a.id < b.id ? 1 : -1);

function fresh(id) {
  try {
    const s = id && dataGet(id);
    const e = s && JSON.parse(s);
    return e && e.type === TYPE && (!e.status || e.status === 'active') ? toRec(e) : null;
  } catch (e) { log(e); return null; }
}

function load() {
  try {
    const all = [];
    let cursor = null;
    do {
      const r = JSON.parse(query(JSON.stringify({ type: TYPE, limit: 1000, ...(cursor ? { cursor } : {}) })));
      all.push(...(r.items || []));
      cursor = r.items && r.items.length ? r.cursor : null;
    } while (cursor);
    notes = all.map(toRec).sort(order);
    titles = null;
    loadErr = '';
  } catch (e) { log(e); loadErr = String((e && e.message) || e); }
  if (sel && !byId(sel)) { sel = null; if (view === 'note') view = 'list'; }
  if (tag && !notes.some((n) => n.tags.includes(tag))) tag = '';
  if (ed && ed.id && !ed.dirty) {
    const r = byId(ed.id);
    if (r) {
      ed.tags = r.tags;
      if (source(r) !== ed.base) { ed.src = ed.base = source(r); ed.cur = Math.min(ed.cur, ed.src.split('\n').length - 1); ed.at = -1; edn++; }
    }
  }
}
const byId = (id) => notes.find((n) => n.id === id);

// Parsing is cached per note, keyed on its text.
const cache = new Map();
function info(r) {
  const src = source(r);
  const hit = cache.get(r.id);
  if (hit && hit.src === src) return hit;
  const blocks = parse(src);
  const tasks = blocks.filter((b) => b.t === 'task');
  const lines = [];
  for (const b of blocks) {
    if (b.t === 'h' && b.ln === 0 && r.title) continue;
    const text = b.t === 'code' ? b.code : b.t === 'table' ? b.rows.map((x) => x.map(plain).join('  ')).join('\n') : b.text ? plain(b.text) : '';
    for (const x of text.split('\n')) if (x.trim()) lines.push({ x: x.trim(), h: b.t === 'h' });
  }
  const links = [];
  for (const b of blocks) {
    for (const x of (b.t === 'table' ? b.rows.flat() : (b.text || '').split('\n'))) {
      if (!x.includes('[[')) continue;
      const parts = inline(x);
      parts.forEach((p, i) => { if (p.note) links.push({ key: nameKey(p.note), parts, i }); });
    }
  }
  const v = {
    src, blocks, tasks, lines, links, done: tasks.filter((b) => b.done).length,
    name: r.title || (lines[0] && lines[0].x) || 'Untitled',
    hay: fold(r.title + '\n' + r.body),
  };
  cache.set(r.id, v);
  return v;
}

// ---------- links between notes ----------
// Titles match without regard to case or spacing, but accents count: "Bảng" is not "Bang".
const nameKey = (s) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const hasName = (r) => !!(r.title || info(r).lines.length);
let titles = null;    // title -> note, rebuilt after each load
function target(title) {
  if (!titles) {
    titles = new Map();
    for (const r of notes) { const k = nameKey(info(r).name); if (hasName(r) && !titles.has(k)) titles.set(k, r); }
  }
  return titles.get(nameKey(title));
}

// One entry per note that links to r, with the text around its first link.
function backlinks(r) {
  if (!hasName(r)) return [];
  const k = nameKey(info(r).name);
  const text = (ps) => ps.map((p) => p.txt).join('');
  const out = [];
  for (const n of notes) {
    const l = n.id !== r.id && info(n).links.find((x) => x.key === k);
    if (!l) continue;
    const pre = text(l.parts.slice(0, l.i));
    const post = text(l.parts.slice(l.i + 1));
    out.push({
      r: n, hit: l.parts[l.i].txt,
      pre: pre.length > 60 ? '…' + pre.slice(-60).replace(/^\S*\s+/, '') : pre,
      post: post.length > 60 ? post.slice(0, 60).replace(/\s+\S*$/, '') + '…' : post,
    });
  }
  return out;
}

// Notes whose name has every typed word; names that start with the text come first, then the latest.
function byName(text) {
  const f = fold(text.normalize('NFC').trim());
  const ts = f.split(/\s+/).filter(Boolean);
  const rank = (r) => (f && fold(info(r).name).startsWith(f) ? 0 : 1);
  const list = notes.filter((r) => { const n = fold(info(r).name); return hasName(r) && ts.every((t) => n.includes(t)); });
  return { ts, list: list.sort((a, b) => rank(a) - rank(b) || b.updated - a.updated) };
}

// The unfinished [[ just before the caret: its line, what is typed after it, and the part a pick replaces.
function linking() {
  if (!ed || ed.form || ed.at < 0) return null;
  const head = ed.src.slice(0, ed.at);
  const from = head.lastIndexOf('\n') + 1;
  const m = /\[\[((?:(?!\[\[|\]\]).)*)$/.exec(head.slice(from));
  if (!m || /^\s/.test(m[1]) || m[1].length > 60) return null;
  if ((head.slice(from, from + m.index).match(/`/g) || []).length % 2) return null;
  const ln = head.split('\n').length - 1;
  if (parse(ed.src).some((b) => b.t === 'code' && ln >= b.ln && ln <= b.ln + b.code.split('\n').length)) return null;
  const rest = /^((?:(?!\[\[|\]\]).)*)\]\]/.exec(ed.src.slice(ed.at).split('\n')[0]);
  const text = m[1].replace(/\]$/, '').trim();
  const { ts, list } = byName(text);
  return {
    ln, text, ts, start: from + m.index, end: ed.at + (rest ? rest[0].length : 0),
    list: list.filter((r) => r.id !== ed.id && !/\[\[|\]\]/.test(info(r).name)).slice(0, 5),
  };
}

function insertLink(title) {
  const l = linking();
  if (!l || !title) return;
  setSrc(ed.src.slice(0, l.start) + '[[' + title + ']]' + ed.src.slice(l.end));
  ed.cur = l.ln;
  ed.at = -1;
  edn++;
  save();
}

// A new note that already has its title, open for writing.
function makeNote(title) {
  try {
    const now = iso();
    const id = create({ title, body: '\n', tags: [], pinned: false, created: now, updated: now });
    load();
    sel = id;
    startEdit(byId(id));
  } catch (e) { log(e); msg = 'The note was not created. Try again.'; }
}

// ---------- editing ----------
function startEdit(r, src = '', tags = []) {
  const s = r ? source(r) : src;
  ed = { id: r ? r.id : null, src: s, base: s, tmpl: r ? null : src, tags: r ? r.tags : tags, dirty: false, err: '', cur: s.split('\n').length - 1, at: -1, form: null, born: !r };
  edn++;
  view = 'edit';
}
const blank = (s) => !s.replace(/^\s*#\s*$/, '').trim();

function setSrc(v) {
  const s = v.replace(/\r\n?/g, '\n');
  if (s === ed.src) return;
  // The caret, as far as the change shows it: the end of what differs after the common start.
  let p = 0;
  while (p < s.length && s[p] === ed.src[p]) p++;
  let z = 0;
  while (z < Math.min(s.length, ed.src.length) - p && s[s.length - 1 - z] === ed.src[ed.src.length - 1 - z]) z++;
  ed.at = s.length - z;
  let a = ed.src.length;
  let b = s.length;
  while (a > 0 && b > 0 && ed.src[a - 1] === s[b - 1]) { a--; b--; }
  ed.src = s;
  ed.cur = s.slice(0, b).split('\n').length - 1;
  ed.dirty = true;
  keep('draft', { id: ed.id, src: s, tags: ed.tags, base: ed.base });
}

function save() {
  if (!ed || !ed.dirty) return true;
  try {
    if (!ed.id && (blank(ed.src) || ed.src === ed.tmpl)) { ed.dirty = false; keep('draft', null); return true; }
    const p = split(ed.src);
    if (ed.id && !fresh(ed.id)) ed.id = null; // removed elsewhere while it was being written: keep the text
    if (ed.id) patch(ed.id, p);
    else { const now = iso(); ed.id = create({ ...p, tags: ed.tags, pinned: false, created: now, updated: now }); }
    ed.base = compose(p.title, p.body);
    ed.dirty = false;
    ed.err = '';
    keep('draft', null);
    load();
    return true;
  } catch (e) { log(e); ed.err = 'Not saved'; return false; }
}

// Leaves the editor. False when the text could not be saved, so the caller stays on it.
function leave() {
  if (!ed) return true;
  if (!save()) return false;
  if (ed.id && ed.born && blank(ed.src)) { try { commitOp({ kind: 'archive', id: ed.id }); } catch (e) { log(e); } ed.id = null; load(); }
  sel = ed.id;
  ed = null;
  return true;
}

// Text typed in the last second before the window was closed.
function recover() {
  const d = recall('draft');
  if (!d || typeof d.src !== 'string') return;
  keep('draft', null);
  if (blank(d.src)) return;
  const r = fresh(d.id);
  const p = split(d.src);
  try {
    if (r && source(r) === d.src) return;
    if (r && source(r) === d.base) patch(r.id, p);
    else { const now = iso(); create({ ...p, tags: d.tags || [], pinned: false, created: now, updated: now }); }
  } catch (e) { log(e); keep('draft', d); }
}

function format(kind) {
  const L = ed.src.split('\n');
  const i = Math.min(ed.cur, L.length - 1);
  const x = L[i];
  let m;
  if (kind === 'h') L[i] = /^#{1,6}\s/.test(x) ? x.replace(/^#{1,6}\s+/, '') : (i ? '## ' : '# ') + x;
  else if (kind === 'c') {
    if ((m = /^(\s*)[-*+]\s+\[[ xX]\]\s?(.*)$/.exec(x))) L[i] = m[1] + m[2];
    else { m = /^(\s*)(?:[-*+]\s+)?(.*)$/.exec(x); L[i] = m[1] + '- [ ] ' + m[2]; }
  } else if (x.trim()) { L.splice(i + 1, 0, '```', '', '```'); ed.cur = i + 2; } else { L.splice(i, 1, '```', '', '```'); ed.cur = i + 1; }
  const cur = Math.min(ed.cur, L.length - 1);
  setSrc(L.join('\n'));
  ed.cur = cur;
  ed.at = -1;
  edn++;
}

function setTags(tags) {
  if (ed.id) {
    try { patch(ed.id, { tags }); } catch (e) { log(e); ed.form.err = 'The tag was not saved. Try again.'; return; }
  }
  ed.tags = tags;
  ed.form = null;
  load();
}

function tick(id, ln) {
  const r = byId(id);
  const b = r && info(r).tasks.find((x) => x.ln === ln);
  const now = b && fresh(id);
  const t = now && toggle(source(now), ln, b.text);
  if (!t) { load(); msg = 'That note changed. Here is the latest version.'; return; }
  try {
    patch(id, now.title ? { body: split(t.src).body } : { body: t.src });
    fx = t.done ? id + ':' + t.ln : '';
  } catch (e) { log(e); msg = 'The tick was not saved. Try again.'; }
  load();
}

function remove() {
  const r = fresh(sel);
  if (!r) { load(); return; }
  const list = visible();
  const at = list.findIndex((n) => n.id === sel);
  try { commitOp({ kind: 'archive', id: r.id }); } catch (e) { log(e); msg = 'The note was not deleted. Try again.'; return; }
  del = { rec: r, until: Date.now() + UNDO_MS };
  keep('deleted', del);
  const next = at < 0 ? null : list[at + 1] || list[at - 1];
  sel = next ? next.id : null;
  view = 'list';
  load();
}

function undo() {
  if (!del) return;
  try {
    sel = create(toData(del.rec));
    del = null;
    keep('deleted', null);
    view = 'note';
  } catch (e) { log(e); msg = 'The note could not be restored. Try again.'; }
  load();
}

// ---------- search ----------
const terms = () => fold(q.trim()).split(/\s+/).filter(Boolean);
const matches = (r, ts) => ts.every((t) => info(r).hay.includes(t) || r.tags.some((g) => fold('#' + g).includes(t)));
function visible() {
  const ts = terms();
  return notes.filter((r) => (!tag || r.tags.includes(tag)) && matches(r, ts));
}

// ---------- view helpers ----------
const el = (t, c, ch, o) => {
  const v = { t };
  if (c) v.c = c;
  if (typeof ch === 'string') v.txt = ch;
  else if (ch) v.ch = ch.filter(Boolean);
  return o ? Object.assign(v, o) : v;
};
const btn = (c, ch, act, a) => el('button', c, ch, { ...(act ? { x: { click: act } } : {}), ...(a ? { a } : {}) });
const svg = (size, ds, a) => el('svg', '', ds.map((d) => (typeof d === 'string' ? { t: 'path', a: { d } } : d)), { a: { viewBox: '0 0 20 20', width: String(size), height: String(size), 'aria-hidden': 'true', ...a } });
const D = {
  plus: 'M10 4v12M4 10h12', find: 'M13 13l4 4M14.5 9a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0z', x: 'M5 5l10 10M15 5L5 15',
  pin: 'M7 3h6l-1 6 3 3H5l3-3z', stem: 'M10 12v5', back: 'M12.5 4l-6 6 6 6', trash: 'M3.5 5.5h13M8 5.5V3h4v2.5M5 5.5l1 11.5h8l1-11.5',
  box: 'M6.5 3H3v14h3.5M13.5 3H17v14h-3.5', check: 'M6.5 10.5l2.5 2.5 4.5-6', copy: 'M7 7h10v10H7zM13 7V3H3v10h4',
  hash: 'M8 3L6 17M14 3l-2 14M3.5 7.5h14M2.5 12.5h14', code: 'M6.5 5L2 10l4.5 5M13.5 5L18 10l-4.5 5',
  jump: 'M3 5h14M3 10h5M3 15h5M11 12.5h6M14.5 10l2.5 2.5-2.5 2.5',
};
const box = (size, done, live) => svg(size, [D.box, done && { t: 'path', ...(live ? { c: 'ck', k: 'ck' + fx } : {}), a: { d: D.check } }].filter(Boolean));

function progress(done, total) {
  const n = Math.min(total, 12);
  let d = Math.round((done / total) * n);
  if (done && !d) d = 1;
  if (done < total && d === n) d = n - 1;
  return [el('span', 'pg', '', { s: `--n:${n};--d:${d}`, a: { 'aria-hidden': 'true' } }), el('span', 'ct', `${done}/${total}`)];
}

const hm = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
function when(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 864e5);
  if (days === 0) return d.toLocaleTimeString('en-US', hm);
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

const hit = (text, ts) => marks(text, ts).map((m) => el('span', m.hit ? 'hl' : '', m.txt));
const withHits = (t, c, text, ts, o) => (ts.length ? el(t, c, hit(text, ts), o) : el(t, c, text, o));

function rich(text, ts, links = true) {
  return inline(text).map((x) => (x.note && links ? wiki(x, ts) : x.url && links
    ? { ...withHits('button', x.c, x.txt, ts), a: { copy: x.url, title: 'Copy link: ' + x.url } }
    : withHits('span', x.c, x.txt, ts)));
}

function wiki(x, ts) {
  const no = !target(x.note);
  return withHits('span', `${x.c} lk wk${no ? ' no' : ''}`.trim(), x.txt, ts, { x: { click: 'link:' + x.note }, a: { role: 'link', tabindex: '0', ...(no ? { title: `Create note “${x.note}”` } : {}) } });
}

function codeBlock(b, ts) {
  return el('div', 'code', [
    el('div', 'ch', [
      el('span', '', b.lang || 'text'),
      btn('cp', [svg(16, [D.copy]), el('span', '', 'Copy')], '', { copy: b.code, 'aria-label': 'Copy code' }),
    ]),
    el('div', 'cb', highlight(b.code, b.lang).map((row) => el('div', '', row.map(([c, s]) => withHits('span', c, s, ts))))),
  ], { k: 'code' + b.ln });
}

// The rendered note. `act` prefixes the tick action; `gutter` shows the Markdown marks in the margin.
function document(src, { act, id, gutter, ts = [], meta, title }) {
  const bs = parse(src);
  const out = [];
  const line = (mark, node, c) => (gutter ? el('div', 'ln' + c, [el('span', 'gt', mark), node]) : { ...node, c: ((node.c || '') + c).trim() });
  const count = (from) => {
    let n = 0;
    let d = 0;
    for (let i = from; i < bs.length && bs[i].t !== 'h'; i++) if (bs[i].t === 'task') { n++; if (bs[i].done) d++; }
    return n ? progress(d, n) : [];
  };
  const headed = bs[0] && bs[0].t === 'h';
  const top = count(headed ? 1 : 0);
  const metaRow = (meta || top.length) ? el('div', 'meta', [...(meta || []), ...top], gutter ? {} : { s: 'margin-left:0' }) : null;
  if (!headed) {
    if (title) out.push(line('#', el('h1', '', title), ''));
    if (metaRow) out.push(metaRow);
  }
  bs.forEach((b, i) => {
    const g = b.gap && i ? ' gp' : '';
    const pad = b.ind ? { s: `padding-left:${b.ind * 20}px` } : {};
    if (b.t === 'h') {
      const first = i === 0;
      const h = el(b.lv === 1 ? 'h1' : b.lv === 2 ? 'h2' : 'h3', '', rich(b.text, ts));
      const c = first ? [] : count(i + 1);
      out.push(line('#'.repeat(b.lv), c.length ? el('div', 'hh', [h, ...c]) : h, first ? '' : ' s2'));
      if (first && metaRow) out.push(metaRow);
    } else if (b.t === 'task') {
      const bits = inline(b.text);
      const links = bits.filter((x) => x.url);
      if (bits.some((x) => x.note)) { // the text holds links to press, so only the box ticks
        out.push(el('div', 'tr' + g, [el('div', 'tk' + (b.done ? ' on' : ''), [
          btn('kx', [box(gutter ? 22 : 20, b.done, fx === id + ':' + b.ln)], act + b.ln, { role: 'checkbox', 'aria-checked': String(b.done), 'aria-label': plain(b.text) }),
          el('span', 'x', rich(b.text, ts)),
        ])], { k: 'task' + b.ln, ...pad }));
        return;
      }
      out.push(el('div', 'tr' + g, [
        el('button', 'tk' + (b.done ? ' on' : ''), [box(gutter ? 22 : 20, b.done, fx === id + ':' + b.ln), el('span', 'x', rich(b.text, ts, false))],
          { x: { click: act + b.ln }, a: { role: 'checkbox', 'aria-checked': String(b.done) } }),
        ...links.slice(0, 1).map((l) => btn('ib', [svg(18, [D.copy])], '', { copy: l.url, 'aria-label': 'Copy link', title: 'Copy link: ' + l.url })),
      ], { k: 'task' + b.ln, ...pad }));
    } else if (b.t === 'li') out.push(el('div', 'ln' + g, [el('span', 'gt', b.mark), el('p', '', rich(b.text, ts))], pad));
    else if (b.t === 'q') out.push(el('div', 'ln' + g, [el('span', 'gt', '>'), el('p', 'qt', rich(b.text, ts))]));
    else if (b.t === 'hr') out.push(el('div', 'hr'));
    else if (b.t === 'code') out.push(codeBlock(b, ts));
    else if (b.t === 'table') {
      const row = (r, t) => el('tr', '', r.map((x) => el(t, '', rich(x, ts))));
      out.push(el('div', 'tb', [el('table', '', [el('thead', '', [row(b.rows[0], 'th')]), el('tbody', '', b.rows.slice(1).map((r) => row(r, 'td')))])]));
    } else out.push(line('', el('p', '', rich(b.text, ts)), g));
  });
  return out;
}

// ---------- screens ----------
const newBtn = () => btn('new', [svg(20, [D.plus]), el('span', '', 'New')], 'new', { 'aria-label': 'New note' });
const jumpBtn = (c = '') => btn('ib' + c, [svg(20, [D.jump])], 'quickOpen', { 'aria-label': 'Quick open', title: 'Quick open' });
const banner = () => msg && el('div', 'msg', msg, { a: { role: 'alert' } });
const delRow = () => el('div', 'del', [el('span', '', `Deleted “${info(del.rec).name}”`), btn('un', 'Undo', 'undo')], { a: { role: 'status' }, k: 'del' });

function snippet(r, ts) {
  const v = info(r);
  const body = r.title ? v.lines : v.lines.slice(1);
  if (ts.length) {
    const line = body.find((l) => { const f = fold(l.x); return ts.some((t) => f.includes(t)); });
    if (line) {
      const at = Math.min(...ts.map((t) => fold(line.x).indexOf(t)).filter((i) => i >= 0));
      const from = at > 60 ? at - 30 : 0;
      return (from ? '…' : '') + line.x.slice(from, from + 140) + (line.x.length > from + 140 ? '…' : '');
    }
  }
  const l = body.find((x) => !x.h) || body[0];
  return l ? l.x.slice(0, 140) : '';
}

function item(r, ts) {
  if (del && r === del.rec) return delRow();
  const v = info(r);
  const sn = snippet(r, ts);
  return el('button', 'it' + (r.id === sel ? ' on' : ''), [
    withHits('span', 'tt', v.name, ts),
    sn && withHits('span', 'sn' + (ts.length ? ' wr' : ''), sn, ts),
    el('span', 'mt', [
      ...(v.tasks.length ? progress(v.done, v.tasks.length) : []),
      r.tags.length ? el('span', 'tn', r.tags.map((t) => '#' + t).join(' ')) : null,
      el('span', 'w', when(r.updated)),
    ]),
  ], { k: 'it-' + r.id, x: { click: 'open:' + r.id }, a: r.id === sel ? { 'aria-current': 'true' } : {} });
}

// While a note is open on a phone (`hidden`), the CSS keeps only the New button of this column, below the note.
function side(hidden) {
  const ts = terms();
  const list = visible();
  const filtering = !!(tag || ts.length);
  const rows = (del ? [...list, del.rec].sort(order) : list).slice(0, shown);
  const counts = {};
  for (const n of notes) for (const t of n.tags) counts[t] = (counts[t] || 0) + 1;
  const tags = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || (a < b ? -1 : 1));
  const chip = (t) => btn('tg' + (t === tag ? ' on' : ''), `#${t}` + (t === tag ? ` ${list.length}` : filtering ? '' : ` ${counts[t]}`), 'tag:' + t, { 'aria-pressed': String(t === tag) });
  const out = [
    el('div', 'hd', [el('h1', '', 'Notes'), jumpBtn(), newBtn()]),
    el('div', 'sr' + (q ? ' on' : ''), [
      svg(18, [D.find]),
      { t: 'input', k: 'q' + qn, a: { type: 'text', name: 'q' + qn, value: q, placeholder: 'Search titles and text', 'aria-label': 'Search notes', autocomplete: 'off' }, x: { input: 'search' } },
      q && btn('cl', [svg(18, [D.x])], 'clear', { 'aria-label': 'Clear search' }),
    ]),
    tags.length ? el('div', 'tags', [btn('tg' + (tag ? '' : ' on'), filtering ? 'All' : `All ${notes.length}`, 'allTags', { 'aria-pressed': String(!tag) }), ...tags.map(chip)], { k: 'tags' }) : null,
    banner(),
  ];
  if (filtering) {
    const n = list.length;
    if (n) out.push(el('div', 'sec', `${n} ${n === 1 ? 'note' : 'notes'}` + (ts.length ? (n === 1 ? ' matches' : ' match') : '') + (tag ? ` in #${tag}` : ''), { a: { role: 'status' } }));
    out.push(...rows.map((r) => item(r, ts)));
    if (!n) {
      out.push(el('div', 'none', [
        el('span', 'tt', ts.length ? `Nothing matches “${q.trim()}”` + (tag ? ` in #${tag}` : '') : `No notes in #${tag}`),
        el('p', '', 'Try fewer words, or look in all notes.'),
        btn('un', 'Show all notes', 'showAll'),
      ], { a: { role: 'status' } }));
    }
  } else {
    const pinned = rows.filter((r) => r.pinned);
    const rest = rows.filter((r) => !r.pinned);
    if (pinned.length) out.push(el('div', 'sec', [svg(14, [D.pin, D.stem]), el('span', '', 'Pinned')]), ...pinned.map((r) => item(r, ts)));
    if (rest.length) out.push(el('div', 'sec', 'Recent'), ...rest.map((r) => item(r, ts)));
  }
  if (list.length > shown) out.push(el('div', 'none', [btn('un', `Show ${Math.min(PAGE, list.length - shown)} more`, 'more')]));
  return el('div', 'side' + (hidden ? ' dk' : ''), out, { k: 'side' });
}

function blankPane() {
  return el('div', 'blank dk', [
    btn('start', [el('span', 'h', '#'), el('span', '', 'Start typing a new note')], 'new'),
    el('div', 'keys', [
      el('span', 'kb', '# '), el('span', '', 'Title'),
      el('span', 'kb', '- [ ]'), el('span', '', 'Checkbox you can tick'),
      el('span', 'kb', '```js'), el('span', '', 'Code block with colors and a Copy button'),
      el('span', 'kb', '[['), el('span', '', 'Link to another note'),
    ]),
  ]);
}

const seg = (on) => el('div', 'sg', [
  btn(on === 'read' ? 'on' : '', 'Read', 'read', { 'aria-pressed': String(on === 'read') }),
  btn(on === 'write' ? 'on' : '', 'Write', 'write', { 'aria-pressed': String(on === 'write') }),
]);

function backlinkBlock(r) {
  const list = backlinks(r);
  return el('div', 'bl', [
    el('div', 'sec', [el('span', '', 'Backlinks'), list.length ? el('span', 'ct', String(list.length)) : null]),
    ...(list.length ? list.map((b) => btn('it', [
      el('span', 'tt', info(b.r).name),
      el('span', 'sn wr', [b.pre && el('span', '', b.pre), el('span', 'hl', b.hit), b.post && el('span', '', b.post)]),
    ], 'open:' + b.r.id)) : [el('p', 'hint', 'No notes link here yet.')]),
  ], { k: 'bl' });
}

const option = (r, ts, on, act) => btn('op' + (on ? ' on' : ''), [withHits('span', 'nm', info(r).name, ts), el('span', 'w', when(r.updated))], act, { role: 'option', 'aria-selected': String(on) });
const makeOption = (label, text, on, act) => btn('op mk' + (on ? ' on' : ''), [el('span', 'nm', [el('span', '', label + ' '), el('b', '', `“${text}”`)])], act, { role: 'option', 'aria-selected': String(on) });

function switcher() {
  const text = sw.val.trim();
  const { ts, list } = byName(text);
  const rows = list.slice(0, 8);
  return el('div', 'qs', [
    btn('qb', '', 'closeQuick', { 'aria-label': 'Close quick open', tabindex: '-1' }),
    el('div', 'qp', [
      el('div', 'sr on', [
        svg(18, [D.jump]),
        { t: 'input', k: 'sw' + sw.n, a: { type: 'text', name: 'sw' + sw.n, value: sw.val, placeholder: 'Open or create a note', 'aria-label': 'Note name', autocomplete: 'off', autofocus: 'autofocus' }, x: { input: 'swTyped', submit: 'swGo' } },
        btn('cl', [svg(18, [D.x])], 'closeQuick', { 'aria-label': 'Close' }),
      ]),
      el('div', '', [
        ...rows.map((r, i) => option(r, ts, i === 0, 'swPick:' + r.id)),
        text && !target(text) ? makeOption('Create', text, !rows.length, 'swNew') : null,
      ], { a: { role: 'listbox', 'aria-label': 'Notes' } }),
      !rows.length && !text ? el('p', 'hint', 'Type a name to create a note.') : null,
    ], { k: 'qp' + sw.n }),
  ], { k: 'qs', a: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Quick open' } });
}

function linkMenu(l) {
  if (!l.list.length && !l.text) return null;
  return el('div', 'ac', l.list.length
    ? l.list.map((r, i) => option(r, l.ts, i === 0, 'pickLink:' + r.id))
    : [makeOption('Link to new note', l.text, true, 'pickNew')], { k: 'ac', a: { role: 'listbox', 'aria-label': 'Link to a note' } });
}

function notePane(r, hidden) {
  const pin = r.pinned ? 'Unpin' : 'Pin';
  const v = info(r);
  const meta = [...r.tags.map((t) => btn('', '#' + t, 'tag:' + t, { title: `Show notes in #${t}` })), el('span', '', 'Edited ' + when(r.updated).replace('Yesterday', 'yesterday'))];
  return el('div', 'main' + (hidden ? ' dk' : ''), [
    el('div', 'bar', [
      btn('ib mb', [svg(22, [D.back])], 'back', { 'aria-label': 'Back to all notes' }),
      seg('read'),
      el('div', 'sp'),
      jumpBtn(' mb'),
      btn('ib' + (r.pinned ? ' on' : ''), [svg(20, [{ t: 'path', a: { d: D.pin, ...(r.pinned ? { fill: 'currentColor' } : {}) } }, D.stem])], 'pin', { 'aria-label': pin + ' note', title: pin }),
      btn('ib', [svg(20, [D.trash])], 'delete', { 'aria-label': 'Delete note', title: 'Delete' }),
    ]),
    hidden ? null : banner(),
    el('div', 'doc', [
      ...document(v.src, { act: 'tick:' + r.id + ':', id: r.id, gutter: true, ts: terms(), meta, title: v.lines.length ? '' : 'Untitled' }),
      v.lines.length ? null : el('div', 'ln', [el('span'), el('p', 'hint', 'Nothing below the title yet. Press Write to add text or a checklist.')]),
      backlinkBlock(r),
    ]),
  ], { k: 'main-' + r.id });
}

function emptyPane() {
  return el('div', 'nt em', [
    el('div', 'hd', [el('h1', '', 'Notes')]),
    banner(),
    el('div', 'mid', [el('div', 'ds-empty', [
      del ? delRow() : null,
      el('div', 'ds-empty-ic', [svg(56, [D.box, D.check])]),
      el('h2', '', 'Write your first note'),
      el('p', '', 'Notes are plain Markdown. Start a line with - [ ] and it becomes a checkbox you can tick.'),
      el('div', 'demo', [
        el('div', 'dr', [el('span', 'dl', 'You type'), el('span', 'ds', [el('span', 'm', '- [ ] '), el('span', '', 'Fix login redirect')])]),
        el('div', 'dr', [el('span', 'dl', 'You get'), el('span', 'out', [svg(20, [D.box]), el('span', '', 'Fix login redirect')])]),
      ]),
      el('div', 'act', [btn('ds-btn-primary p', 'New note', 'new'), btn('ds-btn-ghost g', 'New checklist', 'newChecklist')]),
      el('p', 'hint', 'You can also ask the assistant: “Add a release checklist to Notes.”'),
    ])]),
  ]);
}

function errorPane() {
  return el('div', 'nt em', [
    el('div', 'hd', [el('h1', '', 'Notes')]),
    el('div', 'mid', [el('div', 'ds-empty', [
      el('h2', '', 'Notes could not load'),
      el('p', '', 'Your notes are still stored. The OS did not return them this time.'),
      el('div', 'demo', [el('div', 'dr', [el('span', 'dl', 'Reason'), el('span', 'ds', loadErr)])]),
      el('div', 'act', [btn('ds-btn-primary p', 'Try again', 'reload')]),
    ])]),
  ]);
}

// One row per source line, coloured, drawn under the transparent text field.
function sourceRows(src, cur, menuLn, menu) {
  const L = src.split('\n');
  const rows = [];
  const codes = parse(src).filter((b) => b.t === 'code');
  const inCode = new Map();
  for (const b of codes) highlight(b.code, b.lang).forEach((row, i) => inCode.set(b.ln + 1 + i, { row, b }));
  const fences = new Set(codes.flatMap((b) => [b.ln, b.ln + 1 + (b.code || L[b.ln + 1] === '' ? b.code.split('\n').length : 0)]));
  const linkClass = (x) => (/^\[\[.*\S.*\]\]$/.test(x) ? (target(x.slice(2, -2)) ? 'm' : 'qt') : '');
  const ticks = (s) => s.split(/(`[^`]+`|\[\[(?:(?!\[\[).)+?\]\](?!\]))/).filter(Boolean).map((x) => el('span', /^`[^`]+`$/.test(x) ? 'c4' : linkClass(x), x));
  const quiet = { a: { 'aria-hidden': 'true' } };
  L.forEach((x, i) => {
    let c = 'v';
    let ch = [];
    let m;
    if (fences.has(i)) { c += ' m'; ch = [el('span', '', x)]; }
    else if (inCode.has(i)) {
      const { row } = inCode.get(i);
      const len = row.reduce((n, p) => n + p[1].length, 0);
      ch = [...(len < x.length ? [el('span', '', x.slice(0, x.length - len))] : []), ...row.map(([k, s]) => el('span', k, s))];
    } else if ((m = /^(#{1,6}\s+)(.*)$/.exec(x))) { c += ' hx'; ch = [el('span', 'm', m[1]), ...ticks(m[2])]; }
    else if ((m = /^(\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s*)(.*)$/.exec(x))) { if (m[2] !== ' ') c += ' dn'; ch = [el('span', 'm', m[1]), ...ticks(m[3])]; }
    else if ((m = /^(\s*(?:[-*+]|\d+[.)]|>)\s+)(.*)$/.exec(x))) ch = [el('span', 'm', m[1]), ...ticks(m[2])];
    else ch = ticks(x);
    rows.push(el('div', 'l' + (i === cur ? ' cur' : '') + (i === menuLn ? ' lm' : ''), [el('span', 'n', String(i + 1), quiet), el('span', c, ch, quiet), i === menuLn ? menu : null]));
  });
  return rows;
}

function tagForm() {
  const f = ed.form;
  const others = [...new Set(notes.flatMap((n) => n.tags))].filter((t) => !ed.tags.includes(t)).sort().slice(0, 8);
  return el('div', 'tf', [
    { t: 'input', k: 'tag' + f.n, a: { type: 'text', name: 'tag' + f.n, value: f.val, placeholder: 'Tag name', 'aria-label': 'Tag name', autocomplete: 'off', autocapitalize: 'none', autofocus: 'autofocus' }, x: { input: 'tagTyped', submit: 'tagSave' } },
    btn('bt y', f.old ? 'Rename' : 'Save tag', 'tagSave'),
    f.old ? btn('bt', 'Remove', 'tagRemove') : null,
    btn('bt', 'Cancel', 'tagCancel'),
    ...(f.old ? [] : others.map((t) => btn('tg', '#' + t, 'tagPick:' + t))),
    f.err ? el('div', 'e', f.err, { a: { role: 'alert' } }) : null,
  ]);
}

function editPane() {
  const status = ed.err ? btn('un', 'Not saved. Retry', 'saveNow')
    : el('span', 'sv', ed.dirty ? 'Saving…' : ed.id ? 'Saved' : 'New note', { a: { role: 'status' } });
  const tool = (label, d, act) => btn('ib', [svg(20, d)], act, { 'aria-label': label, title: label });
  const name = 'src' + edn;
  const l = linking();
  const menu = l && linkMenu(l);
  return el('div', 'nt ed', [
    el('div', 'bar', [btn('ib', [svg(22, [D.back])], 'back', { 'aria-label': 'Back to all notes' }), seg('write'), el('div', 'sp'), status]),
    el('div', 'tools', [
      tool('Heading', [D.hash], 'fmt:h'), tool('Checklist item', [D.box, D.check], 'fmt:c'), tool('Code block', [D.code], 'fmt:b'),
      el('span', 'dv'),
      ...ed.tags.map((t) => btn('tl' + (ed.form && ed.form.old === t ? ' on' : ''), '#' + t, 'tagEdit:' + t, { 'aria-label': 'Edit tag ' + t })),
      btn('tl', 'Add tag', 'tagNew'),
    ], { k: 'tools' }),
    ed.form ? tagForm() : null,
    el('div', 'cols', [
      el('div', 'src' + (menu ? ' lo' : ''), [
        el('div', '', sourceRows(ed.src, ed.cur, menu ? l.ln : -1, menu)),
        { t: 'textarea', k: name, txt: ed.src, a: { name, value: ed.src, placeholder: '# Title, then write Markdown', 'aria-label': 'Markdown source', spellcheck: 'false', autocapitalize: 'sentences', ...(ed.form ? {} : { autofocus: 'autofocus' }) }, x: { input: 'typed', ...(menu ? { click: 'closeLinks' } : {}) } },
      ]),
      el('div', 'pv dk', [
        el('div', 'lb', 'Preview'),
        ...(ed.src.trim() ? document(composeSrc(ed.src), { act: 'tickp:', id: 'ed' }) : [el('p', 'qt', 'What you write shows up here.')]),
      ]),
    ]),
  ]);
}
// A plain first line is the title: show it as one, without moving any line.
const composeSrc = (s) => { const t = split(s).title; return t && s.startsWith(t) ? '# ' + s : s; };

// ---------- widget ----------
function widget() {
  const { w, h } = tile;
  const r = notes.find((n) => n.pinned);
  if (!r) {
    const small = w < 220 || h < 120;
    return el('div', 'wg nil', [
      small ? null : svg(32, [D.box, D.check]),
      el('b', '', loadErr ? 'Notes could not load' : notes.length ? 'No pinned note' : 'Write your first note'),
      h < 70 ? null : el('span', '', loadErr ? 'Tap to open the app.' : notes.length ? 'Pin one in Notes and it stays here.' : 'Pin it and it stays here.'),
    ], { a: { 'open-app': '' } });
  }
  const v = info(r);
  const open = { 'open-app': JSON.stringify({ id: r.id, title: v.name.slice(0, 200) }), role: 'button', tabindex: '0' };
  const openHead = { ...open, 'aria-label': `Open ${v.name.slice(0, 80)} in Notes` };
  const n = v.tasks.length;
  const bar = n ? progress(v.done, n) : [];
  if (h < 120) return el('div', 'wg one', [el('span', 't', v.name), ...(w < 200 ? bar.slice(1) : bar)], { a: openHead });
  const tickBox = (b, size) => btn('bx', [box(size, b.done, fx === r.id + ':' + b.ln)], `tick:${r.id}:${b.ln}`, { role: 'checkbox', 'aria-checked': String(b.done), 'aria-label': plain(b.text) });
  if (w < 220 && n) {
    const next = (hold && hold.id === r.id && v.tasks.find((b) => b.ln === hold.lns[0])) || v.tasks.find((b) => !b.done);
    return el('div', 'wg sm', [
      el('div', 'sh', bar.map((b, i) => (i ? b : { ...b, s: b.s.replace(/--n:\d+;--d:\d+/, () => { const m = Math.min(n, 9); return `--n:${m};--d:${v.done === n ? m : Math.min(m - 1, Math.round((v.done / n) * m))}`; }) })), { a: openHead }),
      el('span', 'nx', v.name, { a: open }),
      el('div', 'nt2', next ? plain(next.text) : 'All done', { a: open }),
      next ? el('div', 'r' + (next.done ? ' on' : ''), [tickBox(next, 24), el('span', 'dl', next.done ? 'Done' : 'Next up')]) : null,
    ]);
  }
  const head = el('div', 'wh', [el('span', 't', v.name), ...(w < 300 ? bar.slice(1) : bar)], { a: openHead });
  const room = h - 28 - 54;
  if (!n) {
    let left = Math.floor((room - 6) / 22);
    const rows = [];
    for (const b of v.blocks) {
      if (left < 1) break;
      if (b.ln === 0 && b.t === 'h') continue;
      const text = b.t === 'code' ? b.code : b.t === 'table' ? b.rows.map((x) => x.map(plain).join('  ')).join('\n') : b.text ? (b.t === 'li' ? b.mark + ' ' : '') + plain(b.text) : '';
      for (const x of text.split('\n')) {
        if (left < 1 || !x.trim()) continue;
        const mono = b.t === 'code';
        const guess = mono ? 1 : Math.min(left, Math.ceil(x.length / Math.max(16, Math.floor((w * 0.85 - 32) / 8))));
        rows.push(el('div', mono ? 'cd' : b.t === 'h' ? 'hx' : '', x.slice(0, 600), { s: `max-height:${guess * 22}px` }));
        left -= guess;
      }
    }
    return el('div', 'wg', [head, el('div', 'bd', rows.length ? rows : [el('div', '', 'Nothing below the title yet.')], { a: open, s: `height:${room}px` })]);
  }
  const fit = Math.max(1, Math.floor(room / 44));
  let list = [...v.tasks.filter((b) => !b.done), ...v.tasks.filter((b) => b.done)];
  if (hold && hold.id === r.id) list = [...hold.lns.map((ln) => v.tasks.find((b) => b.ln === ln)).filter(Boolean), ...list.filter((b) => !hold.lns.includes(b.ln))];
  const more = n > fit && fit > 2;
  const rows = list.slice(0, more ? fit - 1 : fit);
  rowsShown = rows.map((b) => b.ln);
  return el('div', 'wg', [
    head,
    ...rows.map((b) => el('div', 'r' + (b.done ? ' on' : ''), [tickBox(b, 22), el('div', 'tx', plain(b.text), { a: open })], { k: 'w' + b.ln })),
    more ? el('div', 'mo', `${n - rows.length} more in Notes`, { a: open, s: 'line-height:44px;cursor:pointer' }) : null,
  ]);
}
let rowsShown = [];

function render() {
  let style = CSS;
  let root;
  if (tile) { style = WCSS; root = widget(); }
  else if (ed) root = editPane();
  else if (loadErr && !notes.length) root = errorPane();
  else if (!notes.length) root = emptyPane();
  else {
    const r = sel && byId(sel);
    root = el('div', 'nt two', [side(view === 'note' && !!r), r ? notePane(r, view !== 'note') : blankPane(), sw && switcher()]);
  }
  present(JSON.stringify({ style, root }));
}

// ---------- events ----------
function openItem(raw) {
  let it = {};
  try { it = JSON.parse(raw) || {}; } catch { /* the tile without a note sends "" */ }
  if (!leave()) return;
  sw = null;
  load();
  if (!it.id) { view = 'list'; return; }
  if (byId(it.id)) { sel = it.id; view = 'note'; } else { sel = null; view = 'list'; msg = `“${it.title || 'That note'}” is no longer in Notes.`; }
}

function take(values) {
  const s = values['q' + qn];
  if (typeof s === 'string' && s !== q) { q = s; shown = PAGE; }
  if (sw) { const t = values['sw' + sw.n]; if (typeof t === 'string') sw.val = t; }
  if (!ed) return;
  const v = values['src' + edn];
  if (typeof v === 'string') setSrc(v);
  if (ed.form) { const t = values['tag' + ed.form.n]; if (typeof t === 'string') ed.form.val = t; }
}

let tagN = 0;
let swN = 0;
const ACTIONS = {
  typed: () => { if (!ed) return; if (ed.id && Date.now() - lastSave > 900) { save(); lastSave = Date.now(); } },
  search: () => { if (!ed) view = 'list'; },
  clear: () => { q = ''; qn++; shown = PAGE; },
  showAll: () => { q = ''; qn++; tag = ''; shown = PAGE; },
  allTags: () => { tag = ''; shown = PAGE; },
  tag: (t) => { tag = t === tag && view === 'list' ? '' : t; view = 'list'; shown = PAGE; },
  more: () => { shown += PAGE; },
  reload: () => load(),
  new: () => { if (leave()) startEdit(null, '', tag ? [tag] : []); },
  newChecklist: () => { if (leave()) startEdit(null, CHECKLIST, tag ? [tag] : []); },
  open: (id) => { load(); if (byId(id)) { sel = id; view = 'note'; } },
  link: (title) => {
    if (ed) { if (!leave()) return; view = sel ? 'note' : 'list'; }
    load();
    const r = target(title);
    if (r) { sel = r.id; view = 'note'; } else makeNote(title);
  },
  pickLink: (id) => { const r = ed && byId(id); if (r) insertLink(info(r).name); },
  pickNew: () => { const l = linking(); if (l) insertLink(l.text); },
  closeLinks: () => { if (ed) ed.at = -1; },
  quickOpen: () => { if (!ed) sw = { n: ++swN, val: '' }; },
  closeQuick: () => { sw = null; },
  swTyped: () => {},
  swPick: (id) => { sw = null; ACTIONS.open(id); },
  swNew: () => { const t = sw ? sw.val.trim() : ''; if (t) { sw = null; ACTIONS.link(t); } },
  swGo: () => { if (!sw) return; const r = byName(sw.val).list[0]; if (r) ACTIONS.swPick(r.id); else ACTIONS.swNew(); },
  back: () => { if (leave()) view = 'list'; },
  read: () => { if (ed && leave()) view = sel ? 'note' : 'list'; },
  write: () => { const r = !ed && byId(sel); if (r) startEdit(r); },
  saveNow: () => save(),
  tick: (rest) => { const i = rest.lastIndexOf(':'); if (tile) hold = { id: rest.slice(0, i), lns: tile.w < 220 ? [Number(rest.slice(i + 1))] : rowsShown, left: 3 }; tick(rest.slice(0, i), Number(rest.slice(i + 1))); },
  tickp: (ln) => {
    if (!ed) return;
    const b = parse(ed.src).find((x) => x.t === 'task' && x.ln === Number(ln));
    const t = b && toggle(ed.src, b.ln, b.text);
    if (!t) return;
    const cur = ed.cur;
    setSrc(t.src);
    ed.cur = cur;
    ed.at = -1;
    edn++;
    fx = t.done ? 'ed:' + t.ln : '';
    save();
  },
  pin: () => {
    const r = fresh(sel);
    if (!r) return load();
    // Pinning is not an edit, so the note keeps its time.
    try { commitOp({ kind: 'patch', id: r.id, patch: { pinned: !r.pinned, updated: new Date(r.updated || Date.now()).toISOString() } }); } catch (e) { log(e); msg = 'The pin was not saved. Try again.'; }
    load();
  },
  delete: () => remove(),
  undo: () => undo(),
  fmt: (k) => { if (ed) { format(k); save(); } },
  tagNew: () => { if (ed) ed.form = { n: ++tagN, val: '', old: '', err: '' }; },
  tagEdit: (t) => { if (ed) ed.form = { n: ++tagN, val: t, old: t, err: '' }; },
  tagCancel: () => { if (ed) ed.form = null; },
  tagRemove: () => { if (ed && ed.form) setTags(ed.tags.filter((t) => t !== ed.form.old)); },
  tagPick: (t) => { if (ed && ed.form) setTags([...ed.tags, t]); },
  tagSave: () => {
    if (!ed || !ed.form) return;
    const t = cleanTag(ed.form.val);
    if (!t) { ed.form.err = 'Use letters or numbers for the tag name.'; return; }
    const { old } = ed.form;
    setTags([...new Set(old ? ed.tags.map((x) => (x === old ? t : x)) : [...ed.tags, t])]);
  },
};
let lastSave = 0;

export function init() {
  const d = recall('deleted');
  if (d && d.rec && d.until > Date.now()) del = d;
  load();
  render();
}

export function onEvent(eventJson) {
  let e;
  try { e = JSON.parse(eventJson); } catch { return; }
  if (e.source === 'timer') {
    if (hold && --hold.left <= 0) { hold = null; fx = ''; render(); }
    if (tile) return;
    let changed = false;
    if (ed && ed.dirty && !ed.err) { save(); lastSave = Date.now(); changed = true; }
    if (del && Date.now() > del.until) { del = null; keep('deleted', null); changed = true; }
    if (changed) render();
    return;
  }
  if (e.source === 'env') {
    tile = e.widget ? { w: e.w || 356, h: e.h || 382 } : null;
    if (!tile) { recover(); load(); }
  } else if (e.source === 'data') load();
  else if (e.source === 'open') { msg = ''; openItem(e.item); } else if (e.source === 'view') {
    msg = '';
    fx = '';
    take(e.values || {});
    const a = String(e.action || '');
    if (a === 'tagTyped') return; // take() kept the text; nothing on screen depends on it, so do not redraw under the pointer
    const i = a.indexOf(':');
    const name = i < 0 ? a : a.slice(0, i);
    if (Object.hasOwn(ACTIONS, name)) ACTIONS[name](i < 0 ? '' : a.slice(i + 1));
  } else return;
  render();
}
