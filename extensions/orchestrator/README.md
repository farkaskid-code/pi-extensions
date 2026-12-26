# Orchestrator

Work orchestrator mode: the user-facing agent plans, delegates, and talks to the user; headless runs do the work in isolated contexts.

## Usage

```text
/orchestrator on          # enable orchestrator mode for this session
/orchestrator off         # restore previous tools
/orchestrator status      # show config and active runs
/orchestrator serial on   # single-flight mode for local inference
/orchestrator serial off
```

Or start enabled with `--orchestrator` / `--orchestrator-serial`.

## How it works

- Top-level active tools are only `delegate`, `collect`, `reply`, `list`, `stop`, and `ask_user`. Direct work tools are blocked.
- Runs are headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator>` processes with their own context window. They get normal work tools plus `ask`; they cannot delegate further runs.
- Questions bubble up: run `ask` → parent `collect`/`reply` → top-level `ask_user` if nobody can answer.
- Serial mode forces one active run at a time and makes `delegate`/`reply` block until the run yields (question or completion). Use it for a single-slot local inference server.
- Parallel mode returns immediately from `delegate`; the parent collects with `collect`. Keep `maxConcurrency` at or below the number of server slots.
- Runs use the model's full context window and Pi's normal compaction. There is no per-run context-token budgeting.
- Completed run results are retained and can be re-fetched with `collect({ runId })`.
- Set `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` to capture per-child meta, raw JSONL/stderr, and lifecycle events.

## Config

`~/.pi/agent/orchestrator.json`, trusted `<cwd>/.pi/orchestrator.json`, and `PI_ORCHESTRATOR_*` env overrides:

```json
{
  "model": "inherit",
  "thinking": "inherit",
  "maxConcurrency": 2,
  "maxRuns": 8,
  "timeoutMs": 900000,
  "serial": false,
  "defaultEnabled": false
}
```
