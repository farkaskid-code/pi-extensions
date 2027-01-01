# pi-extensions

Personal [Pi](https://pi.dev) coding-agent extensions, developed here and installed into Pi from this repo.

## Extensions

| Package | What it does |
|---|---|
| `extensions/ui-changes` | Compact OpenCode-style TUI panel: activity divider, prompt, status row, compact tool rows, session metrics |
| `extensions/guard` | Lightweight bash mistake guard (hard blocks / confirm) and stuck-loop detection |
| `extensions/lsp-diag` | Runs language servers after write/edit tool calls; appends diagnostics to tool results. Second toggleable extension adds an `lsp` navigation tool (outline, definition, references, hover) sharing the same server pool |
| `extensions/orchestrator` | Work orchestrator mode: user-facing orchestrator delegates to headless subagents with question bubbling and optional serial mode |
| `extensions/prompt-calibration` | Prompt calibration: model-specific guidelines + thinking-level profiles and a toggle for the built-in Pi docs section (off by default) |
| `extensions/awareness` | Model awareness: per-turn status footer (turn, context, tokens, elapsed) and line-numbered `read` output |
| `extensions/telegram` | Owner-only Telegram bridge: long polling of private chats, text prompts, replies flushed on `agent_end`, and `/status`; config via `~/.pi/agent/telegram.json` or `PI_TELEGRAM_*` env overrides |

## Layout

```
pi-extensions/
├── package.json          # root manifest: pi.extensions shims + dev tooling (no runtime deps)
├── tsconfig.json         # type-check config (no emit — Pi loads .ts via jiti)
├── extensions/<name>.ts  # one-line re-export shims (root-package entrypoints)
└── extensions/<name>/
    ├── package.json      # Pi package manifest (pi.extensions -> src/index.ts)
    ├── CHANGELOG.md      # shown by Pi on package updates
    └── src/
        ├── index.ts      # wiring only: event handlers, factory, load-time patches
        ├── lib/          # pure logic (no Pi side effects on import)
        ├── components/   # TUI components
        ├── patches/      # prototype monkey-patches (idempotent, __owner-guarded)
        └── ui-state.ts   # shared state types
```

The tree above is representative, not universal: not every package has `components/`, `patches/`, or `ui-state.ts` (only `ui-changes` does). Every package does have `package.json`, `CHANGELOG.md`, and `src/index.ts` plus pure logic in `src/lib/`.

## Development loop

Pi loads extensions from source via jiti — **there is no build step and no copy step**. Edit source, then `/reload` in a running Pi session.

```bash
npm install          # once (devDeps only)
npm run check        # tsc --noEmit — run before committing
npm run test         # vitest unit tests over the extracted pure logic
pi -e ./extensions/ui-changes    # try one extension without installing
```

## Installation

Preferred: install this repo once as a single package. The root `pi.extensions` manifest exposes eight entrypoints (`awareness.ts`, `guard.ts`, `lsp-diag.ts`, `lsp-nav.ts`, `orchestrator.ts`, `prompt-calibration.ts`, `telegram.ts`, `ui-changes.ts`) directly under `extensions/`, so `pi config` shows them as one group with clean filenames:

```bash
pi install .
```

Alternatively, each extension subpackage still installs standalone (its own `extensions/<name>/package.json` is untouched):

```bash
pi install ./extensions/ui-changes
pi install ./extensions/awareness
pi install ./extensions/guard
pi install ./extensions/lsp-diag
pi install ./extensions/orchestrator
pi install ./extensions/prompt-calibration
pi install ./extensions/telegram
```

Manage with `pi list`, `pi remove <source>`, `pi config` (enable/disable per resource).

## Conventions

- Each `extensions/<name>/package.json` carries the Pi manifest; host packages (`@earendil-works/*`, `typebox`) are `peerDependencies` with `"*"` — never `dependencies`.
- No bundler, no `dist/`. Source is the artifact.
- Bump `version` + add a `CHANGELOG.md` entry in the same commit as any behavior change (Pi surfaces changelogs on update).
- Run `npm run check` before committing (a git pre-commit hook enforces this).
- Keep `src/index.ts` wiring-only; pure logic lives in `src/lib/` and must stay importable without Pi side effects (no prototype patches or env reads at module top level beyond documented constants). Sibling imports carry explicit `.ts` extensions (jiti + Pi example convention).

Built and tested against Pi 1.10.0.