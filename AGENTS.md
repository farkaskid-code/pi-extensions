# AGENTS.md

Guidance for coding agents working in this repo.

## What this is

Seven Pi extension packages (eight entrypoints, since `lsp-diag` provides both `lsp-diag.ts` and `lsp-nav.ts`), each a self-contained package under `extensions/<name>/`. Pi loads `.ts` directly via jiti — no compile step. `tsconfig.json` exists only for `tsc --noEmit` type-checking.

The root `package.json` also carries a `pi.extensions` manifest pointing at eight one-line re-export shims directly under `extensions/` (`awareness.ts`, `guard.ts`, `lsp-diag.ts`, `lsp-nav.ts`, `orchestrator.ts`, `prompt-calibration.ts`, `telegram.ts`, `ui-changes.ts`), so installing this repo once gives clean `pi config` grouping. Each `extensions/<name>/package.json` stays intact for standalone installs. Don't move host packages into `dependencies` — devDependencies (and subpackage peerDependencies) stay as-is.

## Rules

1. **Never add a build/copy step.** Source in `extensions/<name>/src/index.ts` is what Pi loads.
2. **Host packages are peer deps, not real deps.** `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `typebox` are provided by the Pi host at runtime. Declare them as `"*"` peerDependencies only.
3. **Verify with `npm run check`** after changes. It is the primary automated test.
4. **Manual smoke test:** `pi -e ./extensions/<name>` runs one extension without installing. For guard/lsp-diag (non-TUI), `pi -e ./extensions/guard --print "..."` exercises them headless.
5. **Versioning:** behavior changes bump `version` in the extension's `package.json` and add a `CHANGELOG.md` entry (format: `## x.y.z` or `## x.y.z - YYYY-MM-DD`).

## Extension-specific notes

### ui-changes
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `calibration-bridge.ts`, `chips.ts`, `debug.ts`, `metrics.ts`, `text.ts`, `tool-format.ts`, `tool-preview.ts`, `tool-render.ts`), `src/components/` (`compact-row.ts`, `ui-editor.ts`), `src/patches/` (`owner.ts`, `theme-bg.ts`, `thinking-label.ts`), `src/ui-state.ts`. Sibling imports use explicit `.ts` extensions.
- TUI-heavy: replaces editor/footer, renders tool rows, patches `Theme.prototype` for background overrides and a component prototype for thinking labels.
- Monkey patches must stay **idempotent** — `/reload` re-runs the factory in the same process. Existing `__owner` guards are load-bearing.
- Debug logging: `PI_UI_CHANGES_DEBUG=/path/to/file` (or `1` for temp dir) records swallowed render errors.
- TUI rendering cannot be verified headless; after changes, run it interactively and look at the panel.

### guard
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `limits.ts`, `shell.ts`, `rules.ts`, `loop.ts`). Sibling imports use explicit `.ts` extensions.
- Pure `tool_call` + `tool_result` interception; zero tools, zero prompt tokens.
- Lightweight obvious-mistake guard, not a security boundary: unusual shell syntax may bypass it. Matching is positional, not substring (`bash -c "rm -rf x"` must be caught; `rg "rm -rf"` must not).
- Must fail closed when no UI is available (headless/RPC).
- `tool_result` appends a steering nudge (never a hard block) when a stuck retry loop triggers. Bash output truncation is left to Pi.

### lsp-diag
- Spawns stdio LSP processes; lifecycle is lazy with eviction/backoff/idle-close.
- Module layout: `src/index.ts` (diagnostics), `src/nav.ts` (navigation), `src/client.ts` (stdio client), `src/pool.ts` (shared process pool), `src/components/diag-block.ts`, `src/lib/` (`async.ts`, `buffer-queue.ts`, `config.ts`, `config-io.ts`, `failures.ts`, `format.ts`, `frame.ts`, `limits.ts`, `lsp-types.ts`, `nav.ts`, `resolve.ts`). Sibling imports use explicit `.ts` extensions.
- Two independently toggleable extensions share one process pool via `src/pool.ts` (anchored on `globalThis` with `Symbol.for("pi-lsp-diag.pool.v1")`): `src/index.ts` (diagnostics, zero LLM tools) and `src/nav.ts` (one `lsp` tool: outline/definition/references/hover). The pool shuts its processes down only when the last holder releases it.
- Pure nav logic (symbol lookup, outline/location/hover formatting) lives in `src/lib/nav.ts` and is unit-tested; changes to framing or process lifecycle are the risky area — test against a real language server, not mocks.

