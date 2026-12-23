// The pictures a build asks for (build/pictures.ts): the list the agent writes, what the image model is asked,
// and what is made, kept or reported. The picture maker is a stand-in: nothing is sent or paid.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPictureOrders, picturePrompt, readPictureList, PICTURES_MAX } from "../build/pictures.ts";
import { createAppPictures } from "../files/app-pictures.ts";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const PNG = (tag) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(tag)]);
const dirWith = (list) => {
  const d = mkdtempSync(join(tmpdir(), "pai-pics-"));
  if (list !== undefined) writeFileSync(join(d, "pictures.json"), typeof list === "string" ? list : JSON.stringify(list));
  return d;
};
const appPictures = createAppPictures({ mediaSecret: "s", tx: (k) => k });
/** A stand-in maker: `answer(ask, n)` decides each call; the asks are kept. */
const standIn = (answer = (ask) => ({ ok: true, png: PNG(ask.purpose), usd: 0.03 })) => {
  const asks = [];
  return {
    asks,
    make: async (ask) => {
      asks.push(ask);
      return answer(ask, asks.length);
    },
  };
};
const LIST = {
  style: "flat 2D game art, bold outlines",
  pictures: [
    { name: "knight-idle", shows: "the knight breathing", frames: 4, like: "knight" },
    { name: "knight", shows: "a knight, full body, facing right" },
    { name: "village", shows: "a small village", frames: 1 },
  ],
};

// ── the list ──
check("no pictures.json: nothing to do", readPictureList(dirWith()) === null);
const read = readPictureList(dirWith(LIST));
check("a list is read, frames default to 1", !("error" in read) && read.pictures.length === 3 && read.pictures[1].frames === 1);
const bad = (list) => {
  const r = readPictureList(dirWith(list));
  return r && "error" in r ? r.error : "";
};
check("a name that is not plain is refused", /name/.test(bad({ pictures: [{ name: "../x", shows: "s" }] })));
check("a frame count that is no row size is refused", /frames/.test(bad({ pictures: [{ name: "a", shows: "s", frames: 3 }] })));
check("a picture without words is refused", /shows/.test(bad({ pictures: [{ name: "a" }] })));
check('"like" must name a picture in the list', /refers to "ghost"/.test(bad({ pictures: [{ name: "a", shows: "s", like: "ghost" }] })));
check('"of" must name a picture in the list too', /refers to "ghost"/.test(bad({ pictures: [{ name: "a", shows: "s", of: "ghost" }] })));
check(
  'a picture cannot have both "like" and "of"',
  /both/.test(
    bad({
      pictures: [
        { name: "p", shows: "s" },
        { name: "a", shows: "s", like: "p", of: "p" },
      ],
    }),
  ),
);
check(
  "pictures that refer to each other in a circle are refused",
  /circle/.test(
    bad({
      pictures: [
        { name: "a", shows: "s", like: "b" },
        { name: "b", shows: "s", of: "a" },
      ],
    }),
  ),
);
check(
  "a name the OS keeps for itself is refused",
  /may not start with "os-"/.test(bad({ pictures: [{ name: "os-app-icon", shows: "s" }] })),
);
check(
  "a name listed twice is refused",
  /twice/.test(
    bad({
      pictures: [
        { name: "a", shows: "s" },
        { name: "a", shows: "t" },
      ],
    }),
  ),
);
check(
  "too many pictures are refused",
  /at most/.test(bad({ pictures: Array.from({ length: PICTURES_MAX + 1 }, (_, i) => ({ name: "p" + i, shows: "s" })) })),
);
check("a file that is not JSON is refused", /JSON/.test(bad("{not json")));
{
  const d = mkdtempSync(join(tmpdir(), "pai-pics-"));
  const target = join(d, "elsewhere.json");
  writeFileSync(target, JSON.stringify(LIST));
  symlinkSync(target, join(d, "pictures.json"));
  const r = readPictureList(d);
  check("a link in place of the list is refused", !!r && "error" in r, JSON.stringify(r));
}

