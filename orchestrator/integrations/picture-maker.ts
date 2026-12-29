// The picture maker (docs/graphics.md): the OS asks an image model for a picture. One function: a prompt and
// optional reference pictures in, a PNG out. The key stays in the vault and is never logged or returned. Every
// request that returned a picture is one line of a ledger: when, which model, for what.
//
// The OS keeps no price and no budget (until 2026-12-22 it did: an estimate per picture, summed against a
// monthly limit). The estimate was off, a model the owner names by hand has no price the OS knows, and a limit
// counted in wrong figures stopped pictures at the wrong time. What is spent is read at the provider.
//
// Two providers, chosen by the owner (with the model, and for OpenAI the quality):
//   gemini — Google's Interactions API. Any shape of picture, so a row of N frames is asked as N:1.
//   openai — the Images API. No picture wider than 3:1, so a row of four frames is asked at 3:1 and eight
//            frames as two rows of four; the caller squares the frames afterwards (files/picture-shrink.ts).
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { messageOf } from "../lib/request-failure.ts";
import { readVaultSecret } from "../security/vault.ts";

/** The names the key may have in the vault (vault-catalog.mjs lists the same ones). */
export const PICTURE_KEY_NAMES = ["GEMINI", "GEMINI_API_KEY", "gemini"];
export const OPENAI_KEY_NAMES = ["OPENAI", "OPENAI_API_KEY", "openai"];
export const PICTURE_PROVIDERS = ["gemini", "openai"] as const;
export type PictureProvider = (typeof PICTURE_PROVIDERS)[number];
export const PICTURE_QUALITIES = ["low", "medium", "high"];

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const OPENAI = "https://api.openai.com/v1";
// The shapes the OpenAI models make, by the shape asked for.
const OPENAI_SIZE: Record<string, string> = {
  "1:1": "1024x1024",
  "2:1": "1536x768",
  "3:1": "1536x512",
  "3:2": "1536x1024",
  "16:9": "1536x1024", // the widest it makes that is not a strip
  "2:3": "1024x1536",
  "9:16": "1024x1536",
};
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

/** How a row of frames is asked from a provider: the picture's shape, and how many rows the frames are in. */
export type FrameLayout = { aspect: string; rows: number };
const REFS_MAX = 4;
const REF_BYTES_MAX = 4 * 1024 * 1024;
const PROMPT_MAX = 4000;

export type PictureAsk = {
  prompt: string;
  /** PNG pictures the new one must match (the same character in another pose). */
  refs?: Buffer[];
  /** Width to height, e.g. "1:1", or "4:1" for a row of four frames. */
  aspect?: string;
  /** Who it is for, kept in the ledger: an app id and a short word for the use. */
  app?: string;
  purpose?: string;
  /**
   * "transparent" (the default): a subject with nothing behind it, for an app to place (a sprite, an icon).
   * "opaque": a whole picture with its own background (a wallpaper, an illustration).
   */
  background?: "transparent" | "opaque";
};
export type PictureAnswer =
  | { ok: true; png: Buffer; provider: PictureProvider; model: string }
  | { ok: false; reason: "no-key" | "blocked" | "failed"; error: string };