### orchestrator
- Supersedes the removed `delegate` extension: use orchestrator's `delegate` tool instead of the former standalone worker delegation.
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `config.ts`, `config-io.ts`, `limits.ts`, `prompt.ts`, `events.ts`, `ipc.ts`, `worker.ts`, `manager.ts`, `profiles.ts`, `types.ts`). Sibling imports use explicit `.ts` extensions.
- Top-level mode is toggled with `/orchestrator on|off|status` or `--orchestrator`; it adds orchestration tools alongside the normal work tools (no `tool_call` guard), so delegation is one capability among others. In parallel mode `collect` polls by default (bounded wait only when `timeoutMs` is given); serial mode keeps blocking `delegate`/`reply`/`collect` yield semantics. There is no session-wide total-worker limit; only `maxConcurrency` bounds simultaneous workers.
- Workers are flat, headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator path>` processes. Worker role/IPC config is passed via `PI_ORCHESTRATOR_*` env vars; workers cannot delegate further.
- Question bubbling uses a per-worker authenticated localhost TCP JSONL channel (`ask` in worker, `collect`/`reply` in parent). Only the top-level agent has `ask_user`.
- Session worker defaults are set with `/orchestrator worker <provider/model-id> [profile|off]` (`worker off`/`worker status`); the legacy `/orchestrator children` subcommand is accepted as an alias for one release, and persisted `childDefaults` is read as a fallback for `workerDefaults`. Worker guidelines use `PI_ORCHESTRATOR_WORKER_GUIDELINES`, falling back to legacy `PI_ORCHESTRATOR_CHILD_GUIDELINES`.
- Parent/worker prompts in `prompt.ts` are terse and high-level: orchestration treats a non-trivial goal as isolated tasks delegated to workers in fresh contexts, keeping planning/decisions/integration in the parent; workers do the delegated task directly and ask when blocked.
- Serial mode (`serial: true`, `/orchestrator serial on|off`, `--orchestrator-serial`) forces one active worker and blocking `delegate`/`reply` yield semantics for single-slot local inference. Parallel mode uses `maxConcurrency`; keep it at or below the number of server slots.
- Workers use the model's full context window and Pi's normal compaction. There is no per-worker context-token budgeting or agent-dir override.
- IPC servers cap line buffers, auth timeouts, and connection counts. Cancel/timeout/shutdown kills the worker process group.
- Completed worker results are retained for re-fetch via `collect({ runId })`; delegate operations are serialized to avoid limit races. Tool failures set `isError: true`; blocking waits honor abort signals; progress callbacks are scoped to active serial waits.
- `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` writes per-worker meta, raw JSONL/stderr, and lifecycle events.
- Worker processes disable Pi's `docs` system-prompt section via `before_agent_start` and load only the orchestrator extension.

### prompt-calibration
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `bridge.ts`, `config.ts`, `config-io.ts`, `docs.ts`, `menu.ts`, `profiles.ts`), `src/components/calibration-selector.ts`. Sibling imports use explicit `.ts` extensions.
- Model-specific calibration profiles (`guidelines` + optional `thinkingLevel`) live in `~/.pi/agent/calibration-profiles.json` (override with `profilesFile` / `PI_PROMPT_CALIBRATION_PROFILES_FILE`). No active profile = stock Pi (no guidelines section, no thinking-level change).
- Session selections are session-only; per-model `default` persists. `/calibrate` handles list/use/next/prev/off/default/reload/schema; profiles auto-reload on file mtime/size change.
- Thinking levels are applied via `pi.getThinkingLevel()` / `pi.setThinkingLevel()`; capture the pre-profile level as baseline and restore it on `/calibrate off` or when switching to a profile without a thinking level. `model_select` fires after Pi applies the new model's own thinking level, so treat that as the new baseline.
- Injects `systemPromptOptions.sections.guidelines` only when the active profile has guidelines; toggles the built-in `docs` section by overwriting `sections.docs` with a short placeholder when disabled.
- Config: `~/.pi/agent/prompt-calibration.json`, trusted `<cwd>/.pi/prompt-calibration.json`, env `PI_PROMPT_CALIBRATION_DOCS` / `PI_PROMPT_CALIBRATION_PROFILES_FILE`, CLI `--pi-docs`, command `/pi-docs on|off`.
- Profiles are the source of truth for guidelines; remove `~/.pi/agent/AGENTS.md` to avoid duplication.

### telegram
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `config.ts`, `config-io.ts`, `updates.ts`, `chunk.ts`, `pairing.ts`, `queue.ts`, `lock.ts`, `status.ts`). Sibling imports use explicit `.ts` extensions.
- In-process only: long polling starts on `session_start`, stops on `session_shutdown`, and resumes from persisted `lastUpdateId`. Zero LLM tools.
- Owner-only and fail-closed: without a bot token polling does not run; without an owner only a live pairing code is accepted. The token is never printed or sent into Telegram chats.
- v1 is text only (photos stubbed as "not supported yet"); downloads capped at 20 MB when media lands. Polling/wiring is manual-smoke only: `pi -e ./extensions/telegram` with a real bot.

### awareness
- Module layout: `src/index.ts` (wiring only), `src/lib/format.ts` (pure formatting). Sibling imports use explicit `.ts` extensions.
- Zero LLM tools, zero prompt tokens. `tool_result` only: prefixes `read` output with absolute line numbers (`12│ ...`) and appends a one-line `[status]` footer once per turn (turn, context usage, cumulative tokens/cost, elapsed).
- Skips image reads and continuation notices; updates `structuredContent` when replacing `read` text.

## Testing

- Automated: `npm run check` (types) and `npm run test` (vitest). Unit tests live in the top-level `tests/` directory and cover the pure logic of all seven packages: ui-changes (metrics, tool-format, tool-preview, tool-render, text, chips), guard (rules/shell screening, loop detection), lsp-diag (config, resolve, nav, frame, failures, async, buffer-queue, format, diag-block), orchestrator (config, prompt, events, IPC, manager state machine, fake-worker end-to-end, worker defaults/lifecycle), prompt-calibration (config, docs toggle, profiles, profiles file I/O), awareness (status line, line-numbered reads), and telegram (chunk, config, config-io, lock, pairing, queue, status, updates).
- When refactoring, prefer extracting pure functions (formatters, parsers) into importable modules so vitest can cover them without Pi or TUI.
- Everything TUI-facing is manual-verify only; say so in the commit message rather than claiming automated coverage.

## Git

- Default branch `main`. Commit messages: imperative, scoped (`ui-changes: ...`, `guard: ...`).
- Pre-commit hook runs `npm run check`; bypass only with justification.