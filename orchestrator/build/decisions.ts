// Small decisions of the build flow, kept pure so they can be unit-tested: which instruction an
// improve/modify sends to the builder, and whether a build gets the vision review. (This is where real bugs were.)

/** The instruction improve_app/modify sends the builder: the action's explicit text, else the user's
 *  own message, else the GENERIC fallback. Never drops the user's words in favour of generic. */
export const improveAsk = (actionText: unknown, userMessage: unknown, generic: string): string =>
  ((actionText && String(actionText).trim()) || (userMessage && String(userMessage).trim()) || generic) as string;

/** The design review (one round, inside the build, before the owner approves) runs ONLY for a new app built by
 *  a real agent — never for a targeted change (that would chase unrelated nitpicks and risk rewriting an app
 *  the owner likes). */
export const shouldVisionReview = (spec: { isModify?: boolean } | null | undefined, useAgent: unknown): boolean =>
  !!useAgent && !!spec && !spec.isModify;

/**
 * What the run after an install could not check of an app's connectors, one line each for the owner: calls that were
 * not sent, calls that failed beside others that worked, services that could not be used, connectors never called. `verdict` null: the run did not happen,
 * and there is nothing to say.
 */
export const untriedLines = (
  tx: (key: string, vars?: Record<string, unknown>) => string,
  name: string,
  connectors: string[],
  verdict: { connector?: Array<{ connector: string; what: string; outcome: string }> } | null | undefined,
  { failedSaid = false } = {},
): string[] => {
  if (!connectors.length || !verdict) return [];
  const calls = verdict.connector || [];
  const list = (items: string[]) => [...new Set(items)].slice(0, 6).join(", ");
  const unsent = calls.filter((c) => c.outcome === "unsent").map((c) => `${c.connector} (${c.what})`);
  const failed = calls.filter((c) => c.outcome === "failed").map((c) => `${c.connector} (${c.what})`);
  const down = calls.filter((c) => c.outcome === "unavailable" && c.connector).map((c) => c.connector);
  const uncalled = connectors.filter((id) => !calls.some((c) => c.connector === id));
  return [
    ...(unsent.length ? [tx("trial.untested", { name, list: list(unsent) })] : []),
    ...(failed.length && !failedSaid ? [tx("trial.failed", { name, list: list(failed) })] : []),
    ...(down.length ? [tx("trial.unavailable", { name, list: list(down) })] : []),
    ...(uncalled.length ? [tx("trial.uncalled", { name, list: list(uncalled) })] : []),
  ];
};

/**
 * What the owner is told when a repair the OS started by itself did not land. In words: a status code
 * ("no_change") used to be pasted into the sentence. The caller stores it — it is an outcome, not progress.
 * @param r the repair request's result
 * @param statusText the wording of a status code (activity/log.ts)
 */
export const fixOutcomeText = (
  tx: (key: string, vars?: Record<string, unknown>) => string,
  statusText: (status: string) => string,
  name: string,
  r: { status?: string; error?: unknown; reason?: unknown } | null | undefined,
): string => {
  const reason = String((r && r.reason) || "").trim();
  if (r && r.status === "no_change")
    return reason ? tx("fix.noChange.reason", { name, reason: reason.slice(0, 200) }) : tx("fix.noChange", { name });
  const error = String((r && r.error) || "").trim() || statusText(String((r && r.status) || "failed"));
  return tx("fix.failed", { name, error: error.slice(0, 140) });
};
