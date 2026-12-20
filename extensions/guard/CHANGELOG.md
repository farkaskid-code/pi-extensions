# Changelog

## 0.4.0 - 2026-12-20

Removed bash output compaction. Pi already bounds bash output (last 2000 lines / 50 KB, full output saved to a temp file), so guard's extra compaction layer was redundant for correctness and added disk writes plus hidden middle context.

- Deleted `src/lib/output.ts` and its tests; moved `stripAnsi`/`isSignalLine` into `loop.ts` for error fingerprints.
- `tool_result` now only appends stuck-loop nudges (still preserving `structuredContent`).
- Removed output-compaction limits from `limits.ts`.
- Loop detection improvements: removed the stale `errorStreak` map (`same_error_repeat` now uses the current window count), `read_repeat` only counts consecutive reads (reset by any non-read tool result), fingerprints normalize line/column locations, hex addresses, PIDs, and ports, nudges include the concrete error/path, and tracker maps are capped at 200 keys.
- Heredoc handling: bodies fed to a shell (directly or through a pipe) are still screened; delimiter detection ignores arithmetic shifts and comments, and supports hyphenated delimiters.

## 0.3.0 - 2026-12-20

Simplified guard into a lightweight obvious-mistake check instead of an adversarial security filter.

- Removed redirect-provenance tokenizer (`tokenizeRich`), wrapper arg-flag edge-case handling, and the adversarial redirect regression suite.
- `shell.ts` now uses a simple quote-aware tokenizer/segment splitter with basic redirect stripping, common wrapper unwrapping, and heredoc-body skipping.
- Kept the same Tier 1 hard blocks and Tier 2 confirmations, with positional matching and `/tmp/...` recursive-delete auto-allow.
- Fixed `chmod 644 777` false positive by checking the mode positional argument.
- Preserved `structuredContent` when `tool_result` replaces content (bash compaction / loop nudges).
- Guarded the allow-path UI notification against stale UI contexts.
- Threat model updated: best-effort obvious-mistake guard, not a security boundary; unusual shell syntax may bypass it.

## 0.2.2 - 2026-12-15

Fixed further redirect-screening bypasses found in review of the 0.2.1 fix:

- **Rich-token tokenizer (`tokenizeRich`):** tokens now carry quote/redirect provenance, so quoted redirect-like words (`"<"`, `">y"`) are arguments and never eaten as redirects with their following word (`rm -rf /tmp/x "<" /etc` no longer degrades to temp cleanup). `tokenize()` keeps its `string[]` signature.
- **Dup input redirects:** `splitSegments` no longer splits `0<&0` / `<&0` on the `&` (only `>`-adjacent `&` was handled before).
- **Heredocs/herestrings:** `<<`, `<<-`, `<<<` consume their delimiter word, so the delimiter no longer vacates the command-head position (`<<< foo sudo reboot`).
- **Noclobber `>|`:** `splitSegments` no longer splits on the `|` after an unquoted `>`; `tokenizeRich` consumes `>|out` as one redirect token.
- **Glued redirects:** an unquoted redirect operator after a non-fd word flushes that word first (`sudo>/dev/null reboot` now screens `sudo reboot` instead of `null reboot`).
- Removed the unreachable `>&` branch and made `tokenize("2>/dev/null")` return a single glued token, matching its documented behavior.
- Tests: Tier 1/Tier 2 redirect assertions are now exact (`block` vs `confirm`) so a regression cannot silently downgrade a hard block; tokenizer provenance unit tests added (310 total).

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