// Pictures the assistant makes for the owner (files/made-pictures.ts): drawn by the picture maker, kept as an
// ordinary file of the owner's in one folder, with the words and the model it was made with. The picture maker,
// the file store and the entity store are stand-ins: nothing is sent, paid or written outside this process.
//   node tests/made-pictures-test.mjs
import "./test-env.mjs";
import { createMadePictures, pictureFileName, PICTURE_SHAPES } from "../files/made-pictures.ts";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("a picture")]);

const box = (answer = () => ({ ok: true, png: PNG, provider: "gemini", model: "a-model" }), { store = { local: true } } = {}) => {
  const asks = [],
    stored = new Map(),
    files = new Map(),
    sent = [];
  let n = 0;
  const entities = {
    ulid: () => "01TEST" + String(++n).padStart(6, "0"),
    get: ({ id }) => ({ entity: files.get(id) || null }),
    commit: ({ actor, ops }) => {
      for (const o of ops) files.set(o.id, { id: o.id, type: o.type, data: o.data, actor });
      return { ok: true };
    },
  };
  const made = createMadePictures({
    entities,
    maker: { make: async (ask) => (asks.push(ask), answer(ask)) },
    store: () => store,
    put: async (_cfg, key, bytes, type) => (stored.set(key, { bytes, type }), { ok: true }),
    getBytes: async (_cfg, key) => (stored.has(key) ? { ok: true, bytes: stored.get(key).bytes } : { ok: false, status: 404 }),
    broadcast: (m) => sent.push(m),
    logActivity: () => {},
    tx: (k, v) => (k === "made.folder" ? "Made pictures" : k + JSON.stringify(v || {})),
  });
  return { made, asks, stored, files, sent, entities };
};

ok(
  pictureFileName("Núi tuyết lúc Đêm, màu nước!") === "nui-tuyet-luc-dem-mau-nuoc.png",
  "a file name is made from the picture's first words",
  pictureFileName("Núi tuyết lúc Đêm, màu nước!"),
);
ok(pictureFileName("   ") === "picture.png" && pictureFileName("a ".repeat(40)).length <= 52, "…with a fallback and a length limit");

// A picture: asked as a whole picture, kept as a file with what it was made from.
{
  const b = box();
  const r = await b.made.makePicture({ shows: "a snowy mountain at night, watercolour", shape: "wide" });
  const file = r.ok ? b.files.get(r.file.id) : null;
  ok(
    r.ok === true && r.file.mime === "image/png" && r.file.name === "a-snowy-mountain-at-night-watercolour.png",
    "a picture is made and comes back as a file",
    JSON.stringify(r),
  );
  ok(
    b.asks.length === 1 &&
      b.asks[0].background === "opaque" &&
      b.asks[0].aspect === PICTURE_SHAPES.wide &&
      b.asks[0].prompt.startsWith("a snowy mountain"),
    "the image model is asked for a whole picture of the asked shape, with the owner's words",
    JSON.stringify({ ...b.asks[0], refs: undefined }),
  );
  ok(
    file &&
      file.type === "file" &&
      file.actor === "master" &&
      file.data.folder === "Made pictures" &&
      file.data.size === PNG.length &&
      b.stored.get(file.data.r2key).bytes.equals(PNG),
    "it is one of the owner's files, in the folder of made pictures, with its bytes in the file store",
    JSON.stringify(file?.data),
  );
  ok(
    file &&
      file.data.made.shows.startsWith("a snowy mountain") &&
      file.data.made.model === "a-model" &&
      file.data.made.provider === "gemini" &&
      file.data.made.shape === "wide" &&
      file.data.summary.startsWith("a snowy mountain"),
    "the file remembers the words, the provider, the model and the shape it was made with",
  );
  ok(
    b.sent.some((m) => m.type === "data-change" && m.kinds.includes("file")),
    "the shell is told the files changed",
  );

  // Drawn from that picture.
  const again = await b.made.makePicture({ shows: "the same mountain at dawn", like: r.file.id, transparent: true, shape: "poster" });
  ok(
    again.ok === true &&
      b.asks[1].refs.length === 1 &&
      b.asks[1].refs[0].equals(PNG) &&
      b.asks[1].background === "transparent" &&
      b.asks[1].aspect === PICTURE_SHAPES.square,
    "a picture drawn from another sends that picture along; an unknown shape is a square; transparent is passed on",
    JSON.stringify({ ...b.asks[1], refs: b.asks[1]?.refs?.length }),
  );
  ok(b.files.get(again.file.id).data.made.like === r.file.id, "…and remembers which picture it was drawn from");
}

// What is refused, with nothing asked or stored.
{
  const b = box();
  b.files.set("ent_notpng", { id: "ent_notpng", type: "file", data: { mime: "image/jpeg", r2key: "uploads/x" } });
  b.files.set("ent_note", { id: "ent_note", type: "note", data: {} });
  const none = await b.made.makePicture({ shows: "  " });
  const jpeg = await b.made.makePicture({ shows: "x", like: "ent_notpng" });
  const note = await b.made.makePicture({ shows: "x", like: "ent_note" });
  const gone = await b.made.makePicture({ shows: "x", like: "ent_nothing" });
  ok(
    !none.ok && !jpeg.ok && !note.ok && !gone.ok && b.asks.length === 0 && b.stored.size === 0,
    "no words, or a picture to draw from that is not a PNG file of the owner's: nothing is asked",
    JSON.stringify([none, jpeg, note, gone]),
  );
  const refused = box(() => ({ ok: false, reason: "blocked", error: "the provider refuses this account" }));
  const r = await refused.made.makePicture({ shows: "a kite" });
  ok(
    !r.ok && /refuses/.test(r.error) && refused.files.size === 0 && refused.stored.size === 0,
    "a picture the model does not make leaves no file",
    JSON.stringify(r),
  );
  const noStore = box(undefined, { store: null });
  ok(
    !(await noStore.made.makePicture({ shows: "a kite" })).ok && noStore.asks.length === 0,
    "without a file store nothing is asked (it could not be kept)",
  );
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
