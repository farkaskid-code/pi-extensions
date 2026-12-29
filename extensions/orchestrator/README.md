# Orchestrator

Work orchestrator mode: the user-facing agent plans, delegates, and talks to the user; headless workers do the work in isolated contexts.

## Usage

```text
/orchestrator on          # enable orchestrator mode for this session
/orchestrator off         # restore previous tools
/orchestrator status      # show config and active workers
/orchestrator serial on   # single-flight mode for local inference
/orchestrator serial off
/orchestrator worker <provider/model-id> [profile|off] # session worker defaults
/orchestrator worker off # clear session worker defaults
```

Or start enabled with `--orchestrator` / `--orchestrator-serial`.

## How it works

- Orchestrator mode adds `delegate`, `collect`, `reply`, `list`, `stop`, and `ask_user` alongside the normal work tools. Delegation is one capability, not a replacement for direct work; workers preserve the parent's context by absorbing bulk work in isolated contexts.
- Workers are headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator>` processes with their own context window. They get normal work tools plus `ask`; they cannot delegate further.
- Questions bubble up: worker `ask` → parent `collect`/`reply` → top-level `ask_user` if nobody can answer.
- Serial mode forces one active worker at a time and makes `delegate`/`reply` block until the worker yields (question or completion). Use it for a single-slot local inference server.
- Parallel mode returns immediately from `delegate` and `reply`; `collect` polls by default (bounded wait only when `timeoutMs` is given), so the parent can do other work between polls. Keep `maxConcurrency` at or below the number of server slots. There is no limit on the total number of workers in a session.
- Workers use the model's full context window and Pi's normal compaction. There is no per-worker context-token budgeting.
- Completed worker results are retained and can be re-fetched with `collect({ runId })`.
- Session worker defaults (`/orchestrator worker`) set the model and optional calibration profile for all workers without a per-delegate override. The parent resolves the profile from `calibration-profiles.json` and passes its guidelines/thinking to the worker; a per-delegate `model` override drops the session profile and falls back to the resolved model's default profile. Without session defaults, workers likewise use the resolved model's default profile (so `model: inherit` inherits the profile as well as the model). No profile means the model's default profile, `off` means no profile. The legacy `/orchestrator children` subcommand is accepted as an alias for one release.
- Set `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` to capture per-worker meta, raw JSONL/stderr, and lifecycle events.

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

Worker guidelines are passed via `PI_ORCHESTRATOR_WORKER_GUIDELINES`; the legacy `PI_ORCHESTRATOR_CHILD_GUIDELINES` is accepted as a fallback.
