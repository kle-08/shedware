# system

Seed configuration from an early milestone: `config/tokens.toml`, `config/home.json` and `config/rules.yaml`,
with their schemas in `contracts/schema/`. Nothing in the orchestrator or the shell reads these files today
(the shell's settings live in the data store). Kept until the owner decides whether the idea returns; not to be
confused with `host-web/system/`, which the orchestrator writes at run time.
