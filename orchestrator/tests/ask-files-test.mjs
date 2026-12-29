// Six kinds of work without the Claude CLI (issue #185, step 2): judging a screenshot, a design, reading a file,
// editing one, writing a script. A stand-in server with OpenAI's interface answers; a stand-in `claude` on the PATH
// notes when it is started, which must not happen.   node orchestrator/tests/ask-files-test.mjs
import "./test-env.mjs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { paths } from "../config/paths.ts";
import { visionCritique } from "../build/skin-builder.mjs";
import { designDraft } from "../design/designer.ts";
import { TEXT_MAX, askAboutFiles, fileParts } from "../llm/ask-files.ts";
import { describeFile, readFileWith } from "../llm/docread.mjs";
import { WENT_SILENT } from "../llm/claude-once.ts";
import { complete } from "../llm/llm.mjs";
import { applyEdits, editByAnswer, scriptByAnswer } from "../storage/answer-edit.ts";
import { authorScriptWithClaude, editWithClaude } from "../storage/file-edit.mjs";
import { loadR2, put } from "../storage/r2.mjs";

let pass = 0,
  total = 0;
const ok = (c, m, extra = "") => {
  total++;
  if (c) pass++;
  console.log(`${c ? "ok   " : "FAIL "} ${m}${c || !extra ? "" : "  — " + String(extra).slice(0, 300)}`);
};

const base = mkdtempSync(join(tmpdir(), "pai-ask-"));
const started = join(base, "claude-started");
mkdirSync(join(base, "bin"));
writeFileSync(join(base, "bin", "claude"), `#!/bin/sh\necho started >> ${started}\nexit 1\n`);
chmodSync(join(base, "bin", "claude"), 0o755);
process.env.PATH = `${join(base, "bin")}:${process.env.PATH}`;

// ── the stand-in: it keeps what it was sent, and answers with `next` as a stream of small pieces ──
const got = [];
let next = { text: "" };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", async () => {
    got.push(JSON.parse(body));
    if (next.status)
      return res.writeHead(next.status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: next.error } }));
    res.writeHead(200, { "content-type": "text/event-stream" });
    const line = (j) => `data: ${JSON.stringify(j)}\n\n`;
    let all = "";
    for (let i = 0; i < next.text.length; i += 7) all += line({ choices: [{ delta: { content: next.text.slice(i, i + 7) } }] });
    if (!next.broken)
      all += line({ choices: [{ delta: {}, finish_reason: next.finish || (next.cut ? "length" : "stop") }] }) + "data: [DONE]\n\n";
    const bytes = Buffer.from(all); // cut anywhere, also inside a letter
    for (let i = 0; i < bytes.length; i += 501) res.write(bytes.subarray(i, i + 501));
    if (next.silent) return; // says nothing more, and does not end
    res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const file = paths.keyDir("providers.json");
mkdirSync(dirname(file), { recursive: true });
writeFileSync(
  file,
  JSON.stringify({
    os: { provider: "openai", model: "plain", base_url: `http://127.0.0.1:${server.address().port}/v1`, key_name: null },
    work: { vision: { model: "sees" }, light: { model: "small" } },
  }),
);
const answer = (text, more = {}) => ((next = { text: typeof text === "string" ? text : JSON.stringify(text), ...more }), (got.length = 0));
const textIn = (r) =>
  typeof r.messages.at(-1).content === "string" ? r.messages.at(-1).content : r.messages.at(-1).content.find((p) => p.type === "text").text;
const picturesIn = (r) =>
  typeof r.messages.at(-1).content === "string" ? [] : r.messages.at(-1).content.filter((p) => p.type === "image_url");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

