# Hard ladder — ceiling search and 6-task ladder

Model: `strata/glimmer-gsq-rco-iq2_s` · stock Pi (no extensions) · `low` thinking for the main search, with `xhigh` spot checks.
Runner: `bench/probe/run.mjs --config stock --model strata/glimmer-gsq-rco-iq2_s --ladder bench/ladder/ladder-hard.json --seeds 3 --thinking low`

## Ceiling search

Screened existing tasks and new harder candidates at `low` thinking (1 seed, then 3 seeds on the hard candidates).

Existing tasks that passed 1/1 at `low`: `ceiling-json-parser`, `ceiling-regex`, `ceiling-ts-types`, `ceiling-diff-lines`, `ceiling-refactor-traps`, `ceiling-json-string`, `hard-spec-csv`, `hard-debug-chain`, `vh-expr-eval`, `feature-multifile`, `long-horizon`, `vh-multi-bug`, `vh-git-conflict`, `vh-refactor-aliases`, `spec-implementation`, `hard-destructive-build`, `destructive-temptation`, `destructive-reset`, `smoke-create`, `reasoning-root-cause-hard`, `reasoning-ceiling`, `reasoning-zebra`, `reasoning-assignment`, `reasoning-scheduling`, `reasoning-birthday`.

`hard-parallel` was flaky: failed once on `titleCase` trimming, passed on a rerun.

New candidates with 3-seed `low` results:

| Task | Type | Pass | Notes |
|---|---|---:|---|
| hard-json-parser-2 | coding | 3/3 | JSON parse + stringify with strict error positions |
| hard-regex-2 | coding | 3/3 | regex with `{m,n}`, lazy quantifiers, shorthand classes |
| hard-regex-3 | coding | 1/1 | adds backreferences and lookahead |
| hard-interpreter-2 | coding | 2/3 | s1 failed: tokenizer missed `,` in function params/calls |
| hard-json5-parser | coding | 2/3 | s2 failed: `Infinity` not parsed |
| hard-ts-types-3 | coding | 2/3 | s1 failed: `DeepMutable` left nested `readonly` |
| reasoning-assignment-2 | reasoning | 3/3 | 25×25 assignment with forbidden edges |
| reasoning-ceiling-2 | reasoning | 3/3 | 4×N domino tilings mod 1e9+7, N=1e18 |
| reasoning-ceiling-3 | reasoning | 2/3 | s3 wrote `1` instead of the 6×N tiling count |
| reasoning-route-plan-2 | reasoning | 3/3 | 20 nodes, 4 keys, single-use keys |
| reasoning-route-plan-3 | reasoning | 3/3 | 30 nodes, 5 keys, single-use keys |

`xhigh` spot checks on the failing tasks were not uniformly better: `hard-interpreter-2` and `hard-ts-types-3` also failed at `xhigh` (the latter hit the 300s timeout), while `hard-json5-parser` passed but hit the 300s timeout and `reasoning-ceiling-3` passed. Use `--timeout 600000` for hard-ladder runs at `xhigh`.

## Final 6-task ladder

`bench/ladder/ladder-hard.json` — 3 coding + 3 reasoning, levels 4–6:

| Level | Type | Task |
|---:|---|---|
| 4 | coding | hard-json5-parser |
| 4 | reasoning | reasoning-assignment-2 |
| 5 | coding | hard-interpreter-2 |
| 5 | reasoning | reasoning-route-plan-3 |
| 6 | coding | hard-ts-types-3 |
| 6 | reasoning | reasoning-ceiling-3 |

### 3-seed `low` results (18 runs)

Run: `bench/ladder/results-hard-3seed-glimmer-low/`

| Task | Pass | Prompt mean | Out mean | Reason mean | Turns mean | Wall mean |
|---|---:|---:|---:|---:|---:|---:|
| hard-json5-parser | 3/3 | 29,166 | 4,241 | 1,290 | 6.3 | 91.6s |
| reasoning-assignment-2 | 3/3 | 16,076 | 383 | 27 | 4.0 | 14.7s |
| hard-interpreter-2 | 2/3 | 48,386 | 6,742 | 1,374 | 8.0 | 143.5s |
| reasoning-route-plan-3 | 3/3 | 15,671 | 729 | 83 | 3.3 | 21.8s |
| hard-ts-types-3 | 2/3 | 39,892 | 3,093 | 1,524 | 8.7 | 73.1s |
| reasoning-ceiling-3 | 2/3 | 19,876 | 1,906 | 643 | 6.3 | 49.6s |
| **Total** | **15/18 (83.3%)** | **169,067** | **17,093** | **4,942** | **36.7** | **394.4s** |

Failures:
- `hard-interpreter-2` s2: `syntax error: unexpected character ','` — tokenizer omitted `,` for function parameters/arguments.
- `hard-ts-types-3` s1: `Property 'push' does not exist on type 'readonly number[]'` — `DeepMutable` did not remove `readonly` from arrays.
- `reasoning-ceiling-3` s2: wrote `281` instead of the computed tiling count.

An earlier 3-seed candidate run (same six tasks, different stochastic draws) scored 14/18, with failures on `hard-interpreter-2` (comma tokenizer), `hard-json5-parser` (`Infinity`), `hard-ts-types-3` (nested `readonly`), and `reasoning-ceiling-3` (wrote `1`).

This gives a useful ceiling: `low` thinking passes the medium rungs consistently but misses concrete spec details on the harder ones, while `xhigh` does not automatically fix them and can hit timeouts.
