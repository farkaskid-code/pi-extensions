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
- Subagents are headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator>` processes with their own context window.
- Subagents can spawn their own children until `maxDepth`. Leaf workers only get `ask_parent` plus normal work tools.
- Questions bubble up: child `ask_parent` → parent `wait_subagent`/`answer_subagent` → top-level `ask_user` if nobody can answer.
- Serial mode forces one active child per agent and makes `spawn_subagent`/`answer_subagent` block until the child yields (question or completion).
- Child IDs are hierarchical (`s1`, `s1.1`, `s1.1.1`), and children report their delegation subtree so `list_subagents({ recursive: true })` can show the full tree.
- `spawn_subagent` accepts `allowSubagents: false`, `depthBudget`, `timeoutMs`, or a per-spawn `contextBudget` override.
- When `contextBudgetTotal > 0`, active context-token leases are allocated across `serverContextSlots`; children get per-child compaction overrides so they compact before exceeding their budget.
- Completed child results are retained and can be re-fetched with `wait_subagent({ childId })`.
- Set `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` to capture per-child meta, raw JSONL/stderr, and lifecycle events.

## Config

`~/.pi/agent/orchestrator.json`, trusted `<cwd>/.pi/orchestrator.json`, and `PI_ORCHESTRATOR_*` env overrides:

```json
{
  "model": "inherit",
  "thinking": "inherit",
  "modelByDepth": {},
  "thinkingByDepth": {},
  "maxDepth": 3,
  "maxConcurrency": 2,
  "maxChildren": 8,
  "maxTotalAgents": 16,
  "contextBudgetTotal": 0,
  "contextBudgetReserve": 16000,
  "serverContextSlots": 1,
  "defaultChildContextBudget": 0,
  "timeoutMs": 900000,
  "serial": false,
  "healthUrl": null,
  "childExtensions": [],
  "defaultEnabled": false
}
```
