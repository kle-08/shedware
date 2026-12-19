> **Design note, first written 2026-11-16. Kept as it was written; it is not a description of the code today.**
> This was never built. Connectors, services and the `net` capability's writes took part of its ground.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Tool-as-capability — the master proposes new OS verbs, safely

Status: **spec / proposed** (not built). The sibling of S5 one level up: S5 lets the
master regenerate how the OS *looks*; this lets it extend what the OS *can do*. Both
rest on the same principle — **you cannot audit generated code, so bound what it can
reach and have the owner approve the reach, not the implementation.**

One-line map: **a new tool is NOT free orchestrator code — it is a capability-bounded
artifact (like an app), invoked by the master instead of opened by the user.** The owner
signs a small honest *declaration* of what it can touch; the deterministic layer
guarantees the code can't exceed it.

## 1. The problem

The master's action vocabulary is a **fixed, hand-written whitelist** — the `TOOLS` set
in `orchestrator/master/master.mjs` (~21 verbs). `validatePlan` silently drops any action whose
`tool` isn't in that set. So:

- **New apps / widgets / looks → unbounded.** `create_app`/`modify_app` take free-text
  `text`; the builder agent writes arbitrary (sandboxed) code. The master can invent any
  *app*.
- **New OS verbs → dev-only.** A verb that doesn't exist (`send_email`, `set_alarm`,
  `call_api`, `export_csv`) cannot be produced by the master; adding one means editing
  `TOOLS` + `validatePlan` + the `server.mjs` dispatcher + the prompt. This is the ceiling
  against the north-star ("an LLM produces usable software without humans"): the master
  generates content freely but its *action set* is frozen.

This spec is how the master extends its own action set **without** becoming able to run
unreviewable privileged code.

## 2. The wrong question, and the right one

"How do we know exactly what the generated tool code does?" is **unanswerable** for
LLM-generated code — halting-problem in general, and hostile code *hides* in particular.
This is the same wall S5 hit ("cannot defend by review"). Reading the code to approve it
is a dead end.

The right question is the one the capability model already answers for apps: **"what can
this code reach, and did the owner approve that reach?"** — deterministic and decidable.

## 3. Why "tool" is the dangerous case

An app is safe despite being un-auditable because it is **bounded**: WASM sandbox +
capability whitelist + `imports ⊆ granted` + signature + fuzz (see `host-test/`,
`orchestrator/runtime/capabilities.mjs`, `pipeline.mjs`). We don't know what app code *does*; we
know what it can *reach*.

A tool, by contrast, naïvely would run **inside the orchestrator** — the single most
privileged place in the system: the vault keys (ai / net / r2), the device signing, the
entity DB, the filesystem, the network. No sandbox, no capability gate. **Letting the
master generate a tool as free orchestrator code throws away every guarantee that makes
apps safe.** The entire design below exists to prevent exactly that.

## 4. The core move — a tool has the shape of a capability

A tool is a **headless, capability-bounded artifact** — the same trust model as an app,
with two differences:

- **Invocation:** a tool is called by the *master/dispatcher with structured args*
  (from the plan), not *opened by the user as a UI*. It may render nothing.
- **Purpose:** a tool's job is usually an *effect* (write entities, call a mediated
  network endpoint, compose `ai`) rather than a view.

Concretely: a tool is a **WASM component** that imports only the `pai:os` capabilities
it declares, is invoked with a validated input, and returns a structured result. The host
(orchestrator) mediates `net`/`ai`/`files` with the vault keys **exactly as it does for
apps** — the tool never sees a key. This reuses `host-test` (link-by-capability +
`imports ⊆ caps` + fuzz + epoch/memory limits) and the signing/approval pipeline wholesale.

## 5. The declaration — what it contains