type Deps = {
  tx: (key: string, vars?: Record<string, unknown>) => string;
  logActivity: (kind: string, text: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export const createPictureMaker = ({ tx, logActivity, fetchImpl = fetch, now = () => new Date() }: Deps) => {
  const ledgerFile = () => paths.registry("picture-ledger.jsonl");
  const settingsFile = () => paths.registry("settings.json");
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

  /** How this provider is asked for a row of `frames` frames. */
  const layout = (frames: number): FrameLayout => {
    if (provider() !== "openai") return { aspect: `${frames}:1`, rows: 1 };
    if (frames >= 8) return { aspect: "3:2", rows: 2 };
    return { aspect: frames >= 4 ? "3:1" : frames === 2 ? "2:1" : "1:1", rows: 1 };
  };

  const key = (p: PictureProvider = provider()): string => {
    for (const name of p === "openai" ? OPENAI_KEY_NAMES : PICTURE_KEY_NAMES) {
      const v = readVaultSecret(name);
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  };

  /** One request to OpenAI: a new picture, or one drawn from reference pictures (the "edits" route). */
  const askOpenAi = (secret: string, model: string, prompt: string, refs: Buffer[], aspect: string, background: string) => {
    const fields = {
      model,
      prompt,
      size: OPENAI_SIZE[aspect] || OPENAI_SIZE["1:1"],
      quality: quality(),
      background,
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

  /**
   * Make one picture. Never throws; never puts the key in what it returns or logs.
   */
  const make = async (ask: PictureAsk): Promise<PictureAnswer> => {
    const secret = key();
    if (!secret) return { ok: false, reason: "no-key", error: tx("picture.noKey") };
    const prompt = String(ask.prompt || "")
      .trim()
      .slice(0, PROMPT_MAX);
    if (!prompt) return { ok: false, reason: "failed", error: tx("picture.failed", { error: "empty prompt" }) };
    const refs = (ask.refs || []).filter((b) => Buffer.isBuffer(b) && b.length > 0 && b.length <= REF_BYTES_MAX).slice(0, REFS_MAX);
    const aspect = /^\d{1,2}:\d{1,2}$/.test(String(ask.aspect || "")) ? String(ask.aspect) : "1:1";
    const who = provider();
    const model = modelOf(who);
    const background = ask.background === "opaque" ? "opaque" : "transparent";
    try {
      const res =
        who === "openai"
          ? await askOpenAi(secret, model, prompt, refs, aspect, background)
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
                  // Only asked for when wanted: without it the model paints its own background.
                  ...(background === "transparent" ? { background: "transparent" } : {}),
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
      if (who === "openai") {
        data = typeof json?.data?.[0]?.b64_json === "string" ? json.data[0].b64_json : "";
      } else {
        const blocks = (Array.isArray(json?.steps) ? json.steps : [])
          .filter((s: any) => s && s.type === "model_output")
          .flatMap((s: any) => (Array.isArray(s.content) ? s.content : []));
        data = blocks.find((b: any) => b && b.type === "image" && typeof b.data === "string" && b.data)?.data || "";
      }
      if (!data) {
        // Only a request that returned a picture is a line of the ledger.
        log.warn("picture", "the image model answered without a picture");
        return { ok: false, reason: "failed", error: tx("picture.failed", { error: "no picture in the answer" }) };
      }
      const png = Buffer.from(data, "base64");
      mkdirSync(dirname(ledgerFile()), { recursive: true });
      appendFileSync(
        ledgerFile(),
        JSON.stringify({
          at: now().toISOString(),
          provider: who,
          model,
          app: ask.app || "",
          purpose: ask.purpose || "",
        }) + "\n",
      );
      logActivity("picture", tx("picture.made.log", { app: ask.app || "-", model }));
      return { ok: true, png, provider: who, model };
    } catch (e: any) {
      const why = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timed out" : messageOf(e).slice(0, 200); // (a refused header is quoted by fetch with the key in it)
      log.warn("picture", `the request to the image model failed: ${why}`);
      return { ok: false, reason: "failed", error: tx("picture.failed", { error: why }) };
    }
  };

  /** What the owner's choice of image model is, and which providers have a key. Never the key. */
  const handleGetPictures = () => ({
    ok: true,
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
   * The owner sets the provider, its model, the quality. Only what the request names is changed; one bad
   * value changes nothing.
   */
  const handleSetPictures = (body: { provider?: unknown; model?: unknown; quality?: unknown }) => {
    const s = readJsonOr(settingsFile(), {});
    const said: string[] = [];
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

  return { make, layout, handleGetPictures, handleSetPictures, handleGetPictureModels };
};
