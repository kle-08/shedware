// The picture maker (docs/graphics.md): the OS asks an image model for a picture. One function: a prompt and
// optional reference pictures in, a PNG out. The key stays in the vault and is never logged or returned. Every
// paid request is written to a ledger, and a request that would pass the owner's monthly budget is refused
// before anything is sent. The budget is the owner's, changed from Settings.
//
// Two providers, chosen by the owner in Settings (with the model, and for OpenAI the quality):
//   gemini — Google's Interactions API. Any shape of picture, so a row of N frames is asked as N:1. One price
//            per picture (PAI_IMAGE_USD).
//   openai — the Images API. Priced by tokens, which the answer reports: the ledger holds what was really
//            paid. No picture wider than 3:1, so a row of four frames is asked at 3:1 and eight frames as two
//            rows of four; the caller squares the frames afterwards (files/picture-shrink.ts).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { readVaultSecret } from "../security/vault.ts";

/** The names the key may have in the vault (vault-catalog.mjs lists the same ones). */
export const PICTURE_KEY_NAMES = ["GEMINI", "GEMINI_API_KEY", "gemini"];
export const OPENAI_KEY_NAMES = ["OPENAI", "OPENAI_API_KEY", "openai"];
export const PICTURE_PROVIDERS = ["gemini", "openai"] as const;
export type PictureProvider = (typeof PICTURE_PROVIDERS)[number];
export const PICTURE_QUALITIES = ["low", "medium", "high"];

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const OPENAI = "https://api.openai.com/v1";
// What one OpenAI picture is taken to cost BEFORE it is made, for the budget check (with a reference picture
// in). After it is made the ledger holds the real cost, from the tokens the answer reports.
const OPENAI_ESTIMATE: Record<string, number> = { low: 0.02, medium: 0.07, high: 0.25 };
// The shapes the OpenAI models make, by the shape asked for.
const OPENAI_SIZE: Record<string, string> = { "1:1": "1024x1024", "2:1": "1536x768", "3:1": "1536x512", "3:2": "1536x1024" };
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** How a row of frames is asked from a provider: the picture's shape, and how many rows the frames are in. */
export type FrameLayout = { aspect: string; rows: number };
const REFS_MAX = 4;
const REF_BYTES_MAX = 4 * 1024 * 1024;
const PROMPT_MAX = 4000;
const BUDGET_MAX = 1000;

export type PictureAsk = {
  prompt: string;
  /** PNG pictures the new one must match (the same character in another pose). */
  refs?: Buffer[];
  /** Width to height, e.g. "1:1", or "4:1" for a row of four frames. */
  aspect?: string;
  /** Who it is for, kept in the ledger: an app id and a short word for the use. */
  app?: string;
  purpose?: string;
};
export type PictureAnswer =
  { ok: true; png: Buffer; usd: number } | { ok: false; reason: "off" | "no-key" | "budget" | "blocked" | "failed"; error: string };