Two halves: the **invocation contract** (new — because the master calls it with args) and
the **power declaration** (identical in spirit to an app manifest — the "what it can
reach" the owner approves and the sandbox enforces).

### 5.1 Identity
- `tool` — the verb id, snake_case (`send_email`) → the new entry in `TOOLS`.
- `title` — human label ("Gửi email").
- `summary` — one honest sentence of what it does (shown to the owner; injected into the
  master prompt). **Advisory only** — see §7.

### 5.2 Invocation contract (so the master can call it + the dispatcher can validate)
- `input` — a **JSON schema** of the args the master must emit (`{to, subject, body}`),
  each field typed, required/optional, with constraints. **This schema IS the
  validation** — the `validatePlan` branch is derived from it, not hand-written.
- `when` — natural-language guidance for *when the master should pick this tool* (the
  prompt "Rules" style in `master.mjs`).
- `confirm` — whether invoking it needs an owner gesture **at call time** (irreversible /
  outward / costly actions → `true`, like `delete_app`).
- `mode` — `instant | background` (so the master's reply can say "đang chạy, xong báo").

### 5.3 Power declaration (the capability core — reuses the existing manifest shape)
- `capabilities` — same fields as `parseManifestCaps`:
  - `net: { hosts:[...], methods:[...], daily_cap }`
  - `ai: { tier, daily_cap }`
  - `files: { daily_cap, shared:{read,write} }`
  - `data: { read:[types], write:[types], subscribe:[types] }` — which **entity types** it
    may read/write. (A tool's main effect is usually here.)
- `secrets: ["<class>"]` — the vault secret **classes** it needs, by NAME, never the value
  (`["smtp"]`). A class that does not already exist → the dev must provision it (§6).
- `effects: [...]` — declared side-effect **classes**: `reads` · `writes-entities` ·
  `network` · `sends-external` (irreversible outward) · `spends` (money/quota) · `signs`.
  This is the one-glance blast-radius summary for the owner.

### 5.4 Limits
- `limits: { rate, daily_cap, payload_max, timeout }` — host↔tool bounds, like apps.

### 5.5 Provenance / lifecycle
- `origin` (`master | dev`), `version`, `signature`, `status`
  (`proposed → approved → active`), `approved_by`.

### 5.6 Derived deterministically (NOT hand-declared)
- `sensitive` — true if `effects` include `sends-external | spends | signs`, OR `secrets`
  names a new class → requires an owner signature to install, and (if `confirm`) a gesture
  per call.
- `imports` — the allowed `pai:os` host functions, derived from `capabilities`; enforced
  `imports ⊆ declared`, same as `allowedImports()` for apps.
- the `validatePlan` branch — derived from `input`.

## 6. Two tiers of "new tool"

- **Composes existing capabilities** (`net` to a declared host, `ai`, `files`, `data` on
  declared types) → **generatable + boundable + owner approves a small declaration.** Same
  safety envelope as an app. This is the common case and the whole point.
- **Needs a new real-world power** (a vault secret class that doesn't exist yet — SMTP,
  payments, calendar-write; or a side-effect class the host doesn't mediate) → this is the
  **actual trust boundary.** The dev adds the primitive (one entry in `CAPABILITIES` plus
  its host impl, exactly the existing model). Granting a *new class of real-world power*
  cannot be auto-generated, because that is a trust decision, not code.

## 7. Security — bound the power, never trust the declaration's prose

- **Enforce `imports ⊆ declared` + run in the WASM sandbox.** A generated tool *physically
  cannot* reach a capability it didn't declare, vault or not. This is the guarantee.
- **Trust only the deterministic half.** `summary`/`when` are model-written and **can
  lie about intent**. The owner's safety decision rests on `capabilities` + `secrets` +
  `effects` (what the sandbox enforces), never on the prose. The prose explains *purpose*,
  not *safety* — approve the reach, not the self-description.
- **Hard gates stay, regardless of tool code:** `net` → host allowlist (`hosts`), `signs`
  → kernel owner-gesture (the S5 `OS.confirm` path), vault keys never exposed to tool code,
  `spends` → quota. Per-call `confirm` for `sensitive` tools.
- **Treat the trigger as untrusted.** The master can be steered by content it read
  (an uploaded file, app data, a net response) → a `propose_tool` or a tool *invocation*
  can be prompt-injected. Because powers are bounded above, an injected tool's blast
  radius is "whatever its declaration allowed and the owner signed" — so keep declarations
  tight and keep the highest-trust classes dev/owner-gated.

**Honest residuals.** (1) Within an *allowed* channel a bounded tool can still misbehave —
a tool with `net: {hosts:["api.foo.com"]}` could exfiltrate through that one host; mitigate
by keeping `hosts`/`data` types narrow. (2) A tool can draw nothing but still trick the
owner into a real `OS.confirm` (phishing) — same bounded, accepted risk as S5. Neither is
fully eliminable; both are bounded and disclosed.

## 8. Build pipeline

1. **`propose_tool`** (a new master intent): the master emits a *draft declaration*
   (§5.1–5.4) + a natural-language spec of the behaviour. It cannot self-install.
2. **Dev/trust gate:** if the draft names a `secrets` class or `effects` class that
   doesn't exist → stop; it needs a dev-provisioned primitive (§6). Otherwise continue.
3. **Agent writes the impl** against the declared primitives only (restricted toolset, like
   the app builder). Output is a WASM component.
4. **Deterministic gate:** `imports ⊆ declared` + fuzz + epoch/memory limits (reuse
   `host-test`). Then **dry-run on mock data** so the owner sees behaviour with no real
   side effects — this catches *wrong/broken*, NOT hidden malice (like the S5 preview).
5. **Owner signs the DECLARATION** (not the code), kernel-gated. Sign → install: add to
   `TOOLS`, register the derived `validatePlan` branch + dispatcher binding, add the
   `summary`/`when` to the master prompt.
6. **Runtime:** every invocation re-validates input against `input`, enforces `limits`,
   and (if `sensitive`/`confirm`) requires the per-call gesture.

## 9. Relationship to S5

Same philosophy, different surface. S5: regenerate the **façade**, kernel keeps the vault,
owner signs the apply. This: extend the **verb set**, the capability layer keeps the vault,
owner signs the declaration. In both, the dev owns the trust floor (the kernel / the
capability primitives) and the master works strictly above a deterministic, enforced
boundary. A tool that *touches signing or new secrets* is as dev-gated as the S5 kernel.

## 10. Trade-offs (be honest)

- **Safety caps self-extension.** Tools that compose existing powers are self-service;
  anything needing a *new* real-world power stays dev-gated → the "stop asking the dev"
  goal is only partly met, by design (same as S5's kernel line).
- **Confinement is real work.** Making tools WASM-sandboxed headless components (invoke
  protocol, result shape, dry-run harness) is a build, not a prompt tweak.
- **Declaration rigidity.** A tool is bounded by what it declared; a wider need → a new
  declaration (and owner re-sign), not an in-place widening.
- **Mediated-only effects.** Every tool effect must route through a host-mediated
  capability. A genuinely new effect class is a dev primitive — the master can't reach
  the raw OS.
- **Dry-run ≠ proof.** The behavioural preview reassures about *correctness*, not
  *malice*; do not treat owner approval of a dry-run as a security control.

## 11. Phased build

1. **Tool runtime = capability artifact:** define the headless invoke/return protocol;
   run a tool as a WASM component with `imports ⊆ declared`, host-mediated `net/ai/files`,
   and a `data` write path to declared entity types. (No master involvement yet — a
   dev-authored tool proves the runtime.)
2. **Declaration + install pipeline:** the declaration schema (§5), derived
   `validatePlan`/dispatcher binding, owner-signed install into `TOOLS`, limits + per-call
   confirm.
3. **`propose_tool`:** master drafts a declaration → dev/trust gate → agent writes impl →
   deterministic gate + dry-run → owner signs the declaration → install.
4. **New primitives on demand (dev):** when a proposal needs a new `secrets`/effect class,
   the dev adds one `CAPABILITIES` entry + host impl; the proposal then completes.

Do NOT give the master `propose_tool` (Phase 3) before the runtime + bounded install
(Phases 1–2) exist — same ordering discipline as S5.

## 12. Open questions

- **Granularity of `data` effects:** per-type is clear; do we need per-field or per-row
  constraints for sensitive entity types?
- **Composition:** may a tool invoke another tool? (Keep flat first — nesting multiplies
  blast radius.)
- **Revocation / audit:** a log of every tool invocation + a one-tap disable in the
  registry (a tool is privileged in a way an app isn't — it acts without the user opening
  it).
- **Overlap with apps:** when does a need become a *tool* (master-invoked effect) vs an
  *app* (user-opened UI)? Likely: effects/automation → tool; interaction → app.