// ── what the model is asked ──
{
  const sheet = picturePrompt(LIST.style, read.pictures[0], true);
  const single = picturePrompt(LIST.style, read.pictures[1], false);
  check(
    "a row of frames is asked for as a sheet of that shape",
    sheet.aspect === "4:1" && /exactly 4 frames in one row/.test(sheet.prompt),
  );
  check(
    "with a reference picture the model is told to match it",
    /^Same character/.test(sheet.prompt) && !/^Same character/.test(single.prompt),
  );
  check(
    "a single picture is square and carries the style",
    single.aspect === "1:1" && single.prompt.includes(LIST.style) && /No ground, no shadow, no text/.test(single.prompt),
  );
}

// ── the same character in another style ("of"), and a chain of references ──
{
  const list = {
    style: "lacquer painting",
    pictures: [
      { name: "giong-attack", shows: "the fighter striking", frames: 4, like: "giong-chibi" },
      { name: "giong-chibi", shows: "chibi fighter, big head, flat colours, standing", frames: 4, of: "giong" },
      { name: "giong", shows: "portrait of the hero Giong" },
    ],
  };
  const r = readPictureList(dirWith(list));
  const chibi = picturePrompt(list.style, r.pictures[1], true);
  const attack = picturePrompt(list.style, r.pictures[0], true);
  const portrait = picturePrompt(list.style, r.pictures[2], false);
  check(
    '"of" asks for the same character redrawn, in the style its own words give',
    /SAME character/.test(chibi.prompt) &&
      /Do not copy the reference's art style/.test(chibi.prompt) &&
      !chibi.prompt.includes("lacquer") &&
      chibi.prompt.includes("chibi fighter"),
  );
  check(
    '"like" takes its style from the reference, not from the list',
    /same art style as the reference/.test(attack.prompt) && !attack.prompt.includes("lacquer"),
  );
  check("a picture drawn from nothing carries the list's style", portrait.prompt.includes("Art style: lacquer painting"));
  const maker = standIn();
  const out = await createPictureOrders({ maker, appPictures }).fulfil("chain", dirWith(list));
  check(
    "a chain is made in order: the portrait, its chibi, then the chibi's attack",
    maker.asks.map((a) => a.purpose).join() === "giong,giong-chibi,giong-attack" && out.made.length === 3,
    maker.asks.map((a) => a.purpose).join(),
  );
  check(
    "each is drawn from the picture it names",
    maker.asks[1].refs[0].equals(PNG("giong")) && maker.asks[2].refs[0].equals(PNG("giong-chibi")),
  );
  // Pictures kept before "of" existed keep their stamps: adding an "of" picture to a list makes only that one.
  const before = { style: "s", pictures: [{ name: "old", shows: "an old picture" }] };
  await createPictureOrders({ maker: standIn(), appPictures }).fulfil("grown", dirWith(before));
  const grown = standIn();
  const out2 = await createPictureOrders({ maker: grown, appPictures }).fulfil(
    "grown",
    dirWith({ ...before, pictures: [...before.pictures, { name: "old-chibi", shows: "chibi", of: "old" }] }),
  );
  check(
    "adding a chibi of a kept picture makes only the chibi",
    out2.made.join() === "old-chibi" && out2.kept.join() === "old" && grown.asks.length === 1,
    JSON.stringify(out2),
  );
}

