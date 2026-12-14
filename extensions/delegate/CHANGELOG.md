# Changelog

## 0.1.0

Initial release of the `delegate` extension.

- Registers a single `delegate` tool that spawns a scoped, headless `pi --mode json --no-session --offline` worker and streams live progress updates (`onUpdate`).
- Configured via `~/.pi/agent/delegate.json`, trusted `<cwd>/.pi/delegate.json`, and `PI_DELEGATE_*` env overrides (`model` including `"inherit"`, `thinking`, `maxDepth`, `maxConcurrency`, `timeoutMs`, optional `healthUrl`).
- Enforces recursion limits via `PI_DELEGATE_DEPTH` / `PI_DELEGATE_MAX_DEPTH` (leaf workers skip registering the tool entirely for zero prompt token cost) and bounds concurrent workers with an abort-aware Semaphore.
- Returns worker summary, touched files (tracked from `edit`/`write` tool events), turn/tool/token metrics, and clean abort/timeout teardown (`SIGTERM` -> grace -> `SIGKILL`).
