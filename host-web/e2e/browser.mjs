// One way to start the headless browser for every gate the OS runs (skin gate, widget fit, flow run,
// screenshots, explore). A gate that cannot start a browser fails the build it guards, so this must work
// on a desktop with Google Chrome AND in an image that only ships Chromium, with no setup:
//   PAI_CHROME_PATH (explicit) → Google Chrome (playwright's "chrome" channel) → a Chromium on the usual paths.
import { chromium } from "playwright";
import { existsSync } from "node:fs";

// A gate reaches the servers it starts itself (the web server, a throwaway orchestrator) as "localhost". The
// OS that runs the gate may listen elsewhere (HOST=<an address>: a staging instance, a tailnet address), and
// a child process inherits that variable: the gate's own server then listened on that address, its page asked
// localhost, nothing loaded, and the app under check was failed for it ("did not start"; every graphics build
// of a staging instance, 2026-12-24). So the servers of a gate listen on loopback, whatever the OS was told:
// every gate imports this module before it starts one.
const told = process.env.HOST || "";
delete process.env.HOST;

/**
 * Where a check of an INSTALLED app opens the shell. The shell looks for its orchestrator on the host it was opened
 * at, port 8790. With the orchestrator on another loopback address (HOST=127.0.0.2: tools/staging.mjs), a page opened
 * at "localhost" asked the OS that runs there, the owner's own, which refused it: no check of a build in staging
 * reached the staging instance. `SHELL_ENV` is what its web server is started with, to listen there.
 */
export const SHELL_HOST = /^127(\.\d{1,3}){3}$/.test(told) ? told : "localhost";
export const SHELL_ENV = SHELL_HOST === "localhost" ? {} : { HOST: SHELL_HOST };

const USUAL = [
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

/**
 * @param {Object} [opts] extra playwright launch options
 * @returns {Promise<import("playwright").Browser>}
 * @throws when no browser can be started (the message names what was tried)
 */
// A probe started by the orchestrator gets PAI_PROBE_TOKEN: its pages are not a paired device, so without it
// their calls to the orchestrator (an app's network or AI request during a probe) would be refused. Only
// requests to the orchestrator get the header — never the pages an app loads from elsewhere.
// The orchestrator is where the shell looks for it: the page's host, port 8790 (js/kernel.js), and a probe's
// page is always served from this machine. So the header goes to a LOOPBACK host on that port and nowhere else.
// (It used to go to ANY host on port 8790: an image an unapproved preview asked for, at
// https://<anyone>:8790/, received a session that never expires.) A test that runs its own orchestrator
// elsewhere says so with PAI_PROBE_ORCH_PORT.
const ORCH_RE = new RegExp(
  `^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]|${SHELL_HOST.replaceAll(".", "\\.")}):${Number(process.env.PAI_PROBE_ORCH_PORT) || 8790}/`,
);

/**
 * The headers a probe's request must go out with: the probe token is added for the orchestrator only.
 * A script that answers or forwards requests itself (`route.fetch()`) passes its headers through this;
 * one that merely lets a request pass must use `route.fallback()`, not `route.continue()` — `continue`
 * skips the handler below and the request leaves without the token.
 * @param {string} url
 * @param {Record<string,string>} headers
 * @returns {Record<string,string>}
 */
export const probeHeaders = (url, headers) => {
  const token = process.env.PAI_PROBE_TOKEN;
  return token && ORCH_RE.test(url) ? { ...headers, authorization: `Bearer ${token}` } : headers;
};

const withProbeToken = (browser) => {
  if (!process.env.PAI_PROBE_TOKEN) return browser;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const ctx = await newContext(...a);
    await ctx.route(ORCH_RE, (route) => route.continue({ headers: probeHeaders(route.request().url(), route.request().headers()) }));
    return ctx;
  };
  return browser;
};

export const launchBrowser = async (opts = {}) => withProbeToken(await launch(opts));

const launch = async (opts = {}) => {
  const base = { headless: true, ...opts };
  const explicit = process.env.PAI_CHROME_PATH;
  if (explicit) return chromium.launch({ ...base, executablePath: explicit });
  try {
    return await chromium.launch({ ...base, channel: "chrome" });
  } catch (first) {
    for (const p of USUAL) {
      if (!existsSync(p)) continue;
      try {
        return await chromium.launch({ ...base, executablePath: p });
      } catch {
        /* try the next one */
      }
    }
    throw new Error(
      `no browser to run the check: Google Chrome not found and none of ${USUAL.slice(0, 4).join(", ")} started (set PAI_CHROME_PATH). ${String(first.message || first).split("\n")[0]}`,
    );
  }
};
