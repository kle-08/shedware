// The owner's standing rules for how apps should look and behave ("fewer buttons", "compact layout"…).
// They are ordinary memory notes with topic STYLE_TOPIC — visible and editable in Settings like any other —
// but unlike other notes they are handed VERBATIM to every build agent and designer, on create and on modify.
// Only the owner's explicit word puts a rule here (the master's `remember` with this topic); the nightly
// distiller neither sees nor writes them, so a guessed taste is never applied to every app.

export const STYLE_TOPIC = "app-style";
const MAX_RULES = 30,
  MAX_RULE = 300;

/**
 * @param {Object} entities the entity store
 * @param {Array} grants
 * @returns {string[]} the owner's app-style rules, oldest first
 */
export const ownerStyle = (entities, grants) =>
  (entities.query({ filter: { type: "note", limit: 500 }, grants }).items || [])
    .filter((e) => e.data?.topic === STYLE_TOPIC && typeof e.data.text === "string" && e.data.text.trim())
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))
    .map((e) => e.data.text.trim().slice(0, MAX_RULE))
    .slice(-MAX_RULES);

/**
 * The block appended to a build-agent / designer prompt. "" when there are no rules.
 * @param {string[]} rules
 * @returns {string}
 */
export const styleBlock = (rules) => {
  const list = (Array.isArray(rules) ? rules : []).filter((r) => typeof r === "string" && r.trim());
  if (!list.length) return "";
  return (
    "\n\n" +
    [
      `OWNER'S STANDING PREFERENCES for every app (they said these earlier, about apps in general — in their own words):`,
      ...list.map((r) => `- ${r.trim()}`),
      `Follow them in everything you add or change. The current request wins where it explicitly says otherwise. On a`,
      `modify, do NOT rework untouched parts of the app just to apply them — apply them to what this change touches.`,
    ].join("\n")
  );
};

/** Memory the distiller may see/manage: everything except the owner's app-style rules. */
export const withoutStyle = (facts) => (Array.isArray(facts) ? facts : []).filter((f) => (f?.topic || "") !== STYLE_TOPIC);
/** Distiller ops with any attempt to write an app-style rule dropped. */
export const withoutStyleOps = (ops) => (Array.isArray(ops) ? ops : []).filter((o) => !(o && o.topic === STYLE_TOPIC));
