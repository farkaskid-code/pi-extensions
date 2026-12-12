# Changelog

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/ui-changes.ts`).

- Compact OpenCode-style panel: top activity divider, prompt, status row with model › project and session stats.
- Built-in tool calls rendered as compact muted rows with right-aligned status and dim output preview.
- Session metrics (tokens, cache hits, context usage, compactions) folded into the status row.
- Debug logging via `PI_UI_CHANGES_DEBUG` (file path, or `1` for `~tmp/pi-ui-changes.log`).