// ── making ──
{
  const maker = standIn();
  const orders = createPictureOrders({ maker, appPictures });
  const seen = [];
  const out = await orders.fulfil("game", dirWith(LIST), (p) => seen.push(`${p.n}/${p.total} ${p.name}`));
  check(
    "all three are made, the reference before the picture that is like it",
    out.made.join() === "knight,village,knight-idle" && out.failed.length === 0,
    JSON.stringify(out),
  );
  check("the cost of the build's pictures is summed", out.usd === 0.09);
  check("progress names each picture", seen.join("|") === "1/3 knight|2/3 village|3/3 knight-idle", seen.join("|"));
  const idle = maker.asks.find((a) => a.purpose === "knight-idle");
  check(
    "the like-picture goes along as the reference",
    idle.refs.length === 1 && idle.refs[0].equals(PNG("knight")) && idle.aspect === "4:1" && idle.app === "game",
  );
  check("they are kept for the app", appPictures.read("game", "knight-idle")?.equals(PNG("knight-idle")) === true);

  const again = standIn();
  const out2 = await createPictureOrders({ maker: again, appPictures }).fulfil("game", dirWith(LIST));
  check(
    "the same words do not pay for the same pictures twice",
    out2.made.length === 0 && out2.kept.length === 3 && again.asks.length === 0,
    JSON.stringify(out2),
  );

  const changed = { ...LIST, pictures: LIST.pictures.map((p) => (p.name === "village" ? { ...p, shows: "a small village at night" } : p)) };
  const third = standIn();
  const out3 = await createPictureOrders({ maker: third, appPictures }).fulfil("game", dirWith(changed));
  check(
    "a picture whose words changed is KEPT: rewording a list pays for nothing",
    out3.made.length === 0 && out3.kept.length === 3 && third.asks.length === 0,
    JSON.stringify(out3),
  );
  const retake = { ...changed, pictures: changed.pictures.map((p) => (p.name === "village" ? { ...p, take: 2 } : p)) };
  const fourth = standIn();
  const out4 = await createPictureOrders({ maker: fourth, appPictures }).fulfil("game", dirWith(retake));
  check(
    'a picture is drawn again when its entry says "take": 2, and only that one',
    out4.made.join() === "village" && out4.kept.length === 2 && fourth.asks.length === 1,
    JSON.stringify(out4),
  );
  const fifth = standIn();
  const out5 = await createPictureOrders({ maker: fifth, appPictures }).fulfil("game", dirWith(retake));
  check("the same take is not drawn a third time", out5.made.length === 0 && fifth.asks.length === 0, JSON.stringify(out5));
  check(
    "a take must be a whole number from 1",
    /take/.test(bad({ pictures: [{ name: "a", shows: "s", take: 0 }] })) &&
      /take/.test(bad({ pictures: [{ name: "a", shows: "s", take: "2" }] })),
  );
}

// ── within one build a picture is made once, whatever happens to its words ──
{
  const maker = standIn();
  const orders = createPictureOrders({ maker, appPictures });
  const first = await orders.fulfil("oneb", dirWith(LIST));
  const reworded = { style: "watercolour", pictures: LIST.pictures.map((p) => ({ ...p, shows: p.shows + ", brighter" })) };
  const second = await orders.fulfil("oneb", dirWith(reworded), () => {}, new Set(first.made));
  check(
    "a list reworded in a repair round of the same build makes nothing again",
    second.made.length === 0 && second.kept.length === 3 && maker.asks.length === 3,
    JSON.stringify(second),
  );
  const later = await orders.fulfil("oneb", dirWith(reworded));
  check(
    "a later build with other words makes nothing again either",
    later.made.length === 0 && maker.asks.length === 3,
    JSON.stringify(later),
  );
}

// ── a long list is made a few at a time, every reference before the pictures that are like it ──
{
  let running = 0,
    most = 0;
  const started = [];
  const slow = {
    make: async (ask) => {
      started.push(ask.purpose);
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 15));
      running--;
      return { ok: true, png: PNG(ask.purpose), usd: 0.03 };
    },
  };
  const heroes = Array.from({ length: 8 }, (_, i) => ({ name: "hero-" + i, shows: "hero " + i }));
  const moves = heroes.map((h) => ({ name: h.name + "-idle", shows: "idle", frames: 4, like: h.name }));
  const out = await createPictureOrders({ maker: slow, appPictures }).fulfil(
    "many",
    dirWith({ style: "s", pictures: [...moves, ...heroes] }),
  );
  check("sixteen pictures are all made", out.made.length === 16 && out.failed.length === 0, JSON.stringify(out.failed));
  check("three at a time, no more", most === 3, String(most));
  check(
    "no animation is asked for before every reference picture has been",
    started.slice(0, 8).every((n) => !n.endsWith("-idle")),
    started.join(","),
  );
}

