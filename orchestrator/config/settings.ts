// Every setting the orchestrator reads from the environment that is not a location (those are in paths.ts).
// One table: the variable, its default, and what it does. `docs/configuration.md` is generated from it
// (node tools/config-doc.mjs), and config-settings-test.mjs fails when a module reads PAI_* on its own.
//
// Values are read when ASKED FOR, not when this module loads: the owner changes the models from Settings
// while the orchestrator runs, and tests set a value before a call.

// `zero`: 0 is a real value for this setting (hour 0 is midnight; a count of 0 turns the thing off). For the
// others — time limits, pool sizes — 0 cannot work, so it still means "use the default".
type Setting = { default: string | number; doc: string; fallback?: string; zero?: true };

const MIN = 60 * 1000;

export const SETTINGS: Record<string, Setting> = {
  // ── models ──
  PAI_MASTER_MODEL: { default: "sonnet", doc: "Model that plans each chat turn. Also set from Settings → Models." },
  PAI_AGENT_MODEL: { default: "sonnet", doc: "Model that builds apps, designs, reviews and edits data. Also set from Settings → Models." },
  PAI_AGENT_MODEL_HARD: { default: "opus", doc: "Model a build escalates to after repeated failures." },
  PAI_LIGHT_MODEL: { default: "haiku", doc: "Cheap model for reading uploaded files and distilling memory." },
  PAI_DOCS_MODEL: {
    default: "sonnet",
    doc: "Model that looks up API documentation: before a build that names an outside service, and when an app's network call fails.",
  },
  PAI_API_DOCS: { default: "", doc: "`off` skips looking up an API's documentation before a build that names an outside host." },
  PAI_RESEARCH_MODEL: { default: "sonnet", fallback: "PAI_AGENT_MODEL", doc: "Model for web research (falls back to PAI_AGENT_MODEL)." },
  PAI_RESEARCH_PROVIDER: { default: "", doc: "Force a web-research backend instead of choosing by what is configured." },

  // ── build agent ──
  PAI_VIEW_RUNTIME: {
    default: "js",
    doc: "Language of a new plain view app: `js` or `rust`. Canvas apps (games) are always Rust; widgets follow PAI_WIDGET_RUNTIME.",
  },
  PAI_WIDGET_RUNTIME: {
    default: "js",
    doc: "Language of a new widget: `js` or `rust`.",
  },
  PAI_AGENT_LIVE: { default: "", doc: "`off` disables steering a running build agent." },
  PAI_AGENT_RESUME: { default: "", doc: "`off` disables resuming an agent session for a follow-up change." },
  PAI_AGENT_IDLE_MS: {
    default: 5 * MIN,
    doc: "Kill a build agent that has printed nothing for this long. A design mock is ended by the same silence (its model call prints a line for every chunk it writes), and has no limit on its whole time.",
  },
  PAI_AGENT_HARD_MS: {
    default: 30 * MIN,
    doc: "Longest a single build agent run may take when nobody is watching (a self-repair, a nightly pass). `0`: no limit.",
  },
  PAI_AGENT_HARD_WATCHED_MS: {
    default: 0,
    doc: "The same limit for a build the owner asked for and can stop. `0` (the default): no limit; silence (`PAI_AGENT_IDLE_MS`) and the owner end it.",
  },
  PAI_AGENT_ECHO_MS: { default: 1 * MIN, doc: "How long to wait for a live agent to acknowledge an amendment." },
  PAI_AGENT_RESUME_MS: { default: 45 * MIN, doc: "How old an agent session may be and still be resumed." },
  PAI_BUILD_SLOTS: { default: 3, doc: "Builds that may compile at the same time." },
  PAI_POLISH_ROUNDS: { default: "", doc: "The number of screenshot-and-critique rounds a new canvas app gets (unset: 2)." },
  PAI_REVIEW_FIX_ROUNDS: {
    default: 1,
    doc: "Repair rounds after an install when a check finds the app broken (trial run, data probe, its flows). 0 = none, and no design review of a new app's preview either.",
    zero: true,
  },
  PAI_HEAL_PER_DAY: {
    default: 4,
    doc: "Repairs the OS starts by itself for ONE app in a day, whatever errors it reports (each is a paid build). 0 = never repair by itself.",
    zero: true,
  },
  PAI_DIFF_SCOPE: { default: "", doc: "`off` disables the check that a modify stays within what was asked." },
  PAI_GRAPHICS_CHECK_GPU: {
    default: "",
    doc: "`off` makes the build's run of a graphics app draw in software even when the machine has a graphics card.",
  },
  PAI_NOOP_GUARD: { default: "", doc: "`off` disables rejecting a modify that changed nothing." },

  // ── services ──
  PAI_NO_SERVICES: { default: "", doc: "`1` skips starting the container services at boot." },
  PAI_NO_JOBS: {
    default: "",
    doc: "`1` starts no background job at all: no backup, nightly pass, distillation, scheduled app run, recurring task or held notification. For a second instance on a COPY of the data (`tools/staging.mjs`), which would otherwise do all of those a second time.",
  },
  PAI_FIRST_LANG: {
    default: "",
    doc: "The language a FRESH install starts in, as a language code (e.g. `en`); empty = the built-in default. Test boxes and throwaway orchestrators set `en`. Ignored once the OS has a language.",
  },
  PAI_STARTER_APPS: {
    default: "",
    doc: "`off`: a FRESH install does not get the apps that come with the code (`starter-apps/`). Test boxes and throwaway orchestrators set it. Ignored once the OS has been started.",
  },
  PAI_SVC_NETWORK: { default: "pai-internal", doc: "Container network the services join." },
  PAI_SVC_BUILD_MS: { default: 600000, doc: "Longest a service image build may take." },
  PAI_SVC_ROUNDS: { default: 3, doc: "Build-and-verify rounds for a service." },

  // ── limits ──
  PAI_ENTITY_MAX: { default: 65536, doc: "Largest entity, in bytes of JSON." },
  PAI_RESEARCH_DAILY: { default: 50, doc: "Web lookups per day. 0 = off.", zero: true },
  PAI_PUSH_PER_HOUR: { default: 6, doc: "Push notifications per source per hour." },
  PAI_PUSH_PER_DAY: { default: 24, doc: "Push notifications per source per day. 0 = none.", zero: true },
  PAI_TASK_RUN_USD: {
    default: 0.05,
    doc: "What one run of a recurring task is assumed to cost, for the estimate shown on its approval card.",
  },
  PAI_SCHED_CONCURRENT: { default: 2, doc: "Scheduled app runs at the same time." },
  PAI_SCHED_TIMEOUT_MS: {
    default: 0,
    doc: "Longest a scheduled app run may take (unset: 30 s, or 3 min for an app that calls a model or a connector).",
  },
  PAI_FILE_EDIT_MS: { default: 180000, doc: "Longest an AI file edit may take." },
  PAI_FILE_PROCESS_MS: { default: 180000, doc: "Longest a generated file-processing script may run." },
  PAI_EXPORT_MS: { default: 60000, doc: "Longest a PDF export render may take." },

  // ── pictures ──
  PAI_IMAGE_MODEL: { default: "gemini-nano-banana-3", doc: "Image model the picture maker asks (docs/graphics.md)." },
  PAI_OPENAI_IMAGE_MODEL: {
    default: "gpt-image-2.5-flare",
    doc: "OpenAI image model asked when the owner chose OpenAI for pictures and no model of their own.",
  },

  // ── dictation ──
  PAI_SPEECH_MODEL: { default: "whisper-large-v3-turbo", doc: "Speech model dictation asks at Groq (integrations/speech.ts)." },

  // ── browser ──
  PAI_BROWSER_PATH: {
    default: "",
    doc: "The Chromium-based browser the built-in browser window runs (docs/browser.md). Unset: the first of Brave, Chrome and Chromium found on this machine.",
  },
  PAI_BROWSER_IDLE_MS: { default: 10 * MIN, doc: "The built-in browser closes this long after its last window closed." },
  PAI_AGENT_BROWSER_LOCAL: {
    default: "",
    doc: "`1` lets the assistant's browser open addresses on this machine and private networks, which it refuses otherwise (docs/browser.md). For tests that serve their pages on 127.0.0.1 only.",
  },

  // ── schedule ──
  PAI_NIGHTLY_HOUR: { default: 3, doc: "Local hour of the nightly improvement pass. 0 = midnight.", zero: true },
  PAI_NIGHTLY_MAX: { default: 2, doc: "Apps the nightly pass may improve. 0 = none.", zero: true },
  PAI_DISTILL_HOUR: { default: 4, doc: "Local hour of the nightly memory distillation. 0 = midnight.", zero: true },

  // ── access ──
  PAI_AUTH: {
    default: "",
    doc: "`off` lets every request in without a session. For tests and throwaway instances only; never with real data.",
  },
  PAI_ALLOWED_ORIGINS: {
    default: "",
    doc: "Comma-separated origins of the shell that may call the API from a browser, e.g. `https://my-machine.example.ts.net:8787`. Not needed when the shell is opened on localhost or by IP address.",
  },

  // ── logging ──
  PAI_LOG_LEVEL: { default: "info", doc: "`debug`, `info`, `warn` or `error`: log lines below this level are dropped." },
  PAI_LOG_FORMAT: { default: "", doc: "`json` writes one JSON object per log line instead of `[tag] message`." },

  // ── other ──
  PAI_PUSH_CONTACT: { default: "mailto:owner@pai-os.invalid", doc: "Contact address sent to push services (VAPID subject)." },
  PAI_FORCE_R2: { default: "", doc: "Any value: refuse the local-folder fallback and require cloud storage credentials." },
  PAI_BLOB_DIR: { default: "", doc: "Folder for uploaded files when no cloud storage is configured (unset: `blobs` in the key folder)." },
  PAI_NET_MOCK: { default: "", doc: "Any value: answer apps' network calls from a built-in fake (tests)." },
};

