// The model choice the owner makes in Settings → Models: stored in the registry, applied at boot and on every
// change. Moved out of server.mjs unchanged (AUDIT.md Phase 3).
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { writeFileSync } from "node:fs";
import { readJsonOr } from "../lib/json-file.ts";
import { paths } from "./paths.ts";
import { choiceFor, usualModel } from "../llm/models.ts";
import { settings } from "./settings.ts";

type Deps = { logActivity: (kind: string, text: string) => void; tx: (key: string, vars?: Record<string, unknown>) => string };

export const createModelSettings = ({ logActivity, tx }: Deps) => {
  // Chat/model settings (set from the device, so the owner no longer needs PAI_MASTER_MODEL /
  // PAI_AGENT_MODEL env). master.mjs + builder.mjs read these env vars at CALL time, so updating
  // process.env here takes effect for the next master turn / build with no restart. Persisted so it
  // also survives a restart (applied on boot below).
  const SETTINGS_FILE = paths.registry("settings.json");
  const VALID_MODELS = new Set(["sonnet", "opus", "haiku"]);
  const loadSettings = () => readJsonOr(SETTINGS_FILE, {});
  const saveSettings = (s: Record<string, unknown>) => {
    try {
      writeJsonAtomic(SETTINGS_FILE, s);
    } catch (e) {
      log.warn("config/model-settings", "writeFileSync failed", e);
    }
  };
  {
    const s = loadSettings();
    if (VALID_MODELS.has(s.masterModel)) settings.set("PAI_MASTER_MODEL", s.masterModel);
    if (VALID_MODELS.has(s.builderModel)) settings.set("PAI_AGENT_MODEL", s.builderModel);
  }
  const chatModel = () => {
    const { provider, model } = choiceFor("chat");
    return model || usualModel(provider);
  };
  // `answers`: what really answers in the chat, also when another provider does (llm/models.ts).
  const handleGetModels = () => ({
    ok: true,
    answers: chatModel(),
    master: settings.str("PAI_MASTER_MODEL"),
    builder: settings.str("PAI_AGENT_MODEL"),
  });
  const handleSetModels = (body: { master?: unknown; builder?: unknown }) => {
    const master = String(body.master || "").toLowerCase();
    const builder = String(body.builder || "").toLowerCase();
    // A name set in the environment that is not one of the three stays as it is when the other one is changed.
    const stays = (name: string, setting: "PAI_MASTER_MODEL" | "PAI_AGENT_MODEL") => name === settings.str(setting).toLowerCase();
    if (
      !(VALID_MODELS.has(master) || stays(master, "PAI_MASTER_MODEL")) ||
      !(VALID_MODELS.has(builder) || stays(builder, "PAI_AGENT_MODEL"))
    )
      return { ok: false, error: tx("err.model.invalid") };
    const s = loadSettings();
    if (VALID_MODELS.has(master)) {
      s.masterModel = master;
      settings.set("PAI_MASTER_MODEL", master);
    }
    if (VALID_MODELS.has(builder)) {
      s.builderModel = builder;
      settings.set("PAI_AGENT_MODEL", builder);
    }
    saveSettings(s);
    logActivity("settings", `Model: master=${master}, builder=${builder}`);
    return { ok: true, master, builder };
  };
  return { handleGetModels, handleSetModels };
};