// ── when it cannot be made ──
{
  const broke = standIn((ask, n) =>
    n === 1 ? { ok: true, png: PNG("a"), usd: 0.03 } : { ok: false, reason: "budget", error: "the budget is used up" },
  );
  const out = await createPictureOrders({ maker: broke, appPictures }).fulfil("poor", dirWith(LIST));
  check(
    "when the budget runs out the rest is not asked for, and each is reported",
    out.made.length === 1 && out.failed.length === 2 && out.failed.every((f) => /budget/.test(f.error)) && broke.asks.length === 2,
    JSON.stringify(out),
  );
  const flaky = standIn((ask) =>
    ask.purpose === "knight" ? { ok: false, reason: "failed", error: "the model refused" } : { ok: true, png: PNG(ask.purpose), usd: 0.03 },
  );
  const out2 = await createPictureOrders({ maker: flaky, appPictures }).fulfil("flaky", dirWith(LIST));
  check(
    "one picture the model refuses does not stop the others",
    out2.made.join() === "village,knight-idle" && out2.failed[0].name === "knight",
    JSON.stringify(out2),
  );
  check(
    "a picture whose reference could not be made is asked for without one",
    flaky.asks.find((a) => a.purpose === "knight-idle").refs.length === 0,
  );
  const notPng = standIn(() => ({ ok: true, png: Buffer.from("<html>"), usd: 0.03 }));
  const out3 = await createPictureOrders({ maker: notPng, appPictures }).fulfil("odd", dirWith(LIST));
  check(
    "an answer that is not a PNG is not kept",
    out3.made.length === 0 && out3.failed.length === 3 && appPictures.read("odd", "knight") === null,
  );
  const refusing = standIn(() => ({ ok: false, reason: "blocked", error: "the provider is refusing this account" }));
  const out4 = await createPictureOrders({ maker: refusing, appPictures }).fulfil("blocked", dirWith(LIST));
  check(
    "when the provider refuses the account the rest of the list is not asked for",
    refusing.asks.length <= 2 && out4.failed.length === 3 && out4.made.length === 0,
    String(refusing.asks.length),
  );
  const garbled = await createPictureOrders({ maker: standIn(), appPictures }).fulfil("x", dirWith("{nope"));
  check(
    "a list that cannot be read is reported, nothing is asked for",
    garbled.failed[0].name === "pictures.json" && garbled.made.length === 0,
  );
  check(
    "an app with no list has no outcome",
    (await createPictureOrders({ maker: standIn(), appPictures }).fulfil("x", dirWith())) === null,
  );
}

// A provider with its own layout (OpenAI: no picture wider than 3:1).
{
  const head = (w, h) => {
    const b = Buffer.alloc(40);
    Buffer.from("89504e470d0a1a0a", "hex").copy(b);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };
  const laid = standIn(() => ({ ok: true, png: head(1536, 512), usd: 0.002 }));
  laid.layout = (frames) => (frames >= 8 ? { aspect: "3:2", rows: 2 } : { aspect: frames >= 4 ? "3:1" : "1:1", rows: 1 });
  const shapes = [];
  const sheets = {
    pictures: [
      { name: "walk", shows: "walking", frames: 4 },
      { name: "run", shows: "running", frames: 8 },
    ],
  };
  const squared = await createPictureOrders({
    maker: laid,
    appPictures,
    shrink: async (png, frames, rows) => (shapes.push({ frames, rows }), head(384 * frames, 384)),
  }).fulfil("laid-out", dirWith(sheets));
  const asks = Object.fromEntries(laid.asks.map((a) => [a.purpose, a]));
  check(
    "a sheet is asked in the provider's own shape, and the prompt says how the frames are laid out",
    asks.walk.aspect === "3:1" && asks.run.aspect === "3:2" && /2 rows of 4/.test(asks.run.prompt) && /in one row/.test(asks.walk.prompt),
    JSON.stringify([asks.walk.aspect, asks.run.aspect]),
  );
  check(
    "the scaler is told how many rows the frames came in, and the squared sheet is kept",
    squared.made.length === 2 && JSON.stringify(shapes.find((x) => x.frames === 8)) === '{"frames":8,"rows":2}',
    JSON.stringify(squared),
  );
  const unsquared = await createPictureOrders({
    maker: laid,
    appPictures,
    shrink: async (png) => png,
    shapeError: () => "needs ffmpeg",
  }).fulfil("laid-out-raw", dirWith(sheets));
  check(
    "a sheet that could not be squared is not kept (it would be shown squeezed), and the owner is told why",
    unsquared.made.length === 0 &&
      unsquared.failed.length === 2 &&
      unsquared.failed[0].error === "needs ffmpeg" &&
      !appPictures.read("laid-out-raw", "walk"),
    JSON.stringify(unsquared),
  );
}

