// URLs that come from an app or from a model are data, not instructions. Before the shell puts one into `src`
// or `href` — where the browser acts on it with the OWNER's cookies and session — it passes through here.
// (AUDIT.md S9, S10: an app could make the shell request orchestrator endpoints through an image URL, and a
// research "source link" could carry a javascript: URL.)

const orchOrigin = () => {
  try {
    return new URL(localStorage.getItem("orchUrl") || `${location.protocol}//${location.hostname}:8790`).origin;
  } catch {
    return "";
  }
};

/**
 * A link the owner may click: absolute http or https only.
 * @param {unknown} url
 * @returns {string|null} the URL, or null when it must not become a link
 */
export const safeLink = (url) => {
  if (typeof url !== "string") return null;
  let u;
  try {
    u = new URL(url.trim());
  } catch {
    return null; // relative, or not a URL
  }
  return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
};

/**
 * The outside image hosts an app was approved for, from its manifest: the same rule the app's own frame is
 * built with (sandbox.js `frameDoc`). `any` is the owner-approved `images = "any"`.
 * @param {{capabilities?: {net?: {hosts?: string[], images?: string}}}|null|undefined} manifest
 * @returns {{hosts: string[], any: boolean}}
 */
export const imageGrantOf = (manifest) => {
  const net = manifest?.capabilities?.net;
  const hosts = (Array.isArray(net?.hosts) ? net.hosts : [])
    .map((h) => String(h).trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
  return { hosts, any: net?.images === "any" };
};

/**
 * An image or media address supplied by an app, before the SHELL loads it. Allowed: inline image data, a blob
 * the page made, the orchestrator's media routes that carry their own signed token, and an https address on a
 * host the app was approved for (`grant`, from imageGrantOf).
 *
 * Any other orchestrator address is refused: the browser would attach the owner's session to it. Any other
 * outside address is refused too: until 2026-12-18 every http(s) address was loaded, so an app with NO network
 * permission could send what it holds to any server, as the query of a card's image (AUDIT.md S28). The app's
 * own frame never could: its content policy names the approved hosts. The shell page's policy cannot, it
 * serves every app at once, so the check is here.
 * @param {unknown} url
 * @param {{hosts: string[], any: boolean}|null} [grant] what the app may load from outside; none by default
 * @param {string} [orchestrator] the orchestrator's origin (for tests)
 * @returns {string|null}
 */
export const safeMediaSrc = (url, grant = null, orchestrator = orchOrigin()) => {
  if (typeof url !== "string") return null;
  const s = url.trim();
  if (/^data:(image|video|audio)\/[a-z0-9.+-]+[;,]/i.test(s)) return s;
  if (s.startsWith("blob:")) return s;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null; // relative URLs would resolve against the shell itself
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.origin === orchestrator)
    return /^\/app-media\/[^/]+\/.+/.test(u.pathname) ||
      /^\/bucket\/[^/]+\/[^/]+\/media$/.test(u.pathname) ||
      /^\/app-picture\/[^/]+\/[^/]+\.png$/.test(u.pathname)
      ? u.href
      : null;
  if (u.protocol !== "https:" || !grant) return null;
  const host = u.hostname.toLowerCase();
  return grant.any || grant.hosts.some((h) => host === h || host.endsWith("." + h)) ? u.href : null;
};
