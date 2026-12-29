// Markdown <-> note record, and Markdown -> blocks. Line numbers always refer to the full source
// (compose(title, body)), because ticking a checkbox edits exactly one line of it.

const TASK = /^(\s*)([-*+]|\d+[.)])\s+\[([ xX])\](?:\s+(.*))?$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEAD = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const STRUCT = /^(\s|#|[-*+]\s|\d+[.)]\s|>|`{3}|~{3}|\|)/;

export const compose = (title, body) => (title ? '# ' + title + (body ? '\n' + body : '') : body);

// The first line is the title: "# Title", or plain text typed without the "#".
export function split(src) {
  const s = src.replace(/^(\s*\n)+/, '');
  const nl = s.indexOf('\n');
  const first = nl < 0 ? s : s.slice(0, nl);
  const rest = nl < 0 ? '' : s.slice(nl + 1);
  const m = /^#(?:\s+(.*))?$/.exec(first);
  if (m) return { title: (m[1] || '').trim(), body: rest };
  if (first.trim() && !STRUCT.test(first) && !RULE.test(first)) return { title: first.trim(), body: rest };
  return { title: '', body: s };
}

const closes = (line, mark) => {
  const x = line.trim();
  return x.length >= mark.length && x === mark[0].repeat(x.length);
};

export function parse(src) {
  const L = src.split('\n');
  const out = [];
  let gap = false;
  let para = null;
  const add = (b) => { b.gap = gap; gap = false; para = null; out.push(b); return b; };
  for (let i = 0; i < L.length; i++) {
    const line = L[i];
    let m;
    if (!line.trim()) { gap = true; para = null; continue; }
    if ((m = FENCE.exec(line))) {
      const code = [];
      const at = i;
      const pad = m[1].length;
      while (++i < L.length && !closes(L[i], m[2])) code.push(L[i].slice(0, pad).trim() ? L[i] : L[i].slice(pad));
      add({ t: 'code', lang: m[3].toLowerCase(), code: code.join('\n'), ln: at });
    } else if ((m = HEAD.exec(line))) add({ t: 'h', lv: m[1].length, text: m[2], ln: i });
    else if (RULE.test(line)) add({ t: 'hr', ln: i });
    else if ((m = TASK.exec(line))) {
      if ((m[4] || '').trim()) add({ t: 'task', ind: indent(m[1]), done: m[3] !== ' ', text: m[4].trim(), ln: i });
    } else if ((m = ITEM.exec(line))) add({ t: 'li', ind: indent(m[1]), mark: /\d/.test(m[2]) ? m[2] : '-', text: m[3], ln: i });
    else if ((m = /^\s*>\s?(.*)$/.exec(line))) {
      const last = out[out.length - 1];
      if (last && last.t === 'q' && !gap) last.text += '\n' + m[1];
      else add({ t: 'q', text: m[1], ln: i });
    } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1] || '')) {
      const rows = [cells(line)];
      const at = i++;
      while (/^\s*\|/.test(L[i + 1] || '')) rows.push(cells(L[++i]));
      add({ t: 'table', rows, ln: at });
    } else if (para) para.text += '\n' + line.trim();
    else { const b = add({ t: 'p', text: line.trim(), ln: i }); para = b; }
  }
  return out;
}
const indent = (s) => Math.min(4, Math.floor(s.replace(/\t/g, '    ').length / 2));
const cells = (s) => s.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());

// Flip one checklist line. `text` guards against the note having changed since it was drawn.
export function toggle(src, ln, text) {
  const L = src.split('\n');
  const same = (b) => b.t === 'task' && b.text === text;
  const tasks = parse(src).filter(same);
  const hit = tasks.find((b) => b.ln === ln) || tasks[0];
  if (!hit) return null;
  L[hit.ln] = L[hit.ln].replace(/\[([ xX])\]/, hit.done ? '[ ]' : '[x]');
  return { src: L.join('\n'), done: !hit.done, ln: hit.ln };
}

const INLINE = /\\([\\`*_{}[\]()#+\-.!~|>])|(`+)([\s\S]+?)\2(?!`)|\*\*([\s\S]+?)\*\*|__([^_]+?)__|~~([\s\S]+?)~~|\*([^*\s](?:[^*]*[^*\s])?)\*(?![\p{L}\p{N}])|(^|[\s(])_([^_\s][^_]*?)_(?![\p{L}\p{N}])|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)|(https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"])|\[\[((?:(?!\[\[)[^\n])+?)\]\](?!\])/gu;

// -> flat [{ txt, c, url, note }]; note is the title inside [[...]]
export function inline(text, c = '', url = '') {
  const out = [];
  const push = (txt, cls = c, u = url) => { if (txt) out.push({ txt, c: cls.trim(), url: u }); };
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    push(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) push(m[1]);
    else if (m[2]) push(m[3], c + ' ic');
    else if (m[4] || m[5]) out.push(...inline(m[4] || m[5], c + ' b', url));
    else if (m[6]) out.push(...inline(m[6], c + ' st', url));
    else if (m[7]) out.push(...inline(m[7], c + ' i', url));
    else if (m[9]) { push(m[8]); out.push(...inline(m[9], c + ' i', url)); }
    else if (m[11]) push(m[10] || m[11], c + ' lk', m[11]);
    else if (m[12]) push(m[12], c + ' lk', m[12]);
    else if (m[13].trim()) out.push({ txt: m[13].trim(), c: c.trim(), url: '', note: m[13].trim() });
    else push(m[0]);
  }
  push(text.slice(at));
  return out;
}
export const plain = (text) => inline(text).map((x) => x.txt).join('');

// Same length as the input, so positions found in it are valid in the original text.
export function fold(s) {
  let o = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i].toLowerCase()[0];
    o += ch < '\x80' ? ch : ch === 'đ' ? 'd' : ch.normalize('NFD')[0];
  }
  return o;
}

export function marks(text, terms) {
  if (!terms.length) return [{ txt: text }];
  const f = fold(text);
  const out = [];
  let at = 0;
  while (at < text.length) {
    let best = -1;
    let len = 0;
    for (const t of terms) {
      const i = f.indexOf(t, at);
      if (i >= 0 && (best < 0 || i < best || (i === best && t.length > len))) { best = i; len = t.length; }
    }
    if (best < 0) break;
    if (best > at) out.push({ txt: text.slice(at, best) });
    out.push({ txt: text.slice(best, best + len), hit: true });
    at = best + len;
  }
  if (at < text.length) out.push({ txt: text.slice(at) });
  return out;
}
