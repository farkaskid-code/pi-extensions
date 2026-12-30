# Changelog

## 0.24.0 - 2026-12-30

- Fixed `session_start` re-enabling orchestrator mode when `defaultEnabled` is true despite a persisted `enabled: false` decision. Persisted on/off now takes precedence over `defaultEnabled` (explicit `--orchestrator` still overrides), via the pure `shouldEnableOnSessionStart` helper with regression tests.

## 0.23.0

- `delegate` progress lines no longer include elapsed time (`worker (Qwen 4 · quick): edit src/a.ts`); streamed progress updates now carry `elapsedMs` in their details so the TUI status row can show elapsed time instead.

## 0.22.0

- Renamed children/runs to workers throughout the user-facing surface: parent/worker prompts are now terse and high-level (isolated tasks delegated to workers in fresh contexts; planning, decisions, and integration stay in the parent), result/list/progress formatting uses `worker`/`Started worker`/`No active workers`, and `Child*`/`SubagentManager` identifiers became `Worker*`/`WorkerManager` (worker IDs remain `s1`, `s2`, …).
- `/orchestrator children` is renamed to `/orchestrator worker` (persisted `workerDefaults`); the legacy `children` subcommand and persisted `childDefaults` are accepted as fallbacks for one release, and `PI_ORCHESTRATOR_WORKER_GUIDELINES` supersedes legacy `PI_ORCHESTRATOR_CHILD_GUIDELINES`.

## 0.21.0

- Parallel `collect` now treats a non-finite `timeoutMs` as a poll (0) instead of an indefinite wait.

## 0.20.0

- Fixed profile inheritance when the child model is `inherit` (config or per-delegate): profile resolution now falls back to the resolved model's default profile from `calibration-profiles.json` whenever no session child-default decision applies, instead of only when session defaults match the model. Guidelines and profile thinking level are passed to the run as before.

## 0.19.0

- Parent prompt gains a one-line delegation nudge: delegate when it would keep bulk work out of this thread's context.

## 0.18.0

- Orchestrator mode is now additive: enabling it adds `delegate`, `collect`, `reply`, `list`, `stop`, and `ask_user` alongside the normal work tools instead of replacing them, and the `tool_call` guard blocking work tools was removed.
- Parent and worker prompts are now terse, high-level awareness of delegation (isolated contexts, context preservation, concurrency) rather than prescriptive workflows; no delegate-when/do-directly guidance.
- Removed the session-wide total-run limit (`maxRuns`/`maxChildren` and `PI_ORCHESTRATOR_MAX_RUNS`/`PI_ORCHESTRATOR_MAX_CHILDREN`); only the concurrency limit (`maxConcurrency`) remains. Legacy values are ignored.
- In parallel mode `collect` polls by default (bounded wait only when `timeoutMs` is given, capped at 30s) instead of waiting indefinitely; serial mode still waits.

## 0.17.0

- Progress lines no longer include the tool count (`run (Qwen 4 · quick, 12s): bash`); the status row already shows it.

## 0.16.0

- `delegate` now shows the run's human-readable model name and calibration profile in the progress line, spawned reply, and terminal header (keyless, e.g. `Qwen 4 · quick`), omitting the thinking level when a profile applies. The name comes from `ctx.model.name` or a registry lookup, falling back to the bare model id.

## 0.15.0

- Added session child defaults via `/orchestrator children <provider/model-id> [profile|off]` (and `children off`/`children status`): every run uses that model and its calibration profile unless a per-delegate `model` override wins. The parent resolves the profile from `calibration-profiles.json` and passes its guidelines and thinking level to the run; the run still loads only the orchestrator extension.

## 0.14.0

- `collect`/`reply`/`stop` now forward `contextWindow` (recorded per run at spawn, inherited-model only), so their expanded stats show context usage as a percentage like `delegate` instead of the raw-token fallback.
- Compaction tracking now counts only explicit `aborted: false` endings, and a tokenless successful compaction clears the previous `lastCompaction` instead of leaving its token sizes attached to the new count.

## 0.13.0

