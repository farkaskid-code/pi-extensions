# Changelog

## 0.1.0

Initial release of the `orchestrator` extension.

- Adds a toggleable work orchestrator mode (`/orchestrator on|off|status`, `--orchestrator`) where the top-level agent only plans, delegates, and talks to the user.
- Spawns headless Pi subagents in isolated contexts with dynamic depth, bounded by `maxDepth`, `maxChildren`, and `maxConcurrency`.
- Adds hierarchical question bubbling: subagents ask their parent via `ask_parent`; parents answer with `answer_subagent` or bubble up until the top-level orchestrator asks the user with `ask_user`.
- Adds serial mode (`serial: true`, `/orchestrator serial on|off`, `--orchestrator-serial`) for single-slot local inference: one active child per agent and blocking spawn/answer yield semantics.
- Configured via `~/.pi/agent/orchestrator.json`, trusted `<cwd>/.pi/orchestrator.json`, and `PI_ORCHESTRATOR_*` env overrides.
