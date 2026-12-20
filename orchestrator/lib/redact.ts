// Take known secret values out of text before a model reads it.
//
// A service holds its secrets in its environment, and the last lines of its log are shown to the master so
// that it can say why the service fails. A service that prints a secret (a debug line, an error that echoes
// a request) would put the value in front of the model. The orchestrator knows the values it handed that
// service, so it removes them, by exact match. A secret the service transformed (encoded, split, hashed) is
// not caught: this narrows the hole, it does not close it (docs/security-claims.md section 8).

/** Values shorter than this are not searched for: a two-letter "secret" would blank ordinary words. */
const MIN = 6;

/**
 * @param text what a model is about to be shown
 * @param secrets name → value, as read from the vault
 */
export const redactSecrets = (text: string, secrets: Record<string, unknown>): string => {
  let out = String(text || "");
  // Longest first, so a secret that contains another is removed whole.
  const known = Object.entries(secrets || {})
    .map(([name, v]) => [name, typeof v === "string" ? v : ""] as const)
    .filter(([, v]) => v.length >= MIN)
    .sort((a, b) => b[1].length - a[1].length);
  for (const [name, value] of known) out = out.split(value).join(`[secret ${name} removed]`);
  return out;
};