- Worker streams now track successful `compaction_end` events (count plus the last compaction's `tokensBefore`/`estimatedTokensAfter`), forwarded through run details so the expanded stats line can show compaction.

## 0.12.0

- `delegate` progress and finished details now also carry `contextWindow` when the run inherits the parent's active model, so the expanded stats line can show context usage as a percentage. Explicit model overrides keep the raw-token fallback.

## 0.11.0

- Run results and progress updates now carry `contextTokens` (the most recent turn's prompt size: input + cacheRead + cacheWrite), so the expanded stats line can show current context usage.

## 0.10.0

- `delegate`, `collect`, `reply`, and `stop` result details now include the run's `turns`, `toolCalls`, `touchedFiles`, `inputTokens`, `outputTokens`, `reasoningTokens`, and `elapsedMs` (when the event carries a result), and `ChildResult` exposes `reasoningTokens`.

## 0.9.0

- Progress updates now carry the run's full current command (previously clipped to 48 characters) and include turns, tool calls, and input/output/reasoning token counts, so the expanded delegate view can show a turns/tokens stats line.

## 0.8.0

- Renamed the public tools to short verb-first names and unified the vocabulary on **run**: `spawn_subagent` → `delegate`, `wait_subagent` → `collect`, `answer_subagent` → `reply`, `list_subagents` → `list`, `cancel_subagent` → `stop`, and `ask_parent` → `ask`. The `childId` parameter/details became `runId`.
- Config: `maxRuns` / `PI_ORCHESTRATOR_MAX_RUNS` is the current name for the run limit; `maxChildren` / `PI_ORCHESTRATOR_MAX_CHILDREN` remain as legacy aliases.

## 0.7.3 - 2026-12-22

- Generalized orchestrator prompt wording for broader task applicability: replaced spec-file/repo-specific recon guidance and absolute parallel-spawn wording with scope-based guidance.

## 0.7.2 - 2026-12-22

- Clarified in the orchestrator prompt that serial mode limits concurrency, not the total number of subagents, so sequential decomposition remains valid.
- Added a general suggestion to consider an independent verification pass for multi-step work.

## 0.7.1 - 2026-12-22

- Raised the child final-report limit from 8k to 16k characters so detailed review reports are not truncated before reaching the orchestrator.
- Fixed serial-mode prompt contradictions: serial mode no longer tells the orchestrator to spawn in parallel or reports the parallel concurrency limit.
- Fixed aborted/disposed spawns consuming the `maxChildren` budget.
- Cleared retained summaries on `disposeAll` and rejected cancelling already-finished children.
- Added `--no-mcp` to child Pi processes.
- Resolved `terminal` on child startup failures and cleared the timeout timer on cancel.
- Let `--orchestrator-serial` override a persisted serial-off session setting.
- Removed unused `ChildAgent` helpers.

## 0.7.0 - 2026-12-22

- Simplified to the validated core: top-level orchestrator + flat headless workers.
- Removed recursive subagent trees, hierarchical IDs, delegation summaries, shared total-agent budget server, and per-depth model/thinking maps.
- Removed context-token budgeting, slot-aware concurrency math, per-child agent directories, and compaction overrides. Children now use the model's full context window; set `maxConcurrency` to the number of server slots.
- Removed `healthUrl`, `childExtensions`, `maxDepth`, `maxTotalAgents`, `allowSubagents`, `depthBudget`, and `contextBudget` config/spawn options.
- Kept serial/parallel modes, question bubbling, timeouts, cancellation, abort handling, debug logging, progress updates, and retained results.

## 0.6.1 - 2026-12-21

- Raised the maximum per-child timeout from 30 to 60 minutes for long local review/implementation tasks.

## 0.6.0 - 2026-12-21

- Added slot-aware context budgeting: `contextBudgetTotal`, `contextBudgetReserve`, `serverContextSlots`, and `defaultChildContextBudget`.
- Added `spawn_subagent.contextBudget` and active context-token leases in the root budget server; leases are released on completion/cancel/timeout/startup failure.
- Effective concurrency is capped by `serverContextSlots` when context budgeting is enabled.
- Added per-child agent directories with Pi compaction overrides so children compact before exceeding their allocated context budget.
- Orchestrator prompt and `/orchestrator status` now report context budget, child pool, and effective concurrency.

## 0.5.0 - 2026-12-21

- Cancel/timeout/shutdown now also terminates active detached descendants reported by child delegation summaries.
- Fixed `ChildAgent.start()` races with cancel/dispose; startup now awaits the process `spawn` event and rejects on spawn failure so budget permits are refunded.
- Budget server now generates lease IDs server-side; duplicate client IDs cannot grant multiple permits.
- Hardened IPC: capped JSONL line buffers, added auth timeouts and connection limits, and switched token checks to constant-time comparison.
- `maxDepth` and `depthBudget` now combine using the tightest cap instead of `depthBudget` overriding `maxDepth`.
- Fixed queued-spawn abort races and abort-listener races in wait/ask paths.
- Closed the question server if child startup fails after server creation.
- Added `vitest.config.ts` so `npm run test` runs only `tests/**/*.test.ts` instead of `bench/` fixtures.
- Added tests for descendant cleanup, start/cancel race, spawn-failure budget refund, queued-spawn abort, and IPC buffer caps.

## 0.4.0 - 2026-12-21

- Scoped child progress callbacks to active serial waits and guarded progress updates so stale `onUpdate` calls cannot outlive tool calls.
- Tool failures now return `isError: true` (concurrency/depth/budget limits, unknown children, `ask_parent` failures, etc.).
- Added abort-signal support to `spawn_subagent`, `wait_subagent`, and `answer_subagent` waits.
- Fixed timeout/cancel races where a late question could flip a dying child back to `waiting_for_answer`.
- Process termination now treats `signalCode` as exited and avoids signaling reused PIDs after SIGTERM.
- Fixed the `disposeAll`/in-flight-spawn race so children cannot be orphaned during shutdown.
- Children now send debounced delegation-summary updates on tree changes, so recursive status can show active grandchildren.
- Ignored late child events after removal; expanded `~` in `debugDir`/`childExtensions`; added budget lease tracking so releases cannot inflate the budget.
- Cleared duplicate cancel timers, improved completed-child `answer_subagent` errors, counted `cacheWrite` tokens, and removed duplicate option text from `ask_user` dialogs.

## 0.3.0 - 2026-12-21

- Retain completed child results and allow re-fetching them via `wait_subagent({ childId })`; completed children with no final text now return a clear fallback summary.
- Serialize spawn operations to prevent concurrency/child-limit races; concurrency errors now list the active child IDs.
- Refund reserved total-agent budget permits when child startup fails.
- Added per-spawn `timeoutMs` override and raised the default timeout to 15 minutes.
- Role-specific prompt guidelines for child agents; top-level prompt now includes `maxConcurrency` and `maxTotalAgents`.
- `wait_subagent` reports pending questions even while other children are still running.
- Clear transient assistant error state after a later successful message.
- `cancel_subagent` now forwards its `reason` to the child.
- Top-level `tool_call` guard now uses an allowlist of orchestration tools.
- Prevent `PI_ORCHESTRATOR_TITLE` from leaking to grandchildren.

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
