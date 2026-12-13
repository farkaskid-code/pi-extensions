# Changelog

## 0.2.0

- Added a second, independently toggleable extension (`src/nav.ts`) exposing one `lsp` tool: file symbol outline, go-to-definition, find-references, and hover type info.
- Extracted the language-server process pool into `src/pool.ts`, shared by both extensions via a `globalThis` anchor; the pool tears its processes down only when the last extension releases it.
- Client advertises `documentSymbol`, `definition`, `references`, and `hover` capabilities and tracks synced document text to skip redundant `didChange` calls.
- Diagnostics behavior (`src/index.ts`) is unchanged.

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/lsp-diag.ts`).

- After successful write/edit, runs the language server over stdio for the modified file and appends concise diagnostics to the tool result.
- Lazily spawns and reuses one stdio LSP client per (server, projectRoot); clients evicted with exponential backoff, closed after 5 minutes idle.
- Project-local binaries/config only used in trusted projects.
- Cold starts and slow diagnostics finish in the background; registers zero LLM tools.