const failed = results.filter((r) => !r).length;
// The app's icon as a picture: asked for by the list, or drawn for an app that is installed.
{
  const m = standIn();
  const orders = createPictureOrders({ maker: m, appPictures });
  const iconOnly = dirWith({ style: "flat, pastel", icon: { shows: "a paper lantern" } });
  const first = await orders.fulfil("icon-app-one", iconOnly);
  check(
    "a list may ask for the icon alone, and it is made under the OS's own name",
    first && first.made.join() === "os-app-icon" && !!appPictures.read("icon-app-one", "os-app-icon"),
    JSON.stringify(first),
  );
  check(
    "the image model is told it is an icon, in the list's style",
    m.asks.length === 1 &&
      /Art style: flat, pastel/.test(m.asks[0].prompt) &&
      /a paper lantern\. An app icon:/.test(m.asks[0].prompt) &&
      m.asks[0].aspect === "1:1",
    m.asks[0]?.prompt,
  );
  const again = await orders.fulfil("icon-app-one", iconOnly);
  check("an icon that exists is kept by a later build", again.kept.join() === "os-app-icon" && m.asks.length === 1, JSON.stringify(again));
  const retake = await orders.fulfil("icon-app-one", dirWith({ icon: { shows: "a paper lantern", take: 2 } }));
  check("…and drawn again when its take is raised", retake.made.join() === "os-app-icon" && m.asks.length === 2, JSON.stringify(retake));
  check('an "icon" without words is refused', /"icon" must be/.test(readPictureList(dirWith({ icon: { shows: " " } })).error || ""));
  check(
    "an app's own picture still may not take the icon's name",
    /os-/.test(readPictureList(dirWith({ pictures: [{ name: "os-app-icon", shows: "x" }] })).error || ""),
  );

  const d1 = await orders.drawIcon("icon-app-two", "a steaming bowl", "flat, pastel");
  check(
    "an installed app's icon is drawn without a build",
    d1.ok === true &&
      !!appPictures.read("icon-app-two", "os-app-icon") &&
      /a steaming bowl\. An app icon:/.test(m.asks.at(-1).prompt) &&
      m.asks.at(-1).app === "icon-app-two",
    JSON.stringify(d1),
  );
  const before = m.asks.length;
  const d2 = await orders.drawIcon("icon-app-two", "a steaming bowl, seen from above");
  check("…and drawn again when asked again", d2.ok === true && m.asks.length === before + 1);
  check("…but not without words", (await orders.drawIcon("icon-app-two", "  ")).ok === false && m.asks.length === before + 1);
  const broke = createPictureOrders({
    maker: standIn(() => ({ ok: false, reason: "budget", error: "the month's budget is used up" })),
    appPictures,
  });
  const d3 = await broke.drawIcon("icon-app-three", "a kite");
  check(
    "no budget: no icon, the reason is given, and the caller is told to stop asking",
    d3.ok === false && d3.stops === true && /budget/.test(d3.error) && !appPictures.read("icon-app-three", "os-app-icon"),
    JSON.stringify(d3),
  );
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
