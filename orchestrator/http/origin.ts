// Which web pages may talk to the orchestrator (AUDIT.md S2). The API used to answer every origin, so any page
// the owner happened to open could call it from their browser. Two checks, both on headers a page cannot forge:
//
//   Origin — sent by a browser on cross-origin requests and on every POST. It must be the shell: a loopback
//            page, a page on the same IP address the request was sent to, or an origin listed in
//            PAI_ALLOWED_ORIGINS. A request with NO Origin header is not a cross-site browser request (curl, a
//            script, a same-origin GET) and passes this check.
//   Host   — a page on evil.example that resolves to this machine ("DNS rebinding") is same-origin to itself
//            and sends no Origin on a GET; but its Host header still says evil.example. So a Host that is a
//            NAME must be loopback or the host of a listed origin; an IP address cannot be rebound.
import { isIP } from "node:net";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const hostnameOf = (hostHeader: string): string => {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.replace(/:\d+$/, "");
};
const isIpLiteral = (name: string): boolean => isIP(name.replace(/^\[|\]$/g, "")) !== 0;

export const parseAllowed = (setting: string | undefined): string[] =>
  String(setting || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, "").toLowerCase())
    .filter(Boolean);

/** May a page from `origin` call an orchestrator that was addressed as `host`? `origin` undefined = no header. */
export const originAllowed = (origin: string | undefined, host: string | undefined, allowed: string[]): boolean => {
  if (origin === undefined) return true;
  const o = origin.trim().toLowerCase();
  if (allowed.includes(o)) return true;
  let name: string;
  try {
    name = new URL(o).hostname;
  } catch {
    return false;
  } // "null" (a sandboxed frame), garbage
  if (LOOPBACK.has(name) || LOOPBACK.has(`[${name}]`)) return true;
  return isIpLiteral(name) && host !== undefined && hostnameOf(host).replace(/^\[|\]$/g, "") === name.replace(/^\[|\]$/g, "");
};

/** Was the request sent to a name this orchestrator answers to? */
export const hostAllowed = (host: string | undefined, allowed: string[]): boolean => {
  if (!host) return true; // HTTP/1.0 client without a Host header: not a browser
  const name = hostnameOf(host);
  if (LOOPBACK.has(name) || isIpLiteral(name)) return true;
  return allowed.some((o) => {
    try {
      return new URL(o).hostname === name;
    } catch {
      return false;
    }
  });
};

/**
 * Was this request made by a page the orchestrator ITSELF served? The only such pages are a service's own,
 * proxied under /svc/<id>/ (the shell is served from another port). They share the API's origin, so the
 * browser sends them the owner's session cookie and no cross-origin rule stands between them and the API: a
 * page of a service the owner approved for one thing could call everything (AUDIT.md S32). Told by what a
 * browser says about the request and a page cannot forge: `Sec-Fetch-Site: same-origin`, or an Origin or a
 * Referer on this very host and port.
 */
export const fromOwnPage = (headers: { host?: string; origin?: string; referer?: string; "sec-fetch-site"?: string }): boolean => {
  if (String(headers["sec-fetch-site"] || "").toLowerCase() === "same-origin") return true;
  const host = String(headers.host || "")
    .trim()
    .toLowerCase();
  if (!host) return false;
  for (const from of [headers.origin, headers.referer]) {
    if (!from) continue;
    try {
      if (new URL(from).host.toLowerCase() === host) return true;
    } catch {
      /* not a URL ("null", garbage): not this host */
    }
  }
  return false;
};
