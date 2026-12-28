// What the trial run of an app learns about its connector calls (host-web/e2e/explore.mjs, build/probes.ts). A
// connector is the owner's own account somewhere, so what comes back from it stays on this machine: the build agent
// is told how a call went and the SHAPE of an answer (field names and kinds), never its text.

/**
 * How one connector call of a trial run went:
 * - read: it only reads, was sent for real, and was answered;
 * - unsent: it is a call the app may make, and it was not sent (it changes something, nothing says it only reads, or
 *   the owner has not approved the app yet);
 * - failed: refused by the OS, or answered with an error; the installed app would fail in the same way;
 * - unavailable: the service could not be reached or signed in to, which says nothing about the app;
 * - none: it asked for something that says nothing either way (the list of a server's tools).
 * `refused`: failed because of the OS's own rules, so it fails every time. `heard`: the app got the service's own
 * words, an answer or an error, and anything it shows from then on may be the owner's data.
 */
export type TrialOutcome = "read" | "unsent" | "failed" | "unavailable" | "none";
export type ConnectorTrial = {
  connector: string;
  what: string;
  outcome: TrialOutcome;
  reason?: string;
  shape?: string;
  refused?: boolean;
  heard?: boolean;
};

/** A name an API gives a field, not a value used as one (an address, an id, a title). */
const isFieldName = (k: string) => /^[A-Za-z_][A-Za-z_-]{0,39}\d{0,2}$/.test(k);

/** JSON inside a text is what most tools answer with. */
const parsed = (s: string): unknown => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : s;
  } catch {
    return s;
  }
};

/** Many keys that all hold the same thing are entries (by person, by day), not fields. */
const looksKeyed = (shapes: string[]): boolean => shapes.length >= 8 && shapes.every((s) => s === shapes[0]);

/**
 * …except that a mail is such a record too: eight texts or more. In a list it can be told: when the next records have
 * the same keys, they are fields. Only of texts (a table of counts by person has recurring keys as well), and not when
 * the keys are written like names ("Ann"). The names of these fields, or [].
 */
const mailFields = (list: unknown[]): string[] => {
  const some = list.slice(0, 20);
  const [first, ...rest] = some as Array<Record<string, unknown>>;
  if (!rest.length || !some.every((x) => x && typeof x === "object" && !Array.isArray(x))) return [];
  const keys = Object.keys(first);
  if (!looksKeyed(keys.map((k) => shapeOf(first[k]))) || typeof first[keys[0]] !== "string") return [];
  return keys.filter((k) => /^[a-z_]/.test(k) && isFieldName(k) && rest.every((x) => Object.hasOwn(x, k))).slice(0, 24);
};

/**
 * The shape of an answer, as the app gets it: `{status: number, body: JSON text of {items: [{title: text}]}}`. No value
 * of it, nor a key that may be one.
 */
export const shapeOf = (value: unknown, depth = 0): string => {
  const v = typeof value === "string" ? parsed(value) : value;
  if (v === null || v === undefined) return "nothing";
  if (typeof value === "string") return typeof v === "string" ? "text" : `JSON text of ${shapeOf(v, depth + 1)}`;
  if (typeof v !== "object") return typeof v;
  if (depth >= 9) return "…";
  if (Array.isArray(v)) {
    if (!v.length) return "[] (empty)";
    const fields = mailFields(v);
    return fields.length ? `[{${fields.map((k) => `${k}: ${shapeOf(v[0][k], depth + 2)}`).join(", ")}}]` : `[${shapeOf(v[0], depth + 1)}]`;
  }
  const keys = Object.keys(v);
  const shapes = keys.map((k) => shapeOf((v as Record<string, unknown>)[k], depth + 1));
  if (looksKeyed(shapes)) return `{<key>: ${shapes[0]}}`;
  const named = keys.filter(isFieldName).slice(0, 24);
  const fields = named.map((k) => `${k}: ${shapes[keys.indexOf(k)]}`);
  if (named.length < keys.length) fields.push("…");
  return `{${fields.join(", ")}}`;
};

/** The first word of a path: what comes after it may be a name the app read just before ("labels/Divorce"). */
export const pathShape = (path: unknown): string => {
  const [first = "", ...rest] = String(path || "")
    .split("?")[0]
    .split("/")
    .filter(Boolean);
  return (/^(?:[a-z][a-z_-]{0,29}|v\d{1,2})$/i.test(first) ? first : "…") + (rest.length ? "/…" : "");
};

/** What a call asks for, in words that hold no value of the owner's. */
export const callName = (op: Record<string, any>): string =>
  op.action === "call"
    ? `tool "${/^[\w.-]{1,80}$/.test(String(op.tool)) ? op.tool : "…"}"`
    : op.action === "list"
      ? "the list of its tools"
      : op.method || op.path
        ? `${/^[A-Za-z]{1,10}$/.test(String(op.method || "GET")) ? String(op.method || "GET").toUpperCase() : "…"} ${pathShape(op.path)}`
        : "a call with no action";
