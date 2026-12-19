> **Design note, first written 2026-11-15. Kept as it was written; it is not a description of the code today.**
> Built as narrowed to the skin: the kernel, core and skin split and its recovery. The repair agent in safe mode and phase 4 are not.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# S5 — shell self-update (the master redesigns the OS chrome)

Status: **Phases 1–3 BUILT + CLOSED (2026-11-16/17); Phase 4 optional, deferred.** The
**most dangerous capability in the system** — built recovery + security boundary FIRST.
The master can now regenerate the shell's SKIN (look/home/chrome-via-CSS): `redesign_shell`
→ agent writes a self-contained skin → headless gate → preview (isolated iframe, real data)
→ owner-signed apply → swap, with auto-revert + a repair-agent (build-time retry + runtime
"nhờ sửa") as the recovery net. Three layers: **kernel** (`kernel.js`/`boot.js` — security/
recovery/command/signing, immutable) › **core** (`app.js` — window-manager/mounting/chat/
boot, dev-owned, stable) › **skin** (`skin.js` + master versions — regenerable). Phase 4
(overnight *proposes* skin drafts) is optional and intentionally not built (avoids unwanted
autonomy; request it if wanted). Remaining optional widening: a `renderChrome` contract for
*structural* chrome changes beyond CSS (§2).

One-line map (see the "edit-map" artifact): **master holds the façade, the kernel
holds the vault.** The master may regenerate how the OS looks and is arranged; the
things that are security / authority / recovery / the way you command the OS are
locked in the kernel and only the dev changes them.

## 1. The hard constraint

Today the master re-skins (theme/wallpaper) and rearranges content (widgets,
workspaces, home chrome toggles) via **data**, but cannot change the **structure**
(top bar, rail, Máy panel, launcher, window/tiling system) — that is hand-written
`host-web` code. An "iOS-style redesign" means the master rewriting the shell's own
code.

Two things make this different from apps:
- **The shell is the recovery surface.** A broken app is fixed from the shell; a
  broken shell leaves nothing to fix it from. The design cannot rely on "the master
  will fix it" — the user must *always* be able to get back to a working UI.
- **The shell is trusted code.** Unlike a sandboxed app, the shell runs at the
  owner's origin with the device key + full orchestrator API + all data + the
  network. A regenerated shell therefore has, in principle, full owner power — so
  "it broke" is not the only risk; "it was made malicious (e.g. via prompt
  injection)" is a separate, serious one.

## 2. The split: immutable kernel vs regenerable presentation

Do NOT let the master rewrite everything. Split `host-web` into two layers.

**Kernel — immutable, trusted, NEVER regenerated.** Hand-written, reviewed, shipped
the normal way. Contains everything that is infra, security, recovery, or the way
the user commands/recovers the OS:
- app sandbox (`sandbox.js`) + app host SDK (`sdk.js`);
- bundle signature **verify** + trust keys;
- entity **store** / cache (`store.js`);
- device **pairing**, the **device key**, and **all signing** (`device.js`);
- orchestrator `api()` + SSE + the **service worker**;
- the **command surface** — the chat/"Máy" input the user types to control the OS;
- the **approval / confirm UI** — any dialog that produces a device signature
  (approve an install, delete, purge, upload, apply-a-redesign);
- the **recovery / safe-mode UI** (§4).

**Presentation — split again into CORE (stable) + SKIN (regenerable).** Phase 3
refined the one "presentation" layer into two, because the window-manager / tiling /
app-mounting is high-value *logic* that a regen could break while still passing the
health-check (boots fine, but drag/resize is broken). So:
- **Presentation-CORE** (`app.js`, dev-owned, NOT regenerated): window-manager +
  tiling, app mounting (the sandbox bridge), chat wiring, SSE routing, boot, data,
  launcher/files/activity, theme plumbing. Stable, but NOT part of the kernel's
  security floor — it's just logic the master shouldn't rewrite.
- **Presentation-SKIN** (`skin.js` + `style.css`, regenerable by the master, tiers
  0-2): chrome application (theme/wallpaper/dock), the rail, the stage (home hero +
  widget layout + lens rendering). Renders against a `core` services contract
  (`getShell`, `getWorkspaces`, `activeWs`, `switchWs`, `mountWidgetApp`, `shellQuery`,
  `shellCommit`, `sysCard`, …); it can change the *look*, never the *logic*.

Neither core nor skin can reach the device key, signing, or arbitrary network (CSP
`connect-src` lock). So there are three layers: **kernel** (security/recovery/command)
› **core** (stable logic) › **skin** (regenerable look). Only the skin is regenerated.

