# AGENTS.md

Guidance for coding agents working in this repo.

## What this is

Seven Pi extensions, each a self-contained package under `extensions/<name>/`. Pi loads `.ts` directly via jiti — no compile step. `tsconfig.json` exists only for `tsc --noEmit` type-checking.

The root `package.json` also carries a `pi.extensions` manifest pointing at seven one-line re-export shims directly under `extensions/` (`awareness.ts`, `delegate.ts`, `guard.ts`, `lsp-diag.ts`, `lsp-nav.ts`, `orchestrator.ts`, `prompt-calibration.ts`, `ui-changes.ts`), so installing this repo once gives clean `pi config` grouping. Each `extensions/<name>/package.json` stays intact for standalone installs. Don't move host packages into `dependencies` — devDependencies (and subpackage peerDependencies) stay as-is.

## Rules

1. **Never add a build/copy step.** Source in `extensions/<name>/src/index.ts` is what Pi loads.
2. **Host packages are peer deps, not real deps.** `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `typebox` are provided by the Pi host at runtime. Declare them as `"*"` peerDependencies only.
3. **Verify with `npm run check`** after changes. It is the primary automated test.
4. **Manual smoke test:** `pi -e ./extensions/<name>` runs one extension without installing. For guard/lsp-diag (non-TUI), `pi -e ./extensions/guard --print "..."` exercises them headless.
5. **Versioning:** behavior changes bump `version` in the extension's `package.json` and add a `CHANGELOG.md` entry (format: `## x.y.z` or `## x.y.z - YYYY-MM-DD`).

## Extension-specific notes

### ui-changes
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic), `src/components/` (TUI), `src/patches/` (prototype patches), `src/ui-state.ts`. Sibling imports use explicit `.ts` extensions.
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
- Two independently toggleable extensions share one process pool via `src/pool.ts` (anchored on `globalThis` with `Symbol.for("pi-lsp-diag.pool.v1")`): `src/index.ts` (diagnostics, zero LLM tools) and `src/nav.ts` (one `lsp` tool: outline/definition/references/hover). The pool shuts its processes down only when the last holder releases it.
- Pure nav logic (symbol lookup, outline/location/hover formatting) lives in `src/lib/nav.ts` and is unit-tested; changes to framing or process lifecycle are the risky area — test against a real language server, not mocks.

### delegate
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `limits.ts`, `config.ts`, `config-io.ts`, `semaphore.ts`, `events.ts`, `prompt.ts`). Sibling imports use explicit `.ts` extensions.
- Registers one `delegate` tool that spawns a headless `pi --mode json --no-session --offline` worker (`--approve` passed only when `ctx.isProjectTrusted()`).
- Configured via `~/.pi/agent/delegate.json`, trusted `<cwd>/.pi/delegate.json`, and `PI_DELEGATE_*` env overrides (`model` including `"inherit"`, `thinking`, `maxDepth`, `maxConcurrency`, `timeoutMs`, optional `healthUrl`).
- Recursion is bounded by `PI_DELEGATE_DEPTH` / `PI_DELEGATE_MAX_DEPTH`: leaf workers skip registering the tool at load time (zero prompt tokens inside subagents). Concurrency is bounded by an abort-aware `Semaphore`.

