# Changelog

## 0.2.1 - 2026-12-15

Fixed a command-screening bypass where shell redirects hid dangerous commands from positional rule matching: `splitSegments` split `2>&1` on the `&`, and redirect tokens (`2>/dev/null`) occupied the command-head position so `sudo`/`rm`/`dd`/`reboot` rules never fired (`2>&1 sudo reboot` was allowed).

- Redirect-aware tokenizer: unquoted redirects (`2>&1`, `>&2`, `&>out`, `2>file`) are consumed as a single token; quoted spans (e.g. `shell -c` payloads) are never mistaken for redirects.
- `splitSegments` no longer splits on `&` inside dup redirects, while background `&` still separates segments.
- Redirect tokens (and bare-operator targets) are stripped before command-head extraction, at every unwrap depth.
- Adversarial regression tests added (`tests/guard-rules.test.ts`); threat-model note added to the module header (best-effort screening, not a sandbox).

## 0.2.0

Refactored pure logic into `src/lib/` (`limits.ts`, `shell.ts`, `rules.ts`, `output.ts`, `loop.ts`) with full unit test coverage, keeping `src/index.ts` wiring-only, and added two zero-tool `tool_result` hooks:

- **Bash output compaction (`src/lib/output.ts`):** oversized bash outputs (>140 lines or >10 KB) are compacted to head + extracted error/signal lines + tail before entering LLM context, while persisting full output to a private temp file (reusing Pi's `fullOutputPath` when already present). Handles both tall logs and wide/minified single-line blobs.
- **Stuck-loop detection (`src/lib/loop.ts`):** tracks repeated failing bash commands, repeated identical bash error fingerprints, repeated failed edits on the same file, and repeated identical file reads within an agent run, appending a concise steering nudge when a loop triggers. Resets on `agent_start`, `session_start`, and `session_shutdown`.

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/guard.ts`).

- Tier 1 hard blocks: destructive deletes of critical paths, mkfs, dd to block devices, shutdown/reboot, fork bombs, curl|shell.
- Tier 2 interactive confirmation: sudo, recursive rm outside /tmp, git destructive ops, chmod 777, kill -9, etc. Fails closed in headless sessions.
- Positional (not substring) matching across shell separators and wrappers; `!` user commands never guarded.