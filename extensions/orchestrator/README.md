# Orchestrator

Work orchestrator mode: the user-facing agent plans, delegates, and talks to the user; headless runs do the work in isolated contexts.

## Usage

```text
/orchestrator on          # enable orchestrator mode for this session
/orchestrator off         # restore previous tools
/orchestrator status      # show config and active runs
/orchestrator serial on   # single-flight mode for local inference
/orchestrator serial off
/orchestrator children <provider/model-id> [profile|off] # session child defaults
/orchestrator children off # clear session child defaults
```

Or start enabled with `--orchestrator` / `--orchestrator-serial`.

## How it works

- Orchestrator mode adds `delegate`, `collect`, `reply`, `list`, `stop`, and `ask_user` alongside the normal work tools. Delegation is one capability, not a replacement for direct work; runs preserve the parent's context by absorbing bulk work in isolated contexts.
- Runs are headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator>` processes with their own context window. They get normal work tools plus `ask`; they cannot delegate further runs.
- Questions bubble up: run `ask` → parent `collect`/`reply` → top-level `ask_user` if nobody can answer.
- Serial mode forces one active run at a time and makes `delegate`/`reply` block until the run yields (question or completion). Use it for a single-slot local inference server.
- Parallel mode returns immediately from `delegate` and `reply`; `collect` polls by default (bounded wait only when `timeoutMs` is given), so the parent can do other work between polls. Keep `maxConcurrency` at or below the number of server slots. There is no limit on the total number of runs in a session.
- Runs use the model's full context window and Pi's normal compaction. There is no per-run context-token budgeting.
- Completed run results are retained and can be re-fetched with `collect({ runId })`.
- Session child defaults (`/orchestrator children`) set the model and optional calibration profile for all runs without a per-delegate override. The parent resolves the profile from `calibration-profiles.json` and passes its guidelines/thinking to the run; a per-delegate `model` override drops the session profile and falls back to the resolved model's default profile. Without session defaults, runs likewise use the resolved model's default profile (so `model: inherit` inherits the profile as well as the model). No profile means the model's default profile, `off` means no profile.
- Set `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` to capture per-child meta, raw JSONL/stderr, and lifecycle events.

## Config

`~/.pi/agent/orchestrator.json`, trusted `<cwd>/.pi/orchestrator.json`, and `PI_ORCHESTRATOR_*` env overrides:

```json
{
  "model": "inherit",
  "thinking": "inherit",
  "maxConcurrency": 2,
  "timeoutMs": 900000,
  "serial": false,
  "defaultEnabled": false
}
```
