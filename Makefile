SHELL := /bin/bash

WIT_DIR    := contracts/wit
EMPTY_APP  := template/empty-app
EMPTY_WASM := $(EMPTY_APP)/target/wasm32-wasip1/release/empty_app.wasm

.PHONY: check test schema wit component host-test fixtures setup clean

# Full local check (M0 + M1). TS test targets are added in later milestones.
check: schema wit component host-test
	@echo ""
	@echo "check passed (M0 contracts + M1 host-test)."

setup: tools/node_modules

tools/node_modules: tools/package.json
	cd tools && npm install

# All contract examples: valid ones pass, invalid ones fail with the right error.
schema: tools/node_modules
	@echo "== schema: validating contract examples =="
	node tools/validate-examples.mjs

# WIT package parses.
wit:
	@echo "== wit: parsing $(WIT_DIR) =="
	@wasm-tools component wit $(WIT_DIR) > /dev/null && echo "WIT ok: $(WIT_DIR)"

# The empty component builds against the WIT and is a valid component.
component:
	@echo "== component: building empty app against the WIT =="
	cd $(EMPTY_APP) && cargo component build --release
	@wasm-tools validate $(EMPTY_WASM) && echo "component ok: $(EMPTY_WASM)"

# The orchestrator's fast test set: pure tests, no network / model / cargo (needs Node 22+; see .nvmrc).
test:
	cd orchestrator && npm test

# M1: build the fixture bundles, then run the native host-test acceptance suite.
fixtures:
	@echo "== fixtures: building and assembling bundles =="
	bash host-test/fixtures/assemble.sh

host-test: fixtures
	@echo "== host-test: acceptance tests =="
	cd host-test && cargo test --release

# M2: build web assets (icons + transpile app bundles into apps/).
web-build: fixtures
	@echo "== web: generating icons and transpiling apps =="
	node host-web/make-icons.mjs
	bash host-web/build.sh

# Serve the PWA locally (http://localhost:8787). For HTTPS on a phone:
# run this, then `tailscale serve 8787`.
web: web-build
	node host-web/serve.mjs

# M3: orchestrator pipeline test (mock builder; builds real app worktrees).
orch-test: host-test
	node orchestrator/tests/test.mjs

# MA1: master plan validation (deterministic; no model call).
master-test:
	node orchestrator/tests/master-test.mjs

# E1: entity layer (store, capability-by-type, oplog, provenance). Deterministic.
entity-test:
	node orchestrator/tests/entity-test.mjs

# M4: self-heal test (install buggy app, report, rebuild fixed, anti-loop).
heal-test: host-test
	node orchestrator/tests/heal-test.mjs

# M5: tier-1 customize test (tokens/rules validate, sign, approval policy).
customize-test:
	cd orchestrator && npm install --silent && node tests/customize-test.mjs

clean:
	rm -rf $(EMPTY_APP)/target tools/node_modules \
	  host-test/target host-test/fixtures/target host-test/fixtures/bundles \
	  host-test/fixtures/multimem/multimem_core.wasm \
	  host-test/fixtures/multimem/multimem_embed.wasm \
	  host-test/fixtures/multimem/multimem.wasm

# The shell in a real browser: the asserting scripts of host-web/e2e, each on a throwaway orchestrator.
shell-test:
	node host-web/e2e/run-all.mjs
