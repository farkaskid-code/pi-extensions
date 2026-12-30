# Changelog

## 0.1.1 - 2026-12-30

- Fixed `formatTokens` rounding edge: 999,999 no longer renders as `1000.0k` (now `999.9k`; same cap applied at the `M` boundary).

## 0.1.0 - 2026-12-19

Initial release.

- Appends a one-line `[status]` footer once per turn to tool results (including error results): turn number, context usage, cumulative input/output tokens (with cached count), cost when non-zero, and elapsed time.
- Prefixes `read` tool output lines with absolute line numbers (`12│ ...`), skipping image reads and only the read tool's own continuation notices (ordinary bracketed lines like `[dependencies]` stay numbered).
- Registers zero LLM tools and adds nothing to the system prompt.