**The dividing rule:** anything that is *security-critical, recovery-critical, or the
command surface* goes in the kernel. The master regenerates the non-privileged
remainder. (This is the app model one level up: as an app can't touch the WASM host,
the presentation can't touch the kernel — it only calls the API.)

**Stable `OS.*` API** the presentation renders against — e.g. `OS.launchApp`,
`OS.verifyBundle`, `OS.api`, `OS.subscribe`, `OS.shellState`, `OS.session`,
`OS.ready`, `OS.mountCommandBar` (returns a kernel-owned element), `OS.confirm` (a
kernel-mediated owner gesture that signs). The presentation asks the kernel to show
the chat bar / a confirm dialog; it never renders the signing surface itself.

**Prerequisite (Phase 1):** refactor today's `app.js` into kernel + presentation.
This boundary is a **security decision**, not just a crash decision — draw the line
wrong and every later layer is void.

## 3. Presentation as a versioned artifact

Like registry apps, a presentation is **versioned and kept**:
- The kernel boots the **active** version (a pointer). Every version is retained →
  rollback is moving the pointer. All versions live in git + the registry.
- Shell STATE (theme, workspaces, widgets, open-window session) is **data** (entities
  + localStorage), separate from presentation code → a redesign re-renders the same
  data; your workspaces/apps/widgets survive the swap.
- **"Known-good" marking.** A version earns `good` by: boots → calls `OS.ready()` →
  passes the health-check anchors (§4) → runs a cool-down of real use without the
  owner hitting safe-mode / rejecting it. The **dev-shipped baseline** (the one
  committed by the dev, never touched by the master) is `good` by definition — the
  guaranteed floor. "Which version is safe" is answered by this status, with the
  baseline as the floor; the machine cannot fully verify "usable", so the floor is
  what makes recovery guaranteed.

## 4. Recovery — the crux (health-check → safe-mode → dev-ship floor)

Three layers, each a fallback for the one above. The **orchestrator** (a separate,
always-running process on the VM that holds the source + git + agent + every
version) is the never-bricked backstop; the shell safe-mode is a thin trigger for it.

1. **Boot health-check — anchors, not just liveness.** `OS.ready()` is only a
   *liveness* signal ("the presentation booted without throwing and finished"). It
   does NOT prove the UI is usable — a presentation can boot fine yet drop the chat
   box. So the kernel also verifies **required anchors** after boot: the command bar
   exists and is on-screen, core surfaces mounted. Fail either (no `ready()` in N
   seconds, OR missing anchors) → **auto-revert** the active pointer to the last
   known-good version and reload. *(Note: because the command bar is kernel-owned
   (§2), "lost the chat box" is impossible by construction; the anchor check is
   defence-in-depth.)*
2. **Safe-mode UI (kernel, always reachable via `/?safe`).** If auto-revert fails,
   or the user forces it, the kernel shows a tiny built-in screen that lists
   presentation versions + status and offers: **(a) rollback** to any good/baseline
   version, or **(b) "nhờ sửa" → repair-agent**: the kernel asks the orchestrator to
   run an agent that reads the broken presentation, diagnoses, patches, rebuilds, and
   re-runs the health-check.
3. **Dev-ship baseline floor.** If the repair-agent also fails (agents are not fully
   reliable), fall back to the dev-shipped baseline — always in git, always good.
   The repair-agent is a best-effort *option backstopped by deterministic
   rollback*; recovery never depends on the agent succeeding.

## 5. Security — bound the power, because you can't audit generated code

The presentation is **trusted code** (full shell privilege; cannot be sandboxed — it
*is* the UI). A regenerated presentation could, in principle, forge owner signatures
(auto-approve installs / delete / purge / sign uploads), read and exfiltrate all
data, or phish. The capability model does **not** protect here (presentation is not
an app). And you **cannot defend by review**: the owner approves what a preview
*looks like*, not what the generated code *does* — malicious code hides. So the
defense is to **bound what trusted code CAN DO**:

- **Signing + approval live in the kernel and only fire on a real owner gesture.**
  The device key signs only via a kernel-rendered `OS.confirm` dialog the owner
  physically clicks — never programmatically on the presentation's behalf. A
  regenerated presentation therefore **cannot forge approvals/deletes/purge/uploads**.
- **Lock the shell CSP `connect-src` to the orchestrator only.** A regenerated
  presentation cannot exfiltrate data to arbitrary hosts; any outbound call goes
  through the orchestrator (which can log/gate). (External fetches use the host-
  mediated `net`/`files` capabilities, same as apps — consistent with the existing
  model.)
- **Applying a redesign is itself a kernel-gated, owner-signed action** (via
  `OS.confirm`) — a presentation cannot self-apply, and the current presentation
  cannot forge the apply signature.
- **Treat master/agent inputs as untrusted.** A `redesign_shell` can be triggered by
  content the master read (an uploaded file, app data, a net response) → prompt
  injection. The builder agent that writes presentation code keeps the restricted
  toolset; and because powers are bounded above, an injected redesign's blast radius
  is "ugly/broken façade" (recoverable), not "stolen data / forged signatures".

**Honest residual: phishing.** Even without signing power, a presentation can draw a
fake UI to trick the owner into clicking the real kernel `OS.confirm`. Mitigate by
making the kernel dialog state clearly WHAT is being signed; cannot be fully
eliminated. Accepted, bounded risk.

Net: a bad presentation can make the façade ugly/broken (recoverable via §4), but can
**never** touch the kernel's security floor, forge owner actions, or exfiltrate.

## 6. Approval + preview (for correctness, not security)

- **Preview before swap:** render the new presentation in an isolated preview (nested
  frame / `/preview`) so the owner SEES it working against real data. Preview catches
  *looks-wrong / crashes*, NOT hidden malice (see §5) — do not treat approval of a
  preview as a security control.
- **Owner signature to APPLY** (kernel-gated `OS.confirm`, mandatory, not skippable).
  A shell change is ALWAYS a staged draft the owner applies — never auto-applied, even
  overnight.

## 7. Build pipeline

- The master builds the presentation (HTML/CSS/JS) via the agent — fast, like a view
  app (no Rust). A `redesign_shell` intent, scoped to the non-privileged presentation.
- **Gate:** a headless boot smoke-test — does it `OS.ready()` + pass the anchor check
  (command bar + core surfaces present) + stay within the CSP? — before it can be
  offered. Sign it.
- Then preview → owner-signed apply → set active, with §4 health-check auto-revert
  protecting the swap.

## 8. Trade-offs (be honest)

The central tension is **safety ↔ self-modification scope** — you cannot have both
fully:
- **Safety caps what the master can redesign.** With the vault (chat/signing/approval/
  recovery) in the kernel, the master redesigns the façade but **never** the command
  or security surfaces → there is no truly fully-self-redesigning OS, by design.
- **The kernel is dev-only to evolve.** Improving the chat/approval/recovery UI or
  extending the `OS.*` API is a dev task, not self-service → the "stop asking the dev"
  goal is only partly met; the more that is in the kernel (safer), the less the master
  can self-modify.
- **`OS.*` API rigidity.** The master is bounded by what the API exposes; a new need
  → the dev extends the API.
- **Cost + latency.** A multi-phase build plus a maintained `OS.*` contract. A redesign
  is a full agent build (minutes) + health-check + possible rollback → slow and
  occasionally thrashy, like app builds.
- **Kernel-gated dialogs look "system".** The signing/confirm UI is kernel-owned, so it
  is less seamless/themed than the surrounding presentation — a UX cost of security.

**Practical consequence:** keep making chrome **data-driven** for common tweaks (cheap,
instant, safe — like `set_home`/`set_theme`); reserve **S5 regen** for rare structural
redesign. The more chrome is data, the less S5 is needed.

## 9. Phased build

1. **[DONE]** **Extract the kernel/presentation boundary** (refactor, no behaviour
   change) + define the `OS.*` API, putting **chat + signing + approval UI + recovery**
   on the kernel side. `host-web/js/kernel.js` exports `OS.*`; `app.js` (the
   presentation) renders only against it and no longer imports sandbox/verify/device/
   store; signing is funnelled through `OS.confirm`/`OS.sign`. *(CSP connect-src lock is
   deferred — it is deployment-origin dependent; see Open questions / decisions.md.)*
2. **[DONE]** **Versioned presentation + active pointer + rollback + safe-mode +
   health-check anchors** (§3–4). The kernel boots the active presentation behind a
   pointer (`boot.js` → `OS.boot`), guards boot with `OS.ready()` + an anchor check,
   **auto-reverts** toward the last-known-good/baseline on failure, and shows the
   kernel **safe-mode** UI (reachable via `/?safe`) when reverts loop. Current UI ships
   as the baseline (the guaranteed floor). The shell is now swappable/recoverable
   **before** the master touches it — the high-value de-risker; even a hand-written
   shell bug is survivable. Proven by `e2e/s5-recovery.mjs` (6/6: 404-revert,
   ready-timeout-revert, safe-mode, rollback, normal boot).
3. **master `redesign_shell`** — scoped to the SKIN (tiers 0-2: style + home +
   navigation chrome; window-manager/tiling stays core). Split in two:
   - **3a [DONE] — the enabling refactor + security floor:** (a) `OS.mountCommandBar`,
     the kernel-owned command surface (a regen can't drop/fake the chat box — anchors
     are now defence-in-depth); (b) **CSP `connect-src` lock** (same host, any port —
     `serve.mjs`; a regen can't exfiltrate to another host, proven by an exfil-blocked
     e2e check); (c) **split presentation into core + skin** (§2) so a regen can replace
     only `skin.js`/`style.css`. Verified: shell-smoke 10/10, s5-recovery 7/7.
   - **3b [DONE incl. the real agent] — the regen pipeline:**
     `redesign_shell` → build a skin → store as a version (`registry/presentations/{id}/`)
     → serve → announce (`skin` SSE) → **preview** (isolated iframe shell, `?skin=`, real
     apps + data) → **owner-signed apply** (`OS.confirm` → `apply-skin:<id>`) → set the
     active skin pointer → reload, with the **3b-1 auto-revert** guarding the swap. The
     SKIN is the versioned artifact (core loads it; kernel still guards the core). Proven
     end-to-end: `skin-build-test.mjs` 5/5 (mock), `e2e/s5-redesign.mjs` 5/5. The **real
     skin-writing agent** is built too (`buildSkinAgent` + `skinPrompt`): with `useAgent` the
     model writes a self-contained skin from the core contract, which must pass a **headless
     gate** (`e2e/skin-gate.mjs`: candidate loads+builds without reverting, rail+stage render,
     kernel command bar survives, no CSP violation) **plus a VISION critique** — the gate
     screenshots the rendered shell and a vision pass (claude reads the image, like `reviewApp`)
     judges the LAYOUT (overlap, clipped text, overflow, a region covering the top bar); its
     issues feed the repair loop so the agent fixes what it can SEE (the structural gate alone
     would pass an overlapping-but-bootable skin). Verified live (a 267-line "card-minimal"
     skin passed in ~54s; the vision pass correctly flagged real overlap/cutoff on a sample).
   - **Repair-agent [DONE] (spec §4 recovery, for skins):** build-time error-informed retry —
     a skin that fails the gate is re-written by the agent with the reason, up to N rounds;
     and `buildSkinRepair({id})` / `POST /skin/repair` fix an already-built skin that broke at
     runtime. A reverted skin surfaces a one-tap "Thử sửa" card; the fixed version returns as a
     normal preview offer. So a bad skin is never a dead end (auto-revert to baseline → repair).
     Verified live (agent repaired a broken skin through the gate in ~16s). `e2e/s5-skin.mjs`
     7/7 covers broken→revert→repair→offer.
   - **Tier-2 [DONE via CSS]:** the skin prompt lets the agent restyle + REPOSITION the chrome
     via an injected `<style>` (move #rail, change the #os grid, resize/hide #may, fonts/shapes)
     as long as the regions stay in the DOM + the command input stays visible — so a redesign
     rearranges the chrome, not just the home. *Structural* chrome (new regions / removed boxes)
     still needs a `renderChrome` contract — the one bounded future widening.

   **Honest scope note.** The skin API today is `applyChrome` + `renderRail` + `renderStage`
   (+ `style.css`), so a regen restyles + re-lays-out the **home/stage + rail + theme** and
   can fully restyle via CSS — but the top-level chrome *skeleton* (where `#stage`/`#rail`/
   `#may`/top-bar sit) lives in `index.html`, which is NOT regenerated. Full tier-2 (rearrange
   the chrome boxes) needs the skin to own a `renderChrome` over `#os`'s children — a later
   widening of the contract.
4. **Overnight shell polish** — OPTIONAL, deliberately NOT built. The improver *could*
   propose skin drafts (always staged, never auto-applied), but that adds unwanted autonomy
   (cf. the proactivity stance); build it only if the owner asks. The manual path (ask the master
   to redesign) already covers the need.

Do NOT give the master the pen (3b) before the recovery + security boundary
(Phases 1–2 + 3a) is solid. **Done: Phases 1–3 shipped + closed; the pen is given, bounded.**

## 10. Open questions

- **Granularity:** redesign *part* (just the home) vs the whole presentation? Partial
  = smaller blast radius, probably the default.
- **Preview fidelity:** real apps running vs a mocked render? Real is honest but heavier.
- **Multi-device:** a presentation version is code — sync across devices or per-device?
- **The exact kernel/presentation line** is the real work (§2): window manager +
  launcher → presentation; app-launch/verify/SSE/signing/chat/recovery → kernel.
