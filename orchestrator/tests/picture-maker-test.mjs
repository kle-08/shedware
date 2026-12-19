// The picture maker (integrations/picture-maker.ts): a key from the vault, a ledger, and a monthly budget
// that is checked BEFORE anything is sent. The image model is a stand-in here: nothing is sent or paid.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";
import { createPictureMaker, PICTURE_KEY_NAMES } from "../integrations/picture-maker.ts";
import { vaultFile } from "../security/vault.ts";
import { MESSAGES } from "../i18n/messages/server.mjs";
import { makeT } from "../i18n/i18n.mjs";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const t = makeT(MESSAGES);
const tx = (key, vars) => t(key, vars, "en");
const SECRET = "test-key-do-not-leak-123";
const setVault = (obj) => {
  mkdirSync(dirname(vaultFile()), { recursive: true });
  writeFileSync(vaultFile(), JSON.stringify(obj));
};
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const picture = {
  steps: [
    {
      type: "model_output",
      content: [
        { type: "text", text: "here" },
        { type: "image", data: PNG.toString("base64") },
      ],
    },
  ],
};

/** A maker whose model is a stand-in; `calls` are the requests it was sent. */
const maker = (reply = () => answer(picture), when = () => new Date(2026, 11, 18, 10)) => {
  const calls = [];
  const logged = [];
  const m = createPictureMaker({
    tx,
    logActivity: (kind, text) => logged.push(`${kind}: ${text}`),
    now: when,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return reply(calls.length);
    },
  });
  return { m, calls, logged };
};
const ledger = () =>
  existsSync(paths.registry("picture-ledger.jsonl"))
    ? readFileSync(paths.registry("picture-ledger.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

// No key in the vault: refused, nothing sent.
{
  setVault({});
  const { m, calls } = maker();
  const r = await m.make({ prompt: "a knight" });
  check("without a key nothing is sent", r.ok === false && r.reason === "no-key" && calls.length === 0, JSON.stringify(r));
  check("…and Settings is told there is no key", m.handleGetPictures().keySet === false);
}

setVault({ [PICTURE_KEY_NAMES[0]]: SECRET });

// A picture: the request, the answer, the ledger.
{
  const { m, calls, logged } = maker();
  const ref = Buffer.from("reference");
  const r = await m.make({ prompt: "a knight", refs: [ref], aspect: "4:1", app: "game", purpose: "sprite" });
  const body = JSON.parse(calls[0].init.body);
  check(
    "a picture comes back as bytes",
    r.ok === true && Buffer.compare(r.png, PNG) === 0 && r.usd === 0.0336,
    JSON.stringify({ ...r, png: undefined }),
  );
  check(
    "the key goes in a header, not in the body or the address",
    calls[0].init.headers["x-goog-api-key"] === SECRET && !calls[0].init.body.includes(SECRET) && !calls[0].url.includes(SECRET),
  );
  check(
    "the request asks for a transparent PNG of the asked shape, with the reference picture",
    body.response_format.background === "transparent" &&
      body.response_format.aspect_ratio === "4:1" &&
      body.input.length === 2 &&
      body.input[1].data === ref.toString("base64"),
    JSON.stringify(body.response_format),
  );
  const rows = ledger();
  check(
    "the paid request is in the ledger, with who it was for",
    rows.length === 1 && rows[0].usd === 0.0336 && rows[0].app === "game" && rows[0].month === "2026-12",
    JSON.stringify(rows),
  );
  check("the key is in no ledger line and no activity line", !JSON.stringify(rows).includes(SECRET) && !logged.join("|").includes(SECRET));
  check(
    "Settings sees what the month took",
    m.handleGetPictures().spentUsd === 0.0336 && m.handleGetPictures().budgetUsd === 5 && m.handleGetPictures().keySet === true,
  );
  check("what Settings is given holds no key", !JSON.stringify(m.handleGetPictures()).includes(SECRET));
}

// The budget: checked before sending.
{
  const { m, calls } = maker();
  check(
    "a budget must be a number in range",
    m.handleSetPictures({ budgetUsd: "a lot" }).ok === false &&
      m.handleSetPictures({ budgetUsd: -1 }).ok === false &&
      m.handleSetPictures({ budgetUsd: 5000 }).ok === false,
  );
  check(
    "the owner's budget is kept",
    m.handleSetPictures({ budgetUsd: "0.05" }).budgetUsd === 0.05 &&
      readFileSync(paths.registry("settings.json"), "utf8").includes("pictureBudgetUsd"),
  );
  const r = await m.make({ prompt: "one more" });
  check(
    "a picture that would pass the budget is refused before anything is sent",
    r.ok === false && r.reason === "budget" && calls.length === 0 && /0\.03 of 0\.05/.test(r.error),
    JSON.stringify(r),
  );
  check("room() says the same without asking the model", m.room(1).ok === false && m.room(1).reason === "budget");
  m.handleSetPictures({ budgetUsd: 0 });
  const off = await m.make({ prompt: "x" });
  check("a budget of 0 turns the picture maker off", off.ok === false && off.reason === "off" && calls.length === 0);
  m.handleSetPictures({ budgetUsd: 5 });
}

// Two requests at once must not both fit in the last few cents.
{
  const { m } = maker();
  m.handleSetPictures({ budgetUsd: 0.08 }); // 0.0336 spent: room for exactly one more
  const both = await Promise.all([m.make({ prompt: "a" }), m.make({ prompt: "b" })]);
  check(
    "of two requests at once only the one that fits is sent",
    both.filter((r) => r.ok).length === 1 && both.filter((r) => !r.ok)[0].reason === "budget",
    JSON.stringify(both.map((r) => r.ok || r.reason)),
  );
  m.handleSetPictures({ budgetUsd: 5 });
}

// Failures are not paid for.
{
  const before = ledger().length;
  const refused = maker(() => answer({ error: { message: "prompt was blocked" } }, 400));
  const r1 = await refused.m.make({ prompt: "x" });
  const empty = maker(() => answer({ steps: [{ type: "model_output", content: [{ type: "text", text: "sorry" }] }] }));
  const r2 = await empty.m.make({ prompt: "x" });
  const broken = maker(() => {
    throw new Error("socket hang up");
  });
  const r3 = await broken.m.make({ prompt: "x" });
  check(
    "a refusal says why and is not paid for",
    r1.ok === false && /prompt was blocked/.test(r1.error) && ledger().length === before,
    JSON.stringify(r1),
  );
  check("an answer with no picture is not paid for", r2.ok === false && r2.reason === "failed" && ledger().length === before);
  check("a broken connection does not throw", r3.ok === false && /socket hang up/.test(r3.error));
  check("no failure text holds the key", ![r1, r2, r3].some((r) => JSON.stringify(r).includes(SECRET)));
  const noCredit = maker(() => answer({ error: { message: "Your prepayment credits are depleted." } }, 402));
  const r4 = await noCredit.m.make({ prompt: "x" });
  check(
    "an account the provider refuses (no credit left) is told apart from one refused picture",
    r4.ok === false && r4.reason === "blocked" && /credits are depleted/.test(r4.error) && r1.reason === "failed",
    JSON.stringify(r4),
  );
}

// A new month starts at zero.
{
  const january = maker(undefined, () => new Date(2027, 0, 2, 9));
  check(
    "a new month starts from nothing spent",
    january.m.handleGetPictures().spentUsd === 0 && january.m.handleGetPictures().month === "2027-01",
  );
}

// The other provider: OpenAI. The owner chooses it in Settings, with the model and the quality.
{
  setVault({ [PICTURE_KEY_NAMES[0]]: SECRET, OPENAI: "sk-test-openai-do-not-leak" });
  const said = {
    data: [{ b64_json: PNG.toString("base64") }],
    usage: { output_tokens: 196, input_tokens_details: { text_tokens: 80, image_tokens: 1024 } },
  };
  const { m, calls, logged } = maker(
    () => answer(said),
    () => new Date(2027, 1, 3, 9),
  );
  check(
    "a provider that is not one is refused",
    m.handleSetPictures({ provider: "midjourney" }).ok === false && m.handleGetPictures().provider === "gemini",
  );
  const set = m.handleSetPictures({ provider: "openai", quality: "low" });
  check(
    "the owner chooses OpenAI: its configured model is asked, and its own key is the one looked for",
    set.ok && set.provider === "openai" && set.model === "gpt-image-2.5-flare" && set.keySet === true && set.quality === "low",
    JSON.stringify(set),
  );
  check(
    "a row of frames is asked in a shape OpenAI can make: four at 3:1, eight as two rows",
    JSON.stringify([m.layout(1), m.layout(2), m.layout(4), m.layout(8)]) ===
      '[{"aspect":"1:1","rows":1},{"aspect":"2:1","rows":1},{"aspect":"3:1","rows":1},{"aspect":"3:2","rows":2}]',
  );
  const r = await m.make({ prompt: "a knight", aspect: "3:1", app: "game", purpose: "knight" });
  const sent = JSON.parse(calls[0].init.body);
  check(
    "a new picture goes to the generations route, transparent, in the size for its shape",
    r.ok &&
      calls[0].url.endsWith("/v1/images/generations") &&
      sent.model === "gpt-image-2.5-flare" &&
      sent.size === "1536x512" &&
      sent.quality === "low" &&
      sent.background === "transparent" &&
      calls[0].init.headers.authorization === "Bearer sk-test-openai-do-not-leak",
    JSON.stringify(sent),
  );
  // 196 out at $30/M + 80 text at $5/M + 1024 image at $8/M = 0.00588 + 0.0004 + 0.008192
  check(
    "the ledger holds what the answer's tokens cost, not an estimate",
    Math.abs(r.usd - 0.01447) < 0.00001 && ledger().at(-1).usd === r.usd && ledger().at(-1).provider === "openai",
    String(r.usd),
  );
  const withRef = await m.make({ prompt: "the knight again", refs: [PNG], app: "game" });
  check(
    "a picture drawn from a reference goes to the edits route as a form",
    withRef.ok &&
      calls[1].url.endsWith("/v1/images/edits") &&
      calls[1].init.body instanceof FormData &&
      calls[1].init.body.get("model") === "gpt-image-2.5-flare" &&
      !!calls[1].init.body.get("image"),
  );
  m.handleSetPictures({ model: "gpt-image-2.6-flare", quality: "medium" });
  await m.make({ prompt: "x" });
  check(
    "the owner's own model and quality are what is asked",
    JSON.parse(calls[2].init.body).model === "gpt-image-2.6-flare" && JSON.parse(calls[2].init.body).quality === "medium",
  );
  check(
    "a model name that is not one is refused",
    m.handleSetPictures({ model: "bad name; rm" }).ok === false && m.handleGetPictures().model === "gpt-image-2.6-flare",
  );
  m.handleSetPictures({ model: "" });
  check("an empty model goes back to the configured one", m.handleGetPictures().model === "gpt-image-2.5-flare");
  const refusing = maker(
    () => answer({ error: { message: "Incorrect API key provided: sk-proj-abc*****xyz." } }, 401),
    () => new Date(2027, 1, 3, 9),
  );
  const bad = await refusing.m.make({ prompt: "x" });
  check(
    "a refused key is told as the account being refused, and the provider's echo of the key is cut out",
    bad.reason === "blocked" && !/sk-proj/.test(bad.error) && /\[key\]/.test(bad.error),
    bad.error,
  );
  const listing = maker(
    () => answer({ data: [{ id: "gpt-5" }, { id: "gpt-image-2.5-flare" }, { id: "gpt-image-2" }] }),
    () => new Date(2027, 1, 3, 9),
  );
  const models = await listing.m.handleGetPictureModels();
  check(
    "the account's image models are listed for the owner to pick from",
    models.ok && models.provider === "openai" && models.models.join() === "gpt-image-2,gpt-image-2.5-flare",
    JSON.stringify(models),
  );
  check(
    "nothing said or logged holds either key",
    ![set, r, withRef, bad, models, logged].some((x) => /do-not-leak/.test(JSON.stringify(x))),
  );
  m.handleSetPictures({ provider: "gemini" });
  check(
    "back on Gemini, a row of frames is asked as N:1 in one row",
    JSON.stringify(m.layout(8)) === '{"aspect":"8:1","rows":1}' && m.handleGetPictures().model !== "gpt-image-2.5-flare",
  );
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
