# Changelog

## 0.1.0

Initial import into the pi-extensions repo (moved from `~/.pi/agent/extensions/lsp-diag.ts`).

- After successful write/edit, runs the language server over stdio for the modified file and appends concise diagnostics to the tool result.
- Lazily spawns and reuses one stdio LSP client per (server, projectRoot); clients evicted with exponential backoff, closed after 5 minutes idle.
- Project-local binaries/config only used in trusted projects.
- Cold starts and slow diagnostics finish in the background; registers zero LLM tools.