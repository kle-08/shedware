# host-web

The shell: a PWA in plain JavaScript (ES modules, JSDoc types, no build step). It draws the home screen, the
chat and the app windows, and runs each app in a sandboxed iframe. It holds no secrets and makes no decisions
about permissions: everything an app asks for goes to the orchestrator.

```
node serve.mjs            # http://localhost:8787 (the orchestrator is a separate process, on 8790)
```

`serve.mjs` serves only the shell's own files and sets the page's content-security policy. It is a separate
process from the orchestrator: after a change to `serve.mjs` or `js/frame-boot.js`, restart it (it says so on
the page when it has gone stale).

## Layout

| Path | What |
|---|---|
| `index.html`, `css/` | the page and its seven stylesheets, loaded in cascade order |
| `sw.js` | service worker: shell files network-first, app bundles cache-first. Bump `SHELL_VERSION` when a shell file changes |
| `js/kernel.js`, `js/boot.js` | boot, sign-in, safe mode; loads the presentation and reverts a broken one |
| `js/app.js`, `js/skin.js` | the presentation: its fixed core, and the baseline skin (a skin can be regenerated) |
| `js/sandbox.js`, `js/frame-boot.js`, `js/sdk.js` | the app frame: its document, its bootstrap, and the SDK that hands an app its `pai:os` imports |
| `js/app-host.js` | the host side of an app's requests (network, files, data, AI…), forwarded to the orchestrator |
| `js/renderer.js`, `js/cards.js`, `js/canvas.js` | drawing what an app presents |
| `js/stage.js`, `js/widgets.js`, `js/widget-sizes.mjs` | the home board and its fixed tile sizes |
| `js/chat.js`, `js/settings.js`, `js/launcher.js`, … | the chat panel, Settings and the other panels |
| `js/i18n.js`, `js/lang.js`, `js/region.js` | every string the user reads, the OS language, the owner's region |
| `js/verify.js` | checks an app bundle's signatures before it runs |
| `apps/`, `keys/`, `system/` | written by the orchestrator: installed apps, public keys, signed config. Not in git |

## Tests

```
node e2e/run-all.mjs      # the browser tests that assert (needs Chrome); each starts its own throwaway box
```

`e2e/` also holds tools the build pipeline calls (`shot`, `explore`, `flow-run`, `widget-fit`, `skin-gate`,
`widget-board`). A test box is isolated (`e2e/iso.mjs`), runs in English and installs its own fixture widgets
(`e2e/fixture-widgets.mjs`); it never uses the apps installed on the machine.