try {
  // ── a screenshot ──
  writeFileSync(join(base, "shot.png"), PNG);
  answer({ good: false, issues: ["the bar covers the clock"], owner_note: "Thanh trên che mất đồng hồ." });
  const seen = await visionCritique(join(base, "shot.png"), "glass");
  ok(
    seen.good === false && seen.issues.length === 1 && seen.note === "Thanh trên che mất đồng hồ.",
    "a screenshot is judged; an answer in small pieces is put together",
    JSON.stringify(seen),
  );
  ok(
    got.length === 1 && got[0].model === "sees" && /^data:image\/png;base64,/.test(picturesIn(got[0])[0]?.image_url.url),
    "…the picture is in the message, for the model chosen to see",
  );
  ok(
    /You have no tools/.test(textIn(got[0])) && got[0].stream === true && !("max_tokens" in got[0]),
    "…which is told that it has no tools, and may write as long as it can",
  );

  // ── a design ──
  const app = join(base, "app.js");
  writeFileSync(app, "export const view = () => 'MARK-OF-THE-APP';");
  answer({ screens: [{ id: "home", title: "Home", html: "<p>x</p>" }], changed: ["home"] });
  const design = await designDraft({ id: "x", name: "x", text: "a bigger button", kind: "create_app" }, { currentSource: app });
  ok(design.ok && design.screens.length === 1 && design.changed.join() === "home", "a design is drawn", JSON.stringify(design));
  ok(/MARK-OF-THE-APP/.test(textIn(got[0])) && got[0].model === "plain", "…from the app's source, given with the message");

  // ── reading files ──
  const store = loadR2();
  await put(store, "uploads/a", Buffer.from("Thư gửi mẹ: MARK-OF-THE-LETTER"), "text/plain");
  await put(store, "uploads/b", PNG, "image/png");
  await put(store, "uploads/c", Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 1, 2, 3, 4, 5, 6]), "application/zip");
  answer({ summary: "một lá thư", tags: ["thư"] });
  const about = await describeFile({ r2key: "uploads/a", name: "a.txt", mime: "text/plain" });
  ok(
    about.summary === "một lá thư" && /MARK-OF-THE-LETTER/.test(textIn(got[0])) && got[0].model === "small",
    "a text file is read by the light model",
    JSON.stringify(about),
  );
  answer("a red dot");
  const picture = await readFileWith({ r2key: "uploads/b", name: "b.png", mime: "image/png", instruction: "what is it?", lang: "en" });
  ok(
    picture.ok && picture.text === "a red dot" && got[0].model === "sees" && picturesIn(got[0]).length === 1,
    "a picture goes to the model that sees, not to the light one",
    JSON.stringify(got[0]?.model),
  );
  answer("never");
  const zip = await readFileWith({ r2key: "uploads/c", name: "c.zip", mime: "application/zip", instruction: "what is it?", lang: "en" });
  ok(
    !zip.ok && /cannot be read/.test(zip.error) && got.length === 0,
    "a file nothing here can open is said to be one, and no model guesses about it",
    JSON.stringify(zip),
  );

  // ── a PDF, where its reader is installed ──
  const pdf = (text) => {
    const stream = `BT /F1 8 Tf 40 700 Td (${text}) Tj ET`;
    const objects = [
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
      `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
      "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ];
    return Buffer.from(
      "%PDF-1.4\n" + objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("") + "trailer\n<</Root 1 0 R/Size 6>>\n%%EOF\n",
    );
  };
  const words = await fileParts(
    "d.pdf",
    pdf("MARK OF THE CONTRACT, which is long enough to be the text of a document and not a stamp on a picture"),
  );
  if (typeof words === "string") {
    console.log(`skip  the text of a PDF: ${words}`);
  } else {
    ok(
      /MARK OF THE CONTRACT/.test(words.notes[0]) && !words.images.length,
      "a PDF is sent as its text",
      JSON.stringify(words).slice(0, 200),
    );
    const scan = await fileParts("e.pdf", pdf(""));
    ok(
      typeof scan !== "string" && scan.images.length === 1 && scan.images[0].mime === "image/jpeg",
      "…and one with no text as pictures of its pages",
      JSON.stringify(scan).slice(0, 200),
    );
  }
  const notes = await fileParts("notes.md", Buffer.from("# Notes\nA PDF file begins with %PDF-1.7 and ends with EOF.\n"), async () => ({
    ok: false,
    code: 1,
    err: "Syntax Error: Couldn't read xref table",
  }));
  ok(
    typeof notes !== "string" && /A PDF file begins/.test(notes.notes[0]),
    "a text that speaks of PDFs is read as text",
    JSON.stringify(notes).slice(0, 200),
  );
  const without = [
    await fileParts("d.pdf", pdf("x"), async () => ({ ok: false, code: -1, err: "bubblewrap (bwrap) is not installed" })),
    await fileParts("d.pdf", pdf("x"), async () => ({ ok: false, code: 1, err: "bwrap: execvp pdftotext: No such file or directory" })),
    await fileParts("d.pdf", pdf("x"), async () => ({ ok: false, code: 1, err: "Syntax Error: Couldn't read xref table" })),
  ];
  ok(
    /bwrap/.test(without[0]) && /poppler-utils/.test(without[1]) && /could not be opened/.test(without[2]),
    "with no cage, no reader or a broken file, a PDF is refused with that reason",
    without.join(" | "),
  );
  // Stand-ins for the two readers: `pages` of text, and pictures of the pages.
  const readers =
    (pages, made = []) =>
    async (cmd, args, { dir }) => {
      if (cmd === "pdftotext")
        writeFileSync(
          join(dir, "out.txt"),
          pages
            .slice(0, Number(args[1]))
            .map((p) => p + "\f")
            .join(""),
        );
      else made.forEach((bytes, i) => writeFileSync(join(dir, `page-${i + 1}.jpg`), bytes));
      return { ok: true, code: 0, err: "" };
    };
  const stamped = await fileParts(
    "s.pdf",
    pdf("x"),
    readers(Array(5).fill("Scanned by CamScanner"), [Buffer.from("a"), Buffer.alloc(4_000_000), Buffer.from("c")]),
  );
  ok(
    stamped.images.length === 2 && /CamScanner/.test(stamped.notes[0]) && /page\(s\) 1, 3; there are 5/.test(stamped.notes[1]),
    "a scan with a stamp on each page is shown, not taken for its stamps; a page too large to send is left out",
    JSON.stringify(stamped.notes),
  );
  const book = await fileParts(
    "b.pdf",
    pdf("x"),
    readers(Array(350).fill("A page of a long book, with a sentence that is long enough to count as one.")),
  );
  ok(
    !book.images.length && /only the first 200/.test(book.notes[1]),
    "of a long PDF the model is told that there is more",
    JSON.stringify(book.notes?.[1]),
  );
  const mixed = await fileParts(
    "m.pdf",
    pdf("x"),
    readers([
      "A page of a contract, with so many words on it that it is no scan. ".repeat(9),
      "",
      " 3 ",
      "The last page, with its words. ".repeat(9),
    ]),
  );
  ok(
    !mixed.images.length && /NOT given: 2, 3\./.test(mixed.notes[1]),
    "pages without text between pages with text are named",
    JSON.stringify(mixed.notes?.[1]),
  );
  const slow = await fileParts("t.pdf", pdf("x"), async (cmd, args, o) =>
    cmd === "pdftotext" ? { ok: false, code: null, err: "" } : readers([], [Buffer.from("a")])(cmd, args, o),
  );
  ok(/how many there are is not known/.test(slow.notes[0]), "when the pages cannot be counted, that is said", JSON.stringify(slow.notes));
  const late = await fileParts(
    "l.pdf",
    Buffer.concat([Buffer.from("\n\n"), pdf("x")]),
    readers(["A page of a long book, with a sentence that is long enough to count as one."]),
  );
  ok(/long book/.test(late.notes?.[0] || ""), "a PDF that begins a little late is one");
  const excel = [
    Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x3b, 0x31]),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("café;1", "utf16le")]),
  ];
  const sheets = [
    await fileParts("w.csv", excel[0]),
    await fileParts("u.csv", excel[1]),
    await fileParts("x.bin", Buffer.from([0xe9, 1, 2, 3])),
  ];
  ok(
    /café;1/.test(sheets[0].notes?.[0] || "") && /café;1/.test(sheets[1].notes?.[0] || "") && typeof sheets[2] === "string",
    "a table saved by an old program is read; what is no text is not",
    JSON.stringify(sheets),
  );
  const long = await fileParts("f.txt", Buffer.from("x".repeat(TEXT_MAX + 5)));
  ok(/the rest is left out/.test(long.notes[0]), "a text too long to send is cut, and the model is told");
  const two = [await fileParts("g", Buffer.from("a")), await fileParts("g", Buffer.from("a"))].map(
    (p) => p.notes[0].match(/marked (\w+)/)[1],
  );
  ok(two[0] !== two[1], "the lines around a file's text cannot be known, so a file cannot end itself");

  // ── editing a file ──
  const edit = (text, name = "a.md") => editWithClaude({ bytes: Buffer.from(text), name, mime: "text/markdown", instruction: "x" });
  answer({ edits: [{ find: "two", replace: "2 $& $1" }] });
  let e = await edit("one\ntwo\nthree\n");
  ok(
    e.ok && e.changed && e.bytes.toString() === "one\n2 $& $1\nthree\n",
    "a file is edited where the answer says, and nowhere else",
    JSON.stringify(e),
  );
  answer({ content: "all new\n" });
  e = await edit("\uFEFFone\r\ntwo\r\n");
  ok(
    e.ok && e.bytes.toString() === "\uFEFFall new\r\n",
    "a byte-order mark and Windows line ends are kept",
    JSON.stringify(e.bytes?.toString()),
  );
  answer({ edits: [{ find: "not there", replace: "x" }] });
  e = await edit("one\n");
  ok(
    !e.ok && got.length === 2 && /not in the file/.test(textIn(got[1])),
    "an edit that does not fit is asked for once more, with the reason, and then given up",
    JSON.stringify(e),
  );
  answer({ content: "x" });
  e = await editWithClaude({ bytes: Buffer.from([1, 0, 2]), name: "a.bin", mime: "", instruction: "x" });
  ok(!e.ok && got.length === 0, "a file that is not text is not edited");
  ok(
    !applyEdits("a a", { edits: [{ find: "a", replace: "b" }] }).ok &&
      !applyEdits("a", {}).ok &&
      !applyEdits("a", { edits: [{ find: "", replace: "b" }] }).ok,
    "a place that is not exactly one place is no place to edit",
  );
  // Each of these was an edit that lost the owner's text, and was reported as done (review of #187).
  answer({ edits: [{ find: "one", replace: "1" }], content: "" });
  e = await edit("one\n");
  ok(!e.ok && got.length === 2, "an answer with both ways in it is not guessed at", JSON.stringify(e));
  answer({ title: "B", content: "Dear mum" });
  e = await edit('{"title":"A","content":"Dear mum"}', "note.json");
  ok(!e.ok, "the file itself, with a field called content, is not the new content", JSON.stringify(e));
  answer({ content: "" });
  e = await edit("one\n");
  ok(!e.ok, "an empty content does not empty a file", JSON.stringify(e));
  // ── line ends of both kinds in one file (second review) ──
  answer({ edits: [{ find: "one\ntwo", replace: "1\n2" }] });
  e = await edit("one\r\ntwo\nthree\r\n");
  ok(
    e.ok && e.bytes.toString() === "1\r\n2\nthree\r\n",
    "an edit across a line end finds it, whichever kind it is",
    JSON.stringify(e.ok ? e.bytes.toString() : e),
  );
  answer({ content: "a\nb\nc\n" });
  e = await edit("one\r\ntwo\nthree\r\n");
  ok(
    e.ok && e.bytes.toString() === "a\r\nb\r\nc\r\n",
    "a file written again keeps the line end most of its lines had",
    JSON.stringify(e.ok ? e.bytes.toString() : e),
  );
  answer({ content: "half of the fi" }, { cut: true });
  e = await edit("one\n");
  ok(!e.ok && /cut off/.test(e.error), "an answer that was cut off is not a file", JSON.stringify(e));
  ok(e.code === "cut_off", "…and says so by a code, for whoever decides on it");
  answer({ content: "x" }, { finish: "content_filter" });
  e = await edit("one\n");
  ok(!e.ok && e.code === undefined, "an answer its provider stopped is not one that was too long", JSON.stringify(e));
  // (second review) the same place twice, overlapping or under the other kind of line end; a line end in "replace"
  ok(!applyEdits("a\n}\r\n}\r\n}\r\n", { edits: [{ find: "}\n}", replace: "x" }] }).ok, "two places that overlap are two places");
  ok(
    !applyEdits("x\r\ny\r\nq\r\nx\ny\n", { edits: [{ find: "x\ny", replace: "z" }] }).ok,
    "…and so are two that differ in their line ends only",
  );
  const lined = applyEdits("one\r\ntwo\nthree\r\n", { edits: [{ find: "two", replace: "2\n2b" }] }, "\r\n");
  ok(
    lined.ok && lined.text === "one\r\n2\r\n2b\nthree\r\n",
    "a line end written into such a file is of the kind most of its lines have",
    JSON.stringify(lined),
  );
  ok(applyEdits("a\nb\n", { edits: [{ find: "a\nb", replace: "c\nd" }] }).text === "c\nd\n", "a file with one kind is edited as before");
  const begins = applyEdits("one\r\ntwo\r\nthree\r\nfour\n", { edits: [{ find: "\nthree", replace: "\n3" }] }, "\r\n");
  ok(
    begins.ok && begins.text === "one\r\ntwo\r\n3\r\nfour\n",
    "a find that begins with a line end has one place, not two",
    JSON.stringify(begins),
  );
  answer({ content: "x" }, { broken: true });
  e = await edit("one\n");
  ok(!e.ok && /broke off/.test(e.error), "nor is one whose connection ended early", JSON.stringify(e));

  // ── writing a script ──
  const dir = join(base, "job");
  mkdirSync(join(dir, "out"), { recursive: true });
  writeFileSync(join(dir, "in.csv"), "a,b\n1,2\n");
  answer({ files: { "run.sh": "python3 help.py", "help.py": "print(1)" } });
  const script = await authorScriptWithClaude({ dir, inputNames: ["in.csv"], instruction: "sum" });
  ok(
    script.ok &&
      readFileSync(join(dir, "run.sh"), "utf8") === "python3 help.py" &&
      existsSync(join(dir, "help.py")) &&
      /a,b/.test(textIn(got[0])),
    "a script is written, by a model that saw how the file begins",
    JSON.stringify(script),
  );
  const refused = [];
  for (const files of [
    { "run.sh": "x", "../up": "x" },
    { "run.sh": "x", "in.csv": "x" },
    { "run.sh": "x", "a/b": "x" },
    { "run.sh": "x", ".bashrc": "x" },
    { "help.py": "x" },
    { "run.sh": 5 },
  ])
    refused.push(
      (
        await scriptByAnswer({ dir, inputs: [{ name: "in.csv", bytes: Buffer.from("a") }], prompt: "x", timeoutMs: 1000 }, async () => ({
          ok: true,
          text: JSON.stringify({ files }),
        }))
      ).ok,
    );
  ok(
    refused.every((r) => !r) && readFileSync(join(dir, "in.csv"), "utf8") === "a,b\n1,2\n" && !existsSync(join(base, "up")),
    "a name outside the folder, or an input's, is refused, and nothing is written",
    refused.join(),
  );

  // ── what is missing does not throw ──
  const gone = await visionCritique(join(base, "shot.png"), "x").then(() =>
    askAboutFiles({ tag: "t", work: "vision", prompt: "x", tools: ["Read"], cwd: base, files: ["not-taken.png"] }),
  );
  ok(
    !gone.ok && /could not be read/.test(gone.error),
    "a screenshot that was not taken is an error, not an exception",
    JSON.stringify(gone),
  );
  await put(store, "uploads/heic", Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99, 0, 0]), "image/heic");
  answer({ screens: [{ id: "home", title: "Home", html: "<p>x</p>" }] });
  const drawn = await designDraft(
    { id: "x", name: "x", text: "a clock", kind: "create_app" },
    { refImage: { r2key: "uploads/heic", mime: "image/heic" } },
  );
  ok(
    drawn.ok && /NOT given/.test(textIn(got[0])),
    "a reference picture that cannot be opened does not stop the design",
    JSON.stringify(drawn),
  );

  // ── the call itself ──
  answer("x", { status: 400, error: "no such model" });
  const failed = await complete({ prompt: "x", work: "chat", idleMs: 2000 });
  ok(!failed.ok && /no such model/.test(failed.error), "what the provider says went wrong is passed on", JSON.stringify(failed));
  answer("x", { silent: true, broken: true });
  const t0 = Date.now();
  const silent = await complete({ prompt: "x", work: "chat", timeoutMs: 0, idleMs: 400 });
  ok(
    !silent.ok && Date.now() - t0 < 3000 && silent.error.startsWith(WENT_SILENT),
    "a call that says nothing more is stopped, and said to have gone silent",
    JSON.stringify(silent),
  );
  answer("all of it", { silent: true });
  const open = await complete({ prompt: "x", work: "chat", timeoutMs: 0, idleMs: 1500 });
  ok(
    open.ok && open.text === "all of it",
    "an answer is whole at its last word, also when the server leaves the line open",
    JSON.stringify(open),
  );
  const address = await complete({ prompt: "x", provider: "openai", model: "m", baseUrl: "192.168.1.5:11434/v1" });
  ok(address.ok === false, "an address that is none is an error, not an exception", JSON.stringify(address));
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o) => (
    sent.push(JSON.parse(o.body)),
    { headers: new Headers(), json: async () => ({ choices: [{ message: { content: "x" } }] }) }
  );
  await complete({ prompt: "x", provider: "openai", model: "m", maxTokens: 9 });
  await complete({ prompt: "x", provider: "openai", model: "m", maxTokens: 9, baseUrl: "http://local/v1" });
  globalThis.fetch = real;
  ok(
    sent[0].max_completion_tokens === 9 && !("max_tokens" in sent[0]) && sent[1].max_tokens === 9,
    "OpenAI is told the limit under its new name, other servers under the old one",
  );
  globalThis.fetch = async () => ({
    headers: new Headers(),
    json: async () => ({
      choices: [
        {
          message: {
            content: [
              { type: "text", text: "in " },
              { type: "text", text: "parts" },
            ],
          },
        },
      ],
    }),
  });
  const inParts = await complete({ prompt: "x", provider: "openai", model: "m", baseUrl: "http://local/v1" });
  globalThis.fetch = real;
  ok(inParts.text === "in parts", "an answer given as a list of parts is its text", JSON.stringify(inParts));
  // Anthropic's own interface: its events, a made-up key, no network.
  writeFileSync(paths.keyDir("secrets.json"), JSON.stringify({ ANTHROPIC: "made-up" }));
  const events = (list) =>
    new Response(list.map((j) => `event: ${j.type}\ndata: ${JSON.stringify(j)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  const words2 = [
    { type: "message_start", message: { id: "m", content: [] } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hidden" } },
    { type: "ping" },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Xin " } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "chào" } },
  ];
  const stop = (why) => [{ type: "message_delta", delta: { stop_reason: why } }, { type: "message_stop" }];
  const asked = [];
  const claudeApi = async (list) => {
    globalThis.fetch = async (url, o) => (asked.push({ url, ...JSON.parse(o.body) }), events(list));
    const r = await complete({
      prompt: "x",
      provider: "anthropic",
      model: "m",
      maxTokens: 0,
      idleMs: 2000,
      images: [{ mime: "image/png", data: "AAAA" }],
    });
    globalThis.fetch = real;
    return r;
  };
  const whole = await claudeApi([...words2, ...stop("end_turn")]);
  ok(
    whole.ok &&
      whole.text === "Xin chào" &&
      asked[0].stream === true &&
      asked[0].max_tokens > 0 &&
      asked[0].messages[0].content[0].type === "image",
    "Anthropic's stream is read too: the text alone",
    JSON.stringify(whole),
  );
  const ends = [
    await claudeApi([...words2, ...stop("max_tokens")]),
    await claudeApi(words2),
    await claudeApi([...words2, { type: "error", error: { message: "Overloaded" } }]),
  ];
  ok(
    /cut off/.test(ends[0].error) && /broke off/.test(ends[1].error) && ends[2].error === "Overloaded",
    "…and an end that is no end is an error",
    JSON.stringify(ends),
  );
  rmSync(paths.keyDir("secrets.json"));
  ok(!existsSync(started), "the claude program was not started once");

  // ── and with the Claude CLI, it is ──
  rmSync(file);
  await askAboutFiles({ tag: "t", work: "vision", prompt: "x", tools: ["Read"], cwd: base, files: ["shot.png"], timeoutMs: 8000 });
  const cage = spawnSync("bwrap", ["--version"]).status === 0;
  ok(!cage || got.length === 1, "with the Claude CLI nothing is sent to another server");
} catch (err) {
  ok(false, "exception", err.stack);
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(base, { recursive: true, force: true });
}
console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
