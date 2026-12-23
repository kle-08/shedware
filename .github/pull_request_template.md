## What and why

<!-- What this changes and why. Link the issue: "Fixes #123". A typo or doc fix needs none. -->

## Checks

<!-- The commands you ran and their result; what you did not run. See AGENTS.md, "Checks". -->

- [ ] `node test-all.mjs` and `npm run test:local` (from `orchestrator/`)
- [ ] `node host-web/e2e/run-all.mjs` (when `host-web/` or a route it calls changed)
- [ ] `npm run format`
- [ ] Tried for real where tests cannot tell (a real app, a real model): `node tools/staging.mjs`, see CONTRIBUTING.md
- [ ] A bug or security fix: a test that fails without it

## AI use

- Tool: <!-- none | Claude Code | Codex | Cursor | ... -->
- Extent: <!-- none | assisted (I wrote it, AI helped) | generated (AI wrote it, I reviewed it) | autonomous (an agent opened this pull request) -->
- What I checked myself: <!-- read the whole diff / ran these commands / tried it in the running OS -->
- Responsible person, when an agent opened this: <!-- @login -->
