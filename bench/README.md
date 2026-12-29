# Benchmarks — status

Reviewed 2026-12-29. Results under `bench/**/results*` are gitignored and
local-only; only the definitions below are tracked.

## Keep (discriminating)

- `bench/ladder/ladder-hard.json` — L4–L6 ceiling ladder. Still fails at
  `low`/`medium`/`xhigh` on concrete spec details.
- `bench/orchestrator` suites `bugfix` and `long-session` — hidden tests
  still fail for both arms; exercise audit, question-bubbling, and
  context recycling. Default suite is now `bugfix`.

## Demoted (smoke / cost-only, frozen)

- `bench/ladder/ladder.json`, `ladder-effort.json`, `ladder-lsp.json`,
  `ladder-lsp-nav.json` — pass rates are saturated (mostly 100% at
  `high`, near-saturated at `low`). Keep as regression smoke and for
  cost / extension-vs-base deltas, not as pass/fail comparisons.
- `bench/probe/BASELINE.md` and `CEILING.md` — historical qwen4/high
  snapshots; do not rerun as targets.

## Retired (removed)

- `bench/ladder/ladder-extended.json` — 3 rungs, all passed 1/1 at `low`.
- Orchestrator suites `notes` and `beefy` — single-seed, all hidden
  tests passed; superseded by `bugfix`/`long-session`.
- Orchestrator `review` is retained as an unscored qualitative smoke
  only (grading harness dropped).

## Retention policy

Pruned 2026-12-29. Kept only the canonical `results-hard-3seed-glimmer-low`
run referenced by `bench/ladder/REPORT-hard.md`, plus the latest
`bugfix`/`long-session` run per arm/seed and the latest `review`
orchestrator run. All other result directories (duplicate seeds, old
config/persona/guidelines experiments, 1-seed screens) were deleted.
New runs should keep only the latest run per suite/arm/seed.
