# Changelog

## Unreleased

- Internal refactor only; no behavior change. Split the ~1950-line `src/index.ts` into modules: `lib/` (debug, text, metrics, tool-format, tool-preview, tool-render, chips), `components/` (compact-row, ui-editor), `patches/` (theme-bg, thinking-label, owner), and `ui-state.ts`. `src/index.ts` is now wiring only.

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/ui-changes.ts`).

- Compact OpenCode-style panel: top activity divider, prompt, status row with model › project and session stats.
- Built-in tool calls rendered as compact muted rows with right-aligned status and dim output preview.
- Session metrics (tokens, cache hits, context usage, compactions) folded into the status row.
- Debug logging via `PI_UI_CHANGES_DEBUG` (file path, or `1` for `~tmp/pi-ui-changes.log`).