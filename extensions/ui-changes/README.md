# pi-ui-changes

Compact OpenCode-style TUI panel for Pi.

## Install

```bash
pi install ./extensions/ui-changes
```

## How it works

- TUI-only: replaces the built-in editor and footer with a panel showing an activity divider, the prompt, and a status row (model/project on the left, session stats on the right), and renders built-in tool calls as compact muted rows with a short dim preview. Clicking a row still expands the full output.
- Folds in session metrics (busy time, compaction count, git-dirty state) and patches `Theme` and the assistant-message component for background overrides and thinking labels. The patches are idempotent, so `/reload` is safe.
- Registers no LLM tools; it registers a tool renderer and event hooks (session, turn, message, tool execution, UI prompt, and shutdown).

No configuration file, slash commands, or LLM tools. Debug logging is opt-in: set `PI_UI_CHANGES_DEBUG` to a file path (or `1` for a file in the temp directory) to record errors the extension swallows. There is no build step: Pi loads `src/index.ts` directly via jiti.
