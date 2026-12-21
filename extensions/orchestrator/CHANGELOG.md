# Changelog

## 0.2.0 - 2026-12-21

- Hierarchical child IDs (`s1`, `s1.1`, `s1.1.1`) for tree-wide observability.
- Built-in debug logging via `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR`: per-child meta, raw JSONL/stderr, and lifecycle events.
- Children report their delegation subtree to their parent; child results and `list_subagents({ recursive: true })` show the full tree.
- Added `allowSubagents` and `depthBudget` spawn parameters for simpler dynamic-depth control.
- Added root-level `maxTotalAgents` budget shared across the whole agent tree.
- Prompt tuning: parallelize independent work, skip unnecessary recon, avoid over-delegation, and handle headless `ask_user` gracefully.
- `ask_user` supports a free-form "Type something..." option when choices are provided.
- Graceful cancellation grace period before SIGTERM/SIGKILL; added real timeout/cancel/pause lifecycle tests.

## 0.1.0

Initial release of the `orchestrator` extension.

- Adds a toggleable work orchestrator mode (`/orchestrator on|off|status`, `--orchestrator`) where the top-level agent only plans, delegates, and talks to the user.
- Spawns headless Pi subagents in isolated contexts with dynamic depth, bounded by `maxDepth`, `maxChildren`, and `maxConcurrency`.
- Adds hierarchical question bubbling: subagents ask their parent via `ask_parent`; parents answer with `answer_subagent` or bubble up until the top-level orchestrator asks the user with `ask_user`.
- Adds serial mode (`serial: true`, `/orchestrator serial on|off`, `--orchestrator-serial`) for single-slot local inference: one active child per agent and blocking spawn/answer yield semantics.
- Configured via `~/.pi/agent/orchestrator.json`, trusted `<cwd>/.pi/orchestrator.json`, and `PI_ORCHESTRATOR_*` env overrides.