const known = (name: string): Setting => {
  const s = SETTINGS[name];
  if (!s) throw new Error(`config/settings: ${name} is not listed in SETTINGS`);
  return s;
};

/** The variable exactly as set (undefined when unset). For switches compared against a word. */
const raw = (name: string): string | undefined => {
  known(name);
  return process.env[name];
};

/** A text setting: its value, else its fallback setting's value, else its default. */
const str = (name: string): string => {
  const s = known(name);
  return process.env[name] || (s.fallback ? process.env[s.fallback] : "") || String(s.default);
};

/**
 * A numeric setting. Unset, empty or unparsable means the default. An explicit 0 is honoured where 0 is a real
 * value (`zero` in the table) — PAI_NIGHTLY_HOUR=0 used to become 3 (AUDIT.md B30) — and means the default elsewhere.
 */
const num = (name: string): number => {
  const s = known(name);
  const text = (process.env[name] ?? "").trim();
  const n = text === "" ? NaN : Number(text);
  if (!Number.isFinite(n) || n < 0) return Number(s.default);
  return n === 0 && !s.zero ? Number(s.default) : n;
};

/** Change a setting for the running process (the model switch in Settings). */
const set = (name: string, value: string): void => {
  known(name);
  process.env[name] = value;
};

export const settings = { raw, str, num, set };
