# Changelog

## 0.2.4 - 2026-12-30

- `deliver` now only clears `pool.failures` when a diagnostic block actually exists, not on empty/warning-only deliveries.
- `supportsTscLsp` probe cache now expires after `BINARY_CACHE_TTL_MS` (60s) so a tsc upgrade mid-session is re-probed.
- `LspClient.initialize` only records `rootUri`/`rootPath` after a successful initialize, so a failed attempt no longer leaves stale roots.

## 0.2.3

- Pre-warm the language server in the background on the first `read` of a matching source file so it is initialized before the first `write`/`edit`.
- Raised the warm inline diagnostic wait budget (`INLINE_DIAG_BUDGET_MS = 1500ms`) so diagnostics land inline inside `write`/`edit` tool results instead of firing late steer messages.
- Dropped stale late steers when the file has been edited again or when the model already ran a CLI type checker (`tsc`, `basedpyright`, etc.) via `bash` while background diagnostics were in flight.
- Report errors only (`errorsOnly: true`) in `lsp-diag` to avoid warning-only churn (e.g. `basedpyright` stylistic warnings).

## 0.2.2

- `lsp` navigation tool (`src/nav.ts`) now explicitly rejects directory paths and missing files with actionable messages instead of falling through to `"No LSP server available"`.
- `resolveSymbolPosition` (`src/lib/nav.ts`) now supports qualified `Container.member` symbols (e.g. `HtmlRenderer.render`, both on declarations inside a class/interface/namespace and on verbatim call sites like `html.render`, pointing LSP at the member identifier).
- Tightened `lsp` tool prompt guidelines and parameter docs so models trust returned `file:line` / hover results without redundant file reads.

## 0.2.1

- Removed `"package.json"` from `rootMarkers` of the `tsc` and `typescript` rules. Subpackage `package.json` files without a `tsconfig.json` were trapping `typescript-language-server` in single-file inferred projects and breaking cross-file references. The pool already falls back to `.pi/lsp.json`, `.git`, and cwd.
- Disabled `typescript-language-server`'s partialSemantic syntax server via `initializationOptions: { tsserver: { useSyntaxServer: "never" } }`. Without it, v6 routes initial hover/references requests to a partialSemantic server backed by an inferred single-file project, which answers `any` for cross-file types and misses cross-file references.
- Fixed declaration tie-breaking in `resolveSymbolPosition`: `isDeclarationLine` now verifies the symbol is the identifier being declared (after a keyword, or method-style with `:` / `{` body), not just any line containing `const`/`function`. `const cfg = resolveOpts(opts)` no longer counts as a declaration of `resolveOpts`. Regex special characters in the symbol are escaped.
- Capped `formatOutline` hierarchical nesting: only top-level symbols (depth 0) and direct children (depth 1) of container kinds (class, iface, enum, mod, ns, struct, obj — SymbolKind 2,3,5,10,11,19,23) are emitted. Function/method/constructor bodies and depth >= 2 are skipped. Truncation counts reflect only eligible structural symbols.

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