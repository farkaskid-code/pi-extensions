# Changelog

## 0.14.0

- Live `delegate` status while a worker is running now uses the accent color (`3 tools · 12.0s`, sourced from `details.elapsedMs`), instead of dim, so elapsed time is shown in the right-hand header status rather than the progress line. `queued` stays dim; completed/error/warning statuses are unchanged.

## 0.13.0

- `delegate` progress lines no longer repeat the tool count (already in the status row), and the expanded `now:` line shows only the current activity, since `worker:` already carries the model and profile.

## 0.12.0

- `delegate` expanded brief now shows the human-readable model name and profile (`worker: Qwen 4 · quick`), and the live progress line keeps the model/profile prefix (`Qwen 4 · quick, 12s · 3 tools: bash`) instead of only the activity.

## 0.11.0

- Expanded `collect`/`reply`/`stop` results now append the stats line after the preview, so results over the 200-line expanded cap still show it at the bottom instead of dropping it.

## 0.10.0

- Expanded tool output uses full terminal width (`reserve = 0`), keeps blank lines, and separates the command/brief from the output with a blank line (bash) or a `───` rule (delegate, like `read`). Content stays in `toolOutput`; error bodies are fully red. Collapsed previews are unchanged.

## 0.9.0

- The expanded stats line now includes compaction information when a run compacted: `compacted ×1 · 45k → 12k` (count, plus the last compaction's before/after token sizes when known).

## 0.8.0

- When `details.contextWindow` is known, the expanded stats line shows context usage as a percentage (`35% ctx`) instead of the raw token count; the raw form remains the fallback.

## 0.7.0

- The expanded stats line now includes the run's current context size (`12k ctx`), sourced from `details.contextTokens`.

## 0.6.0

- Orchestrator tool statuses now include the run's tool-call count (`3 tools · 12s`, `✓ 3 tools · 1m5s`) and fall back to `details.elapsedMs` when no duration is supplied.
- Expanded `collect`/`reply`/`stop` results show the same turns/tokens stats line as `delegate`.

## 0.5.0

- Delegate expanded views (running and finished) now show a stats line with turns and token counts (input/output/reasoning), sourced from the delegate/orchestrator progress and result details. Elapsed time and tool count stay in the right-hand status only.

## 0.4.0

- Compact rendering for orchestrator tools: `collect`/`reply`/`stop` headers show the runId, `ask`/`ask_user` show the question's first line, `list` is bare. Statuses are status-aware instead of generic `✓`: partial shows elapsed only, `question`/`needs_answer` warn, `failed`/`timeout`/`error` are errors, `completed`/`answered` check, and `list` shows the run count. Orchestrator `delegate` results (identified by `runId` details) strip the `[run: …]` meta header and surface touched files from the text; question results drop the `[run … · status=…]` header line.

## 0.3.0 - 2026-12-26

- Status row shows the active calibration profile inline after the model name
  (`Model · profile › project`) in accent color and hides `(level)` while a
  profile is active. The `calibration` status is excluded from the right-side
  status segments.
- Shift+Tab (`app.thinking.cycle`) cycles calibration profiles when the current
  model has profiles; otherwise it falls back to Pi's stock thinking-level
  cycle.

## 0.2.0

- Compact rendering for `delegate` tool rows: header shows the task's first line and concise right status (`9 tools · 1m15s`, `✓ 5 tools · 43.9s`, or colored `error`/`timeout`/`offline`/`aborted`/`depth_limit`); collapsed output shows live worker activity + touched files while running and touched files + summary when done; expanded view (`ctrl+o`) works both while running and once finished, showing full-width worker/task/files/verify brief plus live status or full summary.
- Compact rendering for `lsp` tool rows: headers show `action`, path, and optional symbol (e.g. `lsp outline loop.ts`, `lsp references failures.ts · reset`).
- Internal refactor only; no behavior change. Split the ~1950-line `src/index.ts` into modules: `lib/` (debug, text, metrics, tool-format, tool-preview, tool-render, chips), `components/` (compact-row, ui-editor), `patches/` (theme-bg, thinking-label, owner), and `ui-state.ts`. `src/index.ts` is now wiring only.

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/ui-changes.ts`).

- Compact OpenCode-style panel: top activity divider, prompt, status row with model › project and session stats.
- Built-in tool calls rendered as compact muted rows with right-aligned status and dim output preview.
- Session metrics (tokens, cache hits, context usage, compactions) folded into the status row.
- Debug logging via `PI_UI_CHANGES_DEBUG` (file path, or `1` for `~tmp/pi-ui-changes.log`).