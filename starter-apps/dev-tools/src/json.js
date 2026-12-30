// Strict JSON scanner with exact error positions, and a formatter that works on
// tokens, so big numbers, key order and duplicate keys come out as written.
export function locate(src, pos) {
  const start = pos > 0 ? src.lastIndexOf("\n", pos - 1) + 1 : 0;
  let line = 1;
  for (let i = src.indexOf("\n"); i !== -1 && i < start; i = src.indexOf("\n", i + 1)) line++;
  return { line, col: [...src.slice(start, pos)].length + 1, offset: pos - start };
}

const NUM = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;
const WORDS = { True: "true", TRUE: "true", False: "false", FALSE: "false", None: "null", NULL: "null", Null: "null", nil: "null", undefined: "null", NaN: "null", Infinity: "null" };
const isWs = (c) => c === " " || c === "\n" || c === "\t" || c === "\r";
const short = (s) => (s.length > 24 ? s.slice(0, 24) + "…" : s);

// → { ok:true, toks, rootType, count, keys, depth } | { ok:false, err:{title,pos,caret,fix} }
export function scan(src) {
  const toks = [], stack = [], n = src.length;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  let st = "value", count = 0, keys = 0, depth = 0;
  const fail = (title, pos, caret, fix) => ({ ok: false, err: { title, pos, caret, fix } });
  const lineAt = (p) => locate(src, p).line;
  const done = () => { if (stack.length === 1) count++; st = stack.length ? "comma" : "end"; };
  const lastEnd = () => (toks.length ? toks[toks.length - 1][2] : 0);

  const readString = () => {
    const open = i;
    for (let j = i + 1; j < n; j++) {
      const c = src[j];
      if (c === '"') { i = j + 1; return null; }
      if (c === "\n") break;
      if (c === "\\") {
        const e = src[j + 1];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) return fail("Broken \\u escape", j, "needs 4 hex digits", "Write four hex digits after \\u, for example \\u00e9.");
          j += 5;
        } else if (e === undefined || e === "\n") break;
        else if ('"\\/bfnrt'.includes(e)) j++;
        else return fail("Unknown escape", j, `\\${e} means nothing in JSON`, `Write \\\\${e} if you want a real backslash.`);
      } else if (c < " ") {
        const esc = c === "\t" ? "\\t" : "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0");
        return fail(c === "\t" ? "Raw tab in a string" : "Control character in a string", j, "must be escaped", `Write it as ${esc}.`);
      }
    }
    return fail("String never closes", open, "this quote has no partner", `Add a closing " on line ${lineAt(open)}.`);
  };

  const close = (c) => {
    const top = stack[stack.length - 1];
    const want = top.c === "{" ? "}" : "]";
    if (c !== want) return fail("Wrong closing bracket", i, `expected "${want}" here`, `The ${top.c} opened on line ${lineAt(top.pos)} has to be closed with ${want}.`);
    toks.push(["p", i, i + 1]); i++; stack.pop(); done();
    return null;
  };
  const trailing = (c) => fail("Trailing comma", toks[toks.length - 1][1], `nothing follows it before "${c}"`, "Remove this comma.");

  for (;;) {
    while (i < n && isWs(src[i])) i++;
    if (i >= n) break;
    const c = src[i], top = stack[stack.length - 1];
    let bad = null;
    if ((c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) || c === "#") return fail("Comment found", i, "JSON has no comments", "Remove the comment.");
    const code = c.codePointAt(0);
    if (/\s/.test(c) || code === 0x200b || code === 0xfeff) return fail("Invisible character", i, `U+${code.toString(16).toUpperCase().padStart(4, "0")} is hiding here`, "Delete it and type a normal space.");

    if (st === "end") {
      if (c === "}" || c === "]") return fail("Extra closing bracket", i, "nothing is open here", `Remove this ${c}.`);
      return fail("Extra content", i, "the JSON already ended before this", "Remove everything from here on, or wrap the values in [ ] to make a list.");
    }
    if (st === "colon") {
      if (c !== ":") return fail("Missing colon", i, 'expected ":" before this', "Put a colon between the key and its value.");
      toks.push(["p", i, ++i]); st = "value"; continue;
    }
    if (st === "comma") {
      if (c === ",") { toks.push(["p", i, ++i]); st = top.c === "{" ? "key" : "item"; continue; }
      if (c === "}" || c === "]") { if ((bad = close(c))) return bad; continue; }
      if (/["'{[\w.+$-]/.test(c)) {
        const prev = lineAt(lastEnd()), here = lineAt(i);
        return fail("Missing comma", i, 'expected "," before this', prev === here ? "Add a comma just before this spot." : `Add a comma at the end of line ${prev}.`);
      }
      return fail("Unexpected character", i, `expected "," or "${top.c === "{" ? "}" : "]"}"`, `Remove this ${String.fromCodePoint(src.codePointAt(i))}.`);
    }
    if (c === "'") return fail("Single quotes", i, 'expected a "', "JSON strings and keys use double quotes. Replace ' with \".");
    if (c === "“" || c === "”") return fail("Curly quotes", i, 'expected a plain "', 'Replace the curly quotes with straight ones (").');

    if (st === "key" || st === "keyFirst") {
      if (c === "}") { if (st === "key") return trailing(c); if ((bad = close(c))) return bad; continue; }
      if (c === '"') {
        const s = i;
        if ((bad = readString())) return bad;
        toks.push(["k", s, i]); keys++; st = "colon"; continue;
      }
      if (c === "]") return close(c);
      if (c === ",") return fail("Extra comma", i, "expected a key here", "Remove this comma.");
      const w = /^[\w$-]+/.exec(src.slice(i, i + 80));
      if (w) return fail("Key without quotes", i, "keys need double quotes", `Write "${short(w[0])}" instead of ${short(w[0])}.`);
      return fail("Unexpected character", i, "expected a key in double quotes", `Remove this ${String.fromCodePoint(src.codePointAt(i))}.`);
    }
    // a value: "value" (root or after a colon), "itemFirst" (after "["), "item" (after a comma in a list)
    if (c === "]" && st === "itemFirst") { if ((bad = close(c))) return bad; continue; }
    if (c === "]" && st === "item") return trailing(c);
    if (c === "}" || c === "]" || c === ",") {
      if (st === "value" && top) return fail("Missing value", i, "expected a value before this", "Give the key a value. Use null if there is none.");
      if (c === ",") return fail("Extra comma", i, "expected a value here", "Remove this comma.");
      return top ? close(c) : fail("Extra closing bracket", i, "nothing is open here", `Remove this ${c}.`);
    }
    if (c === "{" || c === "[") {
      stack.push({ c, pos: i }); depth = Math.max(depth, stack.length);
      toks.push(["p", i, ++i]); st = c === "{" ? "keyFirst" : "itemFirst"; continue;
    }
    if (c === '"') {
      const s = i;
      if ((bad = readString())) return bad;
      toks.push(["s", s, i]); done(); continue;
    }
    let j = i;
    while (j < n && /[\w.+$-]/.test(src[j])) j++;
    const word = src.slice(i, j);
    if (/^[-+.0-9]/.test(word)) {
      if (!NUM.test(word)) {
        const fix = /^-?0[0-9]/.test(word) ? "Remove the leading zero, or put it in quotes to keep it."
          : word[0] === "+" ? "Remove the plus sign."
          : /^-?\./.test(word) ? "Put a 0 before the decimal point."
          : /\.$/.test(word) ? "Remove the decimal point, or add digits after it."
          : "Fix the number, or put it in double quotes to make it text.";
        return fail("Invalid number", i, `${short(word)} is not a JSON number`, fix);
      }
      toks.push(["n", i, j]); i = j; done(); continue;
    }
    if (word === "true" || word === "false" || word === "null") { toks.push(["n", i, j]); i = j; done(); continue; }
    if (Object.hasOwn(WORDS, word)) return fail("Unknown value", i, `${word} is not JSON`, `Use ${WORDS[word]} instead.`);
    if (word) return fail("Text without quotes", i, "text needs double quotes", `Write "${short(word)}" instead of ${short(word)}.`);
    return fail("Unexpected character", i, "expected a value here", `Remove this ${String.fromCodePoint(src.codePointAt(i))}.`);
  }
  if (st !== "end") {
    const top = stack[stack.length - 1];
    if (!top) return fail("Unexpected end", lastEnd(), "the JSON stops here", "Add a value.");
    return fail("Unexpected end", lastEnd(), "the JSON stops here", `The ${top.c} opened on line ${lineAt(top.pos)} is never closed. Add the missing ${top.c === "{" ? "}" : "]"}.`);
  }
  const f = src[toks[0][1]];
  return { ok: true, toks, count, keys, depth, rootType: f === "{" ? "object" : f === "[" ? "array" : f === '"' ? "string" : f === "t" || f === "f" ? "boolean" : f === "n" ? "null" : "number" };
}

// → array of lines; a line is an array of [class, text]
export function format(src, toks) {
  const lines = [];
  let line = [], level = 0;
  const add = (cls, text) => {
    const last = line[line.length - 1];
    if (last && last[0] === cls) last[1] += text; else line.push([cls, text]);
  };
  const nl = () => { lines.push(line); line = level ? [["", "  ".repeat(level)]] : []; };
  for (let i = 0; i < toks.length; i++) {
    const [type, a, b] = toks[i], text = src.slice(a, b);
    if (type !== "p") { add(type === "k" ? "" : type, text); continue; }
    if (text === "{" || text === "[") {
      const nx = toks[i + 1], nxt = src[nx[1]];
      if (nx[0] === "p" && (nxt === "}" || nxt === "]")) { add("", text + nxt); i++; } else { add("", text); level++; nl(); }
    } else if (text === "}" || text === "]") { level--; nl(); add("", text); } else if (text === ",") { add("", ","); nl(); } else add("", ": ");
  }
  lines.push(line);
  return lines;
}
export const minify = (src, toks) => toks.map((t) => src.slice(t[1], t[2])).join("");
export const plain = (lines) => lines.map((l) => l.map((p) => p[1]).join("")).join("\n");