type Deps = {
  tx: (key: string, vars?: Record<string, unknown>) => string;
  logActivity: (kind: string, text: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export const createPictureMaker = ({ tx, logActivity, fetchImpl = fetch, now = () => new Date() }: Deps) => {
  const ledgerFile = () => paths.registry("picture-ledger.jsonl");
  const settingsFile = () => paths.registry("settings.json");
  // The owner's month, in the machine's time zone: "2026-12".
  const month = (d = now()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const own = (): Record<string, any> => readJsonOr(settingsFile(), {});

  /** The provider the owner chose (Gemini until they choose). */
  const provider = (): PictureProvider => (own().pictureProvider === "openai" ? "openai" : "gemini");
  /** The model asked: the owner's choice for this provider, else the configured one. */
  const modelOf = (p: PictureProvider = provider()): string => {
    const chosen = own().pictureModels?.[p];
    return typeof chosen === "string" && MODEL_RE.test(chosen)
      ? chosen
      : p === "openai"
        ? settings.str("PAI_OPENAI_IMAGE_MODEL")
        : settings.str("PAI_IMAGE_MODEL");
  };
  const quality = (): string => (PICTURE_QUALITIES.includes(own().pictureQuality) ? own().pictureQuality : "low");
  /** What one picture is taken to cost before it is made. */
  const priceUsd = () => (provider() === "openai" ? OPENAI_ESTIMATE[quality()] : settings.num("PAI_IMAGE_USD"));

  /** How this provider is asked for a row of `frames` frames. */
  const layout = (frames: number): FrameLayout => {
    if (provider() !== "openai") return { aspect: `${frames}:1`, rows: 1 };
    if (frames >= 8) return { aspect: "3:2", rows: 2 };
    return { aspect: frames >= 4 ? "3:1" : frames === 2 ? "2:1" : "1:1", rows: 1 };
  };

  /** The monthly budget in USD: what the owner set in Settings, else the configured default. 0 = off. */
  const budgetUsd = (): number => {
    const own = Number(readJsonOr(settingsFile(), {}).pictureBudgetUsd);
    return Number.isFinite(own) && own >= 0 ? own : settings.num("PAI_IMAGE_BUDGET_USD");
  };

  /** What was spent in a month, read from the ledger (a damaged line counts for nothing). */
  const spentUsd = (m = month()): number => {
    if (!existsSync(ledgerFile())) return 0;
    let sum = 0;
    for (const line of readFileSync(ledgerFile(), "utf8").split("\n")) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (row.month === m && Number.isFinite(row.usd)) sum += row.usd;
      } catch {
        /* a damaged line: skip it */
      }
    }
    return Math.round(sum * 10000) / 10000;
  };

  const key = (p: PictureProvider = provider()): string => {
    for (const name of p === "openai" ? OPENAI_KEY_NAMES : PICTURE_KEY_NAMES) {
      const v = readVaultSecret(name);
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  };

  /** One request to OpenAI: a new picture, or one drawn from reference pictures (the "edits" route). */
  const askOpenAi = (secret: string, model: string, prompt: string, refs: Buffer[], aspect: string) => {
    const fields = {
      model,
      prompt,
      size: OPENAI_SIZE[aspect] || OPENAI_SIZE["1:1"],
      quality: quality(),
      background: "transparent",
      output_format: "png",
    };
    const signal = AbortSignal.timeout(180000);
    if (!refs.length)
      return fetchImpl(`${OPENAI}/images/generations`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify({ ...fields, n: 1 }),
        signal,
      });
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    for (const [i, b] of refs.entries())
      form.append(refs.length > 1 ? "image[]" : "image", new Blob([new Uint8Array(b)], { type: "image/png" }), `ref${i}.png`);
    return fetchImpl(`${OPENAI}/images/edits`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: form, signal });
  };

  /** What an OpenAI picture cost, from the tokens its answer reports; null when it reports none. */
  const openAiUsd = (usage: any): number | null => {
    const out = Number(usage?.output_tokens);
    if (!Number.isFinite(out) || out <= 0) return null;
    const text = Number(usage?.input_tokens_details?.text_tokens) || 0;
    const image = Number(usage?.input_tokens_details?.image_tokens) || 0;
    const usd =
      (out * settings.num("PAI_OPENAI_IMAGE_OUT_USD") +
        text * settings.num("PAI_OPENAI_IMAGE_TEXT_USD") +
        image * settings.num("PAI_OPENAI_IMAGE_IN_USD")) /
      1e6;
    return Math.round(usd * 100000) / 100000;
  };

  // Requests on their way count against the budget too: two builds asking at once must not both fit in the
  // last few cents.
  let underway = 0;

  /**
   * Make one picture. Never throws; never puts the key in what it returns or logs.
   */
  const make = async (ask: PictureAsk): Promise<PictureAnswer> => {
    const budget = budgetUsd();
    if (budget <= 0) return { ok: false, reason: "off", error: tx("picture.off") };
    const secret = key();
    if (!secret) return { ok: false, reason: "no-key", error: tx("picture.noKey") };
    const price = priceUsd();
    const spent = spentUsd();
    if (spent + underway * price + price > budget + 1e-9)
      return { ok: false, reason: "budget", error: tx("picture.budget", { spent: spent.toFixed(2), budget: budget.toFixed(2) }) };
    const prompt = String(ask.prompt || "")
      .trim()
      .slice(0, PROMPT_MAX);
    if (!prompt) return { ok: false, reason: "failed", error: tx("picture.failed", { error: "empty prompt" }) };
    const refs = (ask.refs || []).filter((b) => Buffer.isBuffer(b) && b.length > 0 && b.length <= REF_BYTES_MAX).slice(0, REFS_MAX);
    const aspect = /^\d{1,2}:\d{1,2}$/.test(String(ask.aspect || "")) ? String(ask.aspect) : "1:1";
    const who = provider();
    const model = modelOf(who);
    underway += 1;
    try {
      const res =
        who === "openai"
          ? await askOpenAi(secret, model, prompt, refs, aspect)
          : await fetchImpl(ENDPOINT, {
              method: "POST",
              headers: { "x-goog-api-key": secret, "content-type": "application/json", "api-revision": "2026-05-20" },
              body: JSON.stringify({
                model,
                input: [
                  { type: "text", text: prompt },
                  ...refs.map((b) => ({ type: "image", mime_type: "image/png", data: b.toString("base64") })),
                ],
                response_format: {
                  type: "image",
                  background: "transparent",
                  mime_type: "image/png",
                  aspect_ratio: aspect,
                  image_size: "1K",
                },
              }),
              signal: AbortSignal.timeout(120000),
            });
      const json: any = await res.json().catch(() => null);
      if (!res.ok) {
        // A key never belongs in a message, and one provider quotes part of it back.
        const why = String(json?.error?.message || json?.error || `HTTP ${res.status}`)
          .replace(/sk-[\w*-]+/g, "[key]")
          .slice(0, 200);
        log.warn("picture", `the image model answered ${res.status}: ${why}`);
        // The provider refuses the ACCOUNT, not this picture (no credit left, a wrong key, a quota): every
        // further request would get the same answer, so a caller with a list stops asking.
        const account = [401, 402, 403, 429].includes(res.status);
        return {
          ok: false,
          reason: account ? "blocked" : "failed",
          error: tx(account ? "picture.blocked" : "picture.failed", { error: why }),
        };
      }
      let data = "";
      let usd = price;
      if (who === "openai") {
        data = typeof json?.data?.[0]?.b64_json === "string" ? json.data[0].b64_json : "";
        usd = openAiUsd(json?.usage) ?? price;
      } else {
        const blocks = (Array.isArray(json?.steps) ? json.steps : [])
          .filter((s: any) => s && s.type === "model_output")
          .flatMap((s: any) => (Array.isArray(s.content) ? s.content : []));
        data = blocks.find((b: any) => b && b.type === "image" && typeof b.data === "string" && b.data)?.data || "";
      }
      if (!data) {
        // Only a request that returned a picture is paid for in the ledger.
        log.warn("picture", "the image model answered without a picture");
        return { ok: false, reason: "failed", error: tx("picture.failed", { error: "no picture in the answer" }) };
      }
      const png = Buffer.from(data, "base64");
      mkdirSync(dirname(ledgerFile()), { recursive: true });
      appendFileSync(
        ledgerFile(),
        JSON.stringify({
          at: now().toISOString(),
          month: month(),
          usd,
          provider: who,
          model,
          app: ask.app || "",
          purpose: ask.purpose || "",
        }) + "\n",
      );
      logActivity("picture", tx("picture.made.log", { app: ask.app || "-", usd: usd.toFixed(usd < 0.01 ? 3 : 2) }));
      return { ok: true, png, usd };
    } catch (e: any) {
      const why = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timed out" : String(e?.message || e).slice(0, 200);
      log.warn("picture", `the request to the image model failed: ${why}`);
      return { ok: false, reason: "failed", error: tx("picture.failed", { error: why }) };
    } finally {
      underway -= 1;
    }
  };

  /** Whether one more picture could be made now, and if not why: for a caller that plans several. */
  const room = (count = 1): { ok: boolean; reason?: "off" | "no-key" | "budget"; left: number } => {
    const budget = budgetUsd();
    const left = Math.max(0, Math.round((budget - spentUsd() - underway * priceUsd()) * 10000) / 10000);
    if (budget <= 0) return { ok: false, reason: "off", left: 0 };
    if (!key()) return { ok: false, reason: "no-key", left };
    return count * priceUsd() > left + 1e-9 ? { ok: false, reason: "budget", left } : { ok: true, left };
  };

  /** What Settings shows: the budget, what this month took, whether a key is there. Never the key. */
  const handleGetPictures = () => ({
    ok: true,
    budgetUsd: budgetUsd(),
    spentUsd: spentUsd(),
    month: month(),
    priceUsd: priceUsd(),
    provider: provider(),
    providers: PICTURE_PROVIDERS.map((p) => ({ id: p, model: modelOf(p), keySet: !!key(p) })),
    model: modelOf(),
    quality: quality(),
    keySet: !!key(),
  });

  /** The image models the chosen provider's account offers, for the owner to pick from. Never throws. */
  const handleGetPictureModels = async () => {
    const who = provider();
    if (who !== "openai") return { ok: true, provider: who, models: [settings.str("PAI_IMAGE_MODEL")] };
    const secret = key(who);
    if (!secret) return { ok: true, provider: who, models: [modelOf(who)] };
    try {
      const res = await fetchImpl(`${OPENAI}/models`, {
        headers: { authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json().catch(() => null);
      const ids = (Array.isArray(json?.data) ? json.data : [])
        .map((m: any) => String(m?.id || ""))
        .filter((id: string) => /image/i.test(id) && MODEL_RE.test(id))
        .sort();
      return { ok: true, provider: who, models: ids.length ? ids : [modelOf(who)] };
    } catch {
      return { ok: true, provider: who, models: [modelOf(who)] };
    }
  };

  /**
   * The owner sets the monthly budget (0 turns the picture maker off), the provider, its model, the quality.
   * Only what the request names is changed; one bad value changes nothing.
   */
  const handleSetPictures = (body: { budgetUsd?: unknown; provider?: unknown; model?: unknown; quality?: unknown }) => {
    const s = readJsonOr(settingsFile(), {});
    const said: string[] = [];
    if (body?.budgetUsd !== undefined) {
      const text = String(body.budgetUsd ?? "").trim();
      const v = text === "" ? NaN : Number(text);
      if (!Number.isFinite(v) || v < 0 || v > BUDGET_MAX) return { ok: false, error: tx("picture.budget.invalid", { max: BUDGET_MAX }) };
      s.pictureBudgetUsd = Math.round(v * 100) / 100;
      said.push(tx("picture.budget.set.log", { budget: s.pictureBudgetUsd.toFixed(2) }));
    }
    if (body?.provider !== undefined) {
      if (!PICTURE_PROVIDERS.includes(body.provider as PictureProvider)) return { ok: false, error: tx("picture.provider.invalid") };
      s.pictureProvider = body.provider;
    }
    const who: PictureProvider = s.pictureProvider === "openai" ? "openai" : "gemini";
    if (body?.model !== undefined) {
      const m = String(body.model ?? "").trim();
      if (m && !MODEL_RE.test(m)) return { ok: false, error: tx("picture.model.invalid") };
      s.pictureModels = { ...(s.pictureModels || {}) };
      if (m) s.pictureModels[who] = m;
      else delete s.pictureModels[who]; // empty: back to the configured model
    }
    if (body?.quality !== undefined) {
      if (!PICTURE_QUALITIES.includes(String(body.quality))) return { ok: false, error: tx("picture.quality.invalid") };
      s.pictureQuality = String(body.quality);
    }
    mkdirSync(dirname(settingsFile()), { recursive: true });
    writeJsonAtomic(settingsFile(), s);
    if (body?.provider !== undefined || body?.model !== undefined || body?.quality !== undefined)
      said.push(tx("picture.model.set.log", { provider: who, model: modelOf(who) }));
    for (const line of said) logActivity("settings", line);
    return { ...handleGetPictures(), ok: true };
  };

  return { make, room, layout, budgetUsd, spentUsd, handleGetPictures, handleSetPictures, handleGetPictureModels };
};
