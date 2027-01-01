# pi-awareness

Per-turn status footer and line-numbered `read` output for the model.

## Install

```bash
pi install ./extensions/awareness
```

## How it works

- Zero LLM tools and no system-prompt additions. It only hooks `tool_result`.
- For `read` results, prefixes each line with its absolute line number (`12│ ...`), so the model does not have to count lines or shell out to `nl`/`grep -n`. Image reads are skipped.
- At most once per turn, appends a one-line `[status]` footer with the turn number, context usage, cumulative input/output tokens (including cached reads), cost when ≥ $0.01, and elapsed time.

No configuration, environment variables, or slash commands. There is no build step: Pi loads `src/index.ts` directly via jiti.
