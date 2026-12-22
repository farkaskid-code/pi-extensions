# Orchestrator

Work orchestrator mode: the user-facing agent plans, delegates, and talks to the user; headless subagents do the work in isolated contexts.

## Usage

```text
/orchestrator on          # enable orchestrator mode for this session
/orchestrator off         # restore previous tools
/orchestrator status      # show config and active subagents
/orchestrator serial on   # single-flight mode for local inference
/orchestrator serial off
```

Or start enabled with `--orchestrator` / `--orchestrator-serial`.

## How it works

- Top-level active tools are only `spawn_subagent`, `wait_subagent`, `answer_subagent`, `list_subagents`, `cancel_subagent`, and `ask_user`. Direct work tools are blocked.
- Subagents are headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator>` processes with their own context window. They get normal work tools plus `ask_parent`; they cannot spawn further subagents.
- Questions bubble up: child `ask_parent` → parent `wait_subagent`/`answer_subagent` → top-level `ask_user` if nobody can answer.
- Serial mode forces one active child per agent and makes `spawn_subagent`/`answer_subagent` block until the child yields (question or completion). Use it for a single-slot local inference server.
- Parallel mode returns immediately from `spawn_subagent`; the parent waits with `wait_subagent`. Keep `maxConcurrency` at or below the number of server slots.
- Children use the model's full context window and Pi's normal compaction. There is no per-child context-token budgeting.
- Completed child results are retained and can be re-fetched with `wait_subagent({ childId })`.
- Set `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` to capture per-child meta, raw JSONL/stderr, and lifecycle events.

## Config

`~/.pi/agent/orchestrator.json`, trusted `<cwd>/.pi/orchestrator.json`, and `PI_ORCHESTRATOR_*` env overrides:

```json
{
  "model": "inherit",
  "thinking": "inherit",
  "maxConcurrency": 2,
  "maxChildren": 8,
  "timeoutMs": 900000,
  "serial": false,
  "defaultEnabled": false
}
```
