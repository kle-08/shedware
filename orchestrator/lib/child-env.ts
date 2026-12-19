// The environment handed to a model child process (claude -p and other agents). An agent can print its
// environment, and what it prints can end up in a prompt, a log or an app — so it gets what it needs to run
// and nothing else (AUDIT.md S16). The orchestrator's own environment may hold keys for other things.
import { homedir } from "node:os";
import { join } from "node:path";

const EXACT = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "TMPDIR",
  "TZ",
  // reaching the model through a proxy or with a private certificate authority
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NODE_OPTIONS",
]);
// LC_*: locale. XDG_*: where tools keep their files. CLAUDE_* / ANTHROPIC_*: the model CLI's own settings and
// sign-in. CARGO_* / RUSTUP_* / NVM_*: the build toolchain the agent runs.
const PREFIXES = ["LC_", "XDG_", "CLAUDE", "ANTHROPIC_", "CARGO_", "RUSTUP_", "NVM_"];
// The orchestrator's own settings travel too (a tool the agent runs reads them), except any that hold a secret.
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;

/** May this variable of the orchestrator's environment be seen by an agent? */
export const agentMaySee = (name: string): boolean =>
  EXACT.has(name) || PREFIXES.some((p) => name.startsWith(p)) || (name.startsWith("PAI_") && !SECRET_NAME.test(name));

/**
 * The environment for an agent child: the allowed part of `base`, cargo's bin folder on PATH, then `extra`
 * (what the caller deliberately gives this child, e.g. the provider key of the agent it is starting).
 */
export const agentEnv = (extra: Record<string, string | undefined> = {}, base: NodeJS.ProcessEnv = process.env): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && agentMaySee(k)) env[k] = v;
  env.PATH = `${join(homedir(), ".cargo", "bin")}:${base.PATH || ""}`;
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  return env;
};
