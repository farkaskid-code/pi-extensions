# pi-lsp-diag

Language-server diagnostics after edits, plus semantic navigation via LSP.

## Install

```bash
pi install ./extensions/lsp-diag
```

This installs two independently toggleable entrypoints: `src/index.ts` (diagnostics) and `src/nav.ts` (the `lsp` tool).

## How it works

- **Diagnostics** (`src/index.ts`): after a successful `write` or `edit`, runs the appropriate language server over stdio and appends concise diagnostics (errors only) to the tool result; late diagnostics are delivered as a steer in the current agent loop. Registers zero LLM tools. Servers are lazily spawned and shared with the navigation extension in one process pool (`src/pool.ts`), evicted with backoff and closed after five minutes idle.
- **Navigation** (`src/nav.ts`): one `lsp` tool with `outline`, `definition`, `references`, and `hover` actions, using the same server pool.

Built-in servers are selected by file type and project markers: Deno (`deno lsp`), TypeScript (`tsc --lsp`, `typescript-language-server`), Python (`basedpyright`/`pyright`), Go (`gopls`), and Rust (`rust-analyzer`). Servers can be overridden or added with `~/.pi/agent/lsp.json`; trusted projects may use `<root>/.pi/lsp.json`.

No slash commands and no environment-variable overrides. There is no build step: Pi loads the extension sources directly via jiti.
