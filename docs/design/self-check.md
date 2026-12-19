> **Replaced on 2026-12-19 by [`docs/build.md`](../build.md) ("How an app is built"), written from the code.** This page was
> first written 2026-11-18 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# Functional self-check: closing the debug loop

A built app can pass every static gate — it compiles, imports ⊆ declared caps, survives a
100-iter fuzz — and still be **broken for the user**: it fetched data but parsed it wrong, or
(the classic LLM failure) it "fixed" a bug by *deleting the feature* and showing a
"chưa hỗ trợ / cần quyền" message. Compile/import/fuzz can't see any of that. Only **running the
app** can.

Before this, the view/widget/card build path (`buildVerify`) re-prompted the agent **only** on
compile/import/fuzz errors — it never watched the app run. So the agent debugged **blind and
open-loop**: write once, hope. When it got stuck it *degraded* the app round after round (the
weather app went `fetched-but-mis-parsed → blank → "needs network permission" with the net
capability deleted`). We were not rebuilding Claude Code's debugging ability — Claude Code already
debugs (run → observe → fix). We were missing the one thing that makes that loop possible: a way
for it to **run the app and see what it actually did**.

## The loop

For a **modify of an app that already has `net`/`ai`** (steady state — exactly where blind fixes
thrash), after the build passes compile/import/fuzz:

1. **Install a preview** (agent-signed) and **run it headless** (`e2e/shot.mjs`, ephemeral port).
2. **Capture what it actually did** — the net response bodies/status, runtime errors, and the
   **rendered UI text**. (A view app renders inside an opaque-origin iframe the shell can't read,
   so under a probe the iframe posts its `innerText` back — gated by a `capture` flag, zero
   overhead in normal use.)
3. **Judge functionally** (`functionalFailure`): expected net but made **no** call (feature
   deleted) · net call **not 2xx** · a runtime error · an **error-looking** UI string · **blank**.
   The expectation comes from the **previous published caps**, so a build that silently drops net
   is caught as "didn't call net" — not accepted.
4. **Re-prompt with reality** (`functionalFixInstruction`): the agent gets the **real response
   body** and the **real UI text**, plus an explicit rule — *fix the parse; do NOT remove net or
   replace the feature with an excuse message.* Claude Code then debugs from observation.

## The guard (never ship worse)

- If a round **works** for the user → return it, publish normally.
- If rounds run out and it's **still broken** → **do not publish**; **restore the previously
  installed app** (snapshot taken before the first preview, kept outside `host-web/apps` so it
  never leaks into the registry). A stuck repair leaves the device no worse than before and the
  owner is told honestly.

## Boundaries (by design)

- **New net/ai apps and net *re-grants* don't probe.** Net mediation is gated on the
  already-published caps, so a not-yet-granted capability can't succeed in a probe — probing it
  would deadlock. Those go through the normal **owner-approval** path instead. The probe is a
  steady-state quality gate, not an approval bypass.
- **The probe never loosens security.** It installs an *agent-signed* preview, same as the canvas
  feedback loop; a sensitive capability gain still requires the owner's signature.
- Probe-infra failure (headless run errors) never blocks a build — it falls through to "ship the
  compile+fuzz-clean build", same as before.

See `pipeline.mjs` (`buildVerify`, `probeRuntime`, `functionalFailure`, `functionalFixInstruction`,
`snapshotInstall`/`restoreInstall`) and the capture wiring in `host-web/js/{sdk,sandbox,app}.js`.
