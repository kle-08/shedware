// Small syntax highlighter. highlight(code, lang) -> one array of [class, text] per line.
// c1 comment, c2 keyword / command / key, c3 number / literal / flag, c4 string.

const words = (s) => new Set(s.split(' '));
const DQ = '"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"?';
const SQ = "'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'?";
const BT = '`(?:\\\\[\\s\\S]|[^`\\\\])*`?';
const SLASH = '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|(?![\\s\\S]))';
const HASH = '#[^\\n]*';
const LIT = words('true false null undefined None True False nil NaN self this');

const LANGS = {
  js: { c: SLASH, s: [DQ, SQ, BT], k: 'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface let namespace new of private protected public readonly return satisfies set static super switch throw try type typeof var void while with yield' },
  py: { c: HASH, s: ['"""[\\s\\S]*?(?:"""|(?![\\s\\S]))', "'''[\\s\\S]*?(?:'''|(?![\\s\\S]))", DQ, SQ], k: 'and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield' },
  rust: { c: SLASH, s: [DQ, "'(?:\\\\[^'\\n]+|[^'\\\\\\n])'"], k: 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct super trait type unsafe use where while' },
  go: { c: SLASH, s: [DQ, SQ, BT], k: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var' },
  c: { c: SLASH, s: [DQ, SQ], k: 'abstract auto bool boolean break byte case catch char class const constexpr continue default delete do double else enum explicit extends extern final finally float for foreach func fun guard if implements import in include inline int interface internal let long namespace new operator override package private protected public return short signed sizeof static string struct super switch template throw throws try typedef typename union unsigned using val var virtual void volatile when while' },
  ruby: { c: HASH, s: [DQ, SQ], k: 'alias and begin break case class def do else elsif end ensure for if in module next not or redo require rescue retry return super then unless until when while yield' },
  php: { c: SLASH + '|' + HASH, s: [DQ, SQ], k: 'abstract as break case catch class const continue default do echo else elseif extends final finally fn for foreach function global if implements include instanceof interface match namespace new private protected public require return static switch throw trait try use var while yield' },
  sql: { c: '--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|(?![\\s\\S]))', s: [SQ, DQ], ci: true, k: 'add all alter analyze and as asc begin between by case column commit constraint create cross database default delete desc distinct drop else end exists explain foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then transaction union unique update using values view when where with' },
  json: { c: SLASH, key: '"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)', s: [DQ], k: '' },
  yaml: { c: HASH, key: '[\\w./-]+(?=:(?:\\s|(?![\\s\\S])))', s: [DQ, SQ], k: '' },
  toml: { c: HASH, key: '^\\s*\\[+[^\\]\\n]*\\]+|[\\w.-]+(?=\\s*=)', s: ['"""[\\s\\S]*?(?:"""|(?![\\s\\S]))', DQ, SQ], k: '' },
  css: { c: '\\/\\*[\\s\\S]*?(?:\\*\\/|(?![\\s\\S]))', key: '@[\\w-]+|--[\\w-]+|[\\w-]+(?=\\s*:[^{}]*[;}])', s: [DQ, SQ], k: '' },
  html: { c: '<!--[\\s\\S]*?(?:-->|(?![\\s\\S]))', key: '<\\/?[\\w:-]+|\\/?>', s: [DQ, SQ], k: '' },
  docker: { c: HASH, s: [DQ, SQ], k: 'FROM AS RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL' },
};
const ALIAS = {
  javascript: 'js', jsx: 'js', mjs: 'js', ts: 'js', tsx: 'js', typescript: 'js', python: 'py', rs: 'rust', golang: 'go',
  cpp: 'c', 'c++': 'c', h: 'c', cs: 'c', 'c#': 'c', csharp: 'c', java: 'c', kotlin: 'c', kt: 'c', swift: 'c', scala: 'c', dart: 'c',
  rb: 'ruby', postgres: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql', jsonc: 'json', json5: 'json', yml: 'yaml', ini: 'toml', env: 'toml',
  scss: 'css', less: 'css', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', dockerfile: 'docker',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', fish: 'bash', patch: 'diff',
};

const ready = {};
function rules(name) {
  if (ready[name]) return ready[name];
  const d = LANGS[name];
  const none = '(?!)';
  const re = new RegExp(`(${d.c})|(${d.key || none})|(${d.s.join('|')})|(\\b\\d[\\w.]*)|([A-Za-z_$][\\w$]*)`, 'gm');
  return (ready[name] = { re, kw: words(d.k), ci: d.ci });
}

function generic(code, name) {
  const { re, kw, ci } = rules(name);
  const out = [];
  let at = 0;
  for (const m of code.matchAll(re)) {
    if (!m[0]) continue;
    const c = m[1] ? 'c1' : m[2] ? 'c2' : m[3] ? 'c4' : m[4] ? 'c3'
      : kw.has(ci ? m[5].toLowerCase() : m[5]) ? 'c2' : LIT.has(m[5]) ? 'c3' : '';
    if (!c) continue;
    if (m.index > at) out.push(['', code.slice(at, m.index)]);
    out.push([c, m[0]]);
    at = m.index + m[0].length;
  }
  if (at < code.length) out.push(['', code.slice(at)]);
  return out;
}

const SH = /([^\S\n]+)|(\n)|(#[^\n]*)|("(?:\\[\s\S]|[^"\\])*"?|'[^']*'?)|(\$\{[^}\n]*\}?|\$[\w@#?*!-]+)|([|;&(){}]+)|([<>]+)|((?:\\[\s\S]|[^\s"'$|;&(){}<>\\])+)|([\s\S])/g;
const SH_KW = words('if then elif else fi for while until do done case esac in function select time sudo exec export local return');
function bash(code) {
  const out = [];
  let cmd = true;
  for (const m of code.matchAll(SH)) {
    const x = m[0];
    let c = '';
    if (m[2] || m[6]) cmd = true;
    else if (m[3]) c = 'c1';
    else if (m[4]) { c = 'c4'; cmd = false; }
    else if (m[5]) { c = 'c3'; cmd = false; }
    else if (m[8] && x !== '\\\n') {
      if (cmd && /^\w+=/.test(x)) c = '';
      else if (cmd) { c = 'c2'; cmd = SH_KW.has(x); }
      else if (/^--?[\w-]/.test(x)) c = 'c3';
      else if (x === 'do' || x === 'then') { c = 'c2'; cmd = true; }
    }
    out.push([c, x]);
  }
  return out;
}

const diff = (code) => code.split('\n').flatMap((l, i) => [
  ...(i ? [['', '\n']] : []),
  [/^(\+\+\+|---|diff|index)/.test(l) ? 'c1' : l[0] === '+' ? 'c4' : l[0] === '-' ? 'c3' : l.startsWith('@@') ? 'c2' : '', l],
]);

export function highlight(code, lang) {
  const name = ALIAS[lang] || lang;
  const toks = code.length > 30000 ? [['', code]]
    : name === 'bash' ? bash(code) : name === 'diff' ? diff(code)
      : Object.hasOwn(LANGS, name) ? generic(code, name) : [['', code]];
  const lines = [[]];
  for (const [c, s] of toks) {
    s.split('\n').forEach((part, i) => {
      if (i) lines.push([]);
      const row = lines[lines.length - 1];
      const last = row[row.length - 1];
      if (!part) return;
      if (last && last[0] === c) last[1] += part;
      else row.push([c, part]);
    });
  }
  return lines;
}