### orchestrator
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `config.ts`, `config-io.ts`, `limits.ts`, `prompt.ts`, `events.ts`, `ipc.ts`, `child.ts`, `manager.ts`, `types.ts`). Sibling imports use explicit `.ts` extensions.
- Top-level mode is toggled with `/orchestrator on|off|status` or `--orchestrator`; it replaces active tools with orchestration tools and blocks direct work tools via `tool_call`.
- Subagents are headless `pi --mode json --no-session --offline --no-extensions -e <orchestrator path>` processes. Child role/depth/IPC config is passed via `PI_ORCHESTRATOR_*` env vars.
- Question bubbling uses a per-child authenticated localhost TCP JSONL channel (`ask_parent` in child, `wait_subagent`/`answer_subagent` in parent). Only the top-level agent has `ask_user`.
- Child IDs are hierarchical (`s1`, `s1.1`, ...). Children send a best-effort delegation summary over IPC before exit; `list_subagents({ recursive: true })` and child results show the tree.
- Serial mode (`serial: true`, `/orchestrator serial on|off`, `--orchestrator-serial`) forces one active child per agent and blocking spawn/answer yield semantics for single-slot local inference.
- `maxTotalAgents` is enforced by a root-side localhost budget server shared by all descendants using server-generated leases; failed child startups refund their permit. `allowSubagents`/`depthBudget`/`timeoutMs`/`contextBudget` on `spawn_subagent` control per-task depth, timeout, and context budget.
- Context budgeting (`contextBudgetTotal`, `contextBudgetReserve`, `serverContextSlots`, `defaultChildContextBudget`) uses active context-token leases and caps effective concurrency by server slots. Children get a per-child agent dir with a Pi compaction override so they compact before exceeding their budget.
- Cancel/timeout/shutdown also kills active detached descendants reported by child summaries; IPC servers cap line buffers, auth timeouts, and connection counts.
- Completed child results are retained for re-fetch via `wait_subagent({ childId })`; spawn operations are serialized to avoid limit races. Tool failures set `isError: true`; blocking waits honor abort signals; progress callbacks are scoped to active serial waits.
- `debugDir` / `PI_ORCHESTRATOR_DEBUG_DIR` writes per-child meta, raw JSONL/stderr, and lifecycle events.
- Child processes disable Pi's `docs` system-prompt section via `before_agent_start` and load only the orchestrator extension by default (`childExtensions` can add more).

### prompt-calibration
- Module layout: `src/index.ts` (wiring only), `src/lib/` (pure logic: `config.ts`, `config-io.ts`, `docs.ts`, `profiles.ts`). Sibling imports use explicit `.ts` extensions.
- Model-specific calibration profiles (`guidelines` + optional `thinkingLevel`) live in `~/.pi/agent/calibration-profiles.json` (override with `profilesFile` / `PI_PROMPT_CALIBRATION_PROFILES_FILE`). No active profile = stock Pi (no guidelines section, no thinking-level change).
- Session selections are session-only; per-model `default` persists. `/calibrate` handles list/use/next/prev/off/default/reload/schema; profiles auto-reload on file mtime/size change.
- Thinking levels are applied via `pi.getThinkingLevel()` / `pi.setThinkingLevel()`; capture the pre-profile level as baseline and restore it on `/calibrate off` or when switching to a profile without a thinking level. `model_select` fires after Pi applies the new model's own thinking level, so treat that as the new baseline.
- Injects `systemPromptOptions.sections.guidelines` only when the active profile has guidelines; toggles the built-in `docs` section by overwriting `sections.docs` with a short placeholder when disabled.
- Config: `~/.pi/agent/prompt-calibration.json`, trusted `<cwd>/.pi/prompt-calibration.json`, env `PI_PROMPT_CALIBRATION_DOCS` / `PI_PROMPT_CALIBRATION_PROFILES_FILE`, CLI `--pi-docs`, command `/pi-docs on|off`.
- Profiles are the source of truth for guidelines; remove `~/.pi/agent/AGENTS.md` to avoid duplication.

### awareness
- Module layout: `src/index.ts` (wiring only), `src/lib/format.ts` (pure formatting). Sibling imports use explicit `.ts` extensions.
- Zero LLM tools, zero prompt tokens. `tool_result` only: prefixes `read` output with absolute line numbers (`12│ ...`) and appends a one-line `[status]` footer once per turn (turn, context usage, cumulative tokens/cost, elapsed).
- Skips image reads and continuation notices; updates `structuredContent` when replacing `read` text.

## Testing

- Automated: `npm run check` (types) and `npm run test` (vitest). Unit tests live in the top-level `tests/` directory and cover the pure logic of all seven extensions: ui-changes (metrics, tool-format, tool-preview, text, chips), guard (rules/shell screening, loop detection), lsp-diag (config, resolve, nav, frame, failures, async, buffer-queue), delegate (config, semaphore, prompt, events), orchestrator (config, prompt, events, IPC, manager state machine, fake-child end-to-end), prompt-calibration (config, docs toggle, profiles, profiles file I/O), and awareness (status line, line-numbered reads).
- When refactoring, prefer extracting pure functions (formatters, parsers) into importable modules so vitest can cover them without Pi or TUI.
- Everything TUI-facing is manual-verify only; say so in the commit message rather than claiming automated coverage.

## Git

- Default branch `main`. Commit messages: imperative, scoped (`ui-changes: ...`, `guard: ...`).
- Pre-commit hook runs `npm run check`; bypass only with justification.