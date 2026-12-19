> **Design note, first written 2026-11-15. Kept as it was written; it is not a description of the code today.**
> Built in part: the nightly scan, run and self-review. The idle trigger, the staged draft and the morning changelog are not.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Overnight improver — proactive background self-improvement

Status: **Phase 1 + Phase 2 built** (2026-11-16). Design converged with the owner (2026-11-15).

- **Phase 1** (improver.mjs): read-only candidate scan (`scanCandidates`), deep fuzz
  with per-version cache (`runFuzzScan`), stale-app detection (`staleApps`), self-review
  (`reviewApp` — screenshot + vision critic), and the conservative `improveText()`.
- **Phase 2** (server.mjs `runNightly`, scheduler job `nightly`): the autonomy loop is
  wired. A nightly pass (default 03:00 local, `PAI_NIGHTLY_HOUR`) scans, improves the
  top `PAI_NIGHTLY_MAX` (default 2) apps through the NORMAL pipeline (fuzz gates — a
  broken build installs nothing), self-reviews each result, logs everything to the
  activity feed, and SUGGESTS (never auto-deletes) stale apps. Trigger it now with
  `POST /improve/run`. No auto-rollback yet: fuzz blocks the dangerous case and the
  vision critic is too noisy to revert on automatically; versions are retained so a
  revert stays possible on demand (a future `revert_app`).

## 1. Why this shape

Two kinds of "proactive" are usually conflated:
- **Surfacing to the user** (reminders, notifications, suggestions) — timing/relevance
  is an unsolved UX problem (cron reminders fire regardless of context → wrong time,
  stale, irrelevant). **We are NOT building this.** If it ever happens it must be
  *pull* (surface a reminder when the user is in a relevant context), not scheduled
  *push*.
- **Invisible background work** — the OS improving itself (build/heal/polish apps +
  UI) while the user isn't looking. No interruption problem. **This is what we build.**

It runs during **low-usage / overnight** windows, on top of the non-blocking
job-system (background jobs, results over SSE) and the registry's per-version
history (every version kept → rollback is free).

## 2. Trigger

A lightweight scheduler in the orchestrator, NOT /say-driven:
- **Idle window:** no `/say` and no open-app activity for ≥ N minutes, OR a nightly
  clock window (e.g. 02:00–05:00 local). Either fires an "improve pass".
- Each pass is **budgeted** (§6) and **two-stage**: a cheap candidate scan (read-only,
  no model) decides if anything is worth doing; only then are improvement jobs spawned.
- Cost discipline: an improvement job = one agent build (minutes + LLM), so passes are
  sparse and capped.

## 3. Candidate selection (read-only; what is "worth improving")

Only touch apps with a **clear problem signal** — never churn a stable app:
- **Errored:** entries in `reports.log` / the `fixes` table (runtime errors). Highest
  priority. (This generalizes the existing reactive self-heal.)
- **Old tier:** a `cards` app when `view` exists → candidate to regenerate as a
  freestyle view app. (A "big" change — see §4.)
- **User-flagged:** the user complained about it in `utterances` ("app X xấu / lỗi").
- **Stale/rough:** known cosmetic issues (e.g. layout, the view-fill baseline).

Scan is pure data read (registry + reports + utterances) — safe to run/inspect without
changing anything.

## 4. Apply policy — A / B (the decision the owner made)

- **A — auto-apply (safe changes): heal + polish.** Bug fix, UI polish, no new
  sensitive capability. → Build, fuzz/verify, **publish a new version automatically**;
  the old version stays (one-tap undo). Logged in the morning changelog (§5).
- **B — staged draft (big changes): tier change, full UI overhaul.** → Build it but
  **do NOT swap**; keep it as a *draft version* the user approves in the morning before
  it becomes live.
- **As built (2026-12-18):** a nightly improvement that gains OR WIDENS a sensitive permission is not
  installed and nothing is left waiting: the activity log says which permission it wanted (`AUDIT.md` S27,
  S33). The staged draft of "B" below is not built. Until that date a wider scope of a permission the app
  already had (a new network host, a whole bucket, another app's data) was installed unasked.
- **Always owner-gated (unchanged):** any change that gains a **sensitive capability**
  (storage/notify/canvas/ai/net) still needs the owner signature — overnight work
  **never** self-grants these; such a change waits for the user regardless of A/B.
- Nothing destructive to **data** overnight (no purge, no external sends).

## 5. Undo + the one surfacing: a morning changelog

The only thing that reaches the user is **pull-style**: a "while you were away"
changelog (a card / a Máy line on first interaction of the day):
- A-changes: "Đã sửa/polish: X, Y" each with **Giữ / Hoàn tác** (revert = re-publish the
  previous registry version — already possible).
- B-changes: "Đề xuất đổi: Z (bản nháp)" with **Xem / Duyệt / Bỏ**.
No notification push; the user sees it when they open the OS.

## 6. Safety rails

- **Budget:** ≤ K improvement jobs per night (cost + anti-churn). Don't re-touch an app
  improved recently unless it errors.
- **Only rough things:** a candidate needs a real signal (§3); stable apps are left
  alone.
- **Verified before apply:** reuse the existing build gate (compile + verifyImports +
  fuzz). A failed/worse build is discarded, never applied.
- **Reversible:** every A-change is a new version; previous version one tap away.
- **Preference-guided (§7):** improvements follow the user's taste, not the model's.
- **Anti-loop:** reuse the `fixes` anti-loop (don't retry the same failing change
  forever; escalate to the user after N tries).

## 7. Preference guidance (ties mục 2 back in)

The improver must improve toward **the owner's taste**, else it drifts to the model's
defaults. So it reads the **profile/preferences** (the learning piece, still to spec):
palette/density/tone/style the user has shown or stated. Until that profile exists,
overnight work stays conservative (heal + minimal polish only; no opinionated UI
redesigns).

## 8. Build phases (incremental; each shippable + reviewable)

1. **Candidate scan (read-only)** + a manual `improve <app>` trigger. Lets us SEE what
   it would target and test one improvement by hand — no autonomy yet.
2. **A-path auto-apply** for heal/polish on errored apps, versioned + undo, with the
   morning changelog. (Autonomy on the *safest* class only.)
3. **Idle/nightly scheduler** + budget → actually runs unattended.
4. **B-path staged drafts** (tier/UI overhaul, approve in the morning).
5. **Preference profile** feeds §7 (depends on the mục-2 learning spec).

Phase 1 is safe to build now and de-risks everything after it.
