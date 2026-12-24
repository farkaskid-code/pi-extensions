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

| Task | Pass | Prompt mean | Out mean | Reason mean | Turns mean | Wall mean |
|---|---:|---:|---:|---:|---:|---:|
| hard-json5-parser | 2/3 | 21,283 | 3,517 | 900 | 5.3 | 78.7s |
| reasoning-assignment-2 | 3/3 | 14,537 | 372 | 28 | 3.7 | 14.6s |
| hard-interpreter-2 | 2/3 | 84,961 | 7,026 | 1,503 | 11.7 | 151.1s |
| reasoning-route-plan-3 | 3/3 | 17,725 | 754 | 92 | 3.7 | 22.4s |
| hard-ts-types-3 | 2/3 | 51,687 | 3,850 | 1,885 | 10.3 | 91.4s |
| reasoning-ceiling-3 | 2/3 | 13,024 | 1,504 | 592 | 4.7 | 34.2s |
| **Total** | **14/18 (77.8%)** | **203,218** | **17,024** | **5,000** | **39.3** | **392.4s** |

Failures:
- `hard-interpreter-2` s1: `unexpected character: ,` — tokenizer omitted `,` for function parameters/arguments.
- `hard-json5-parser` s2: `Unexpected character at position 0` on `Infinity`.
- `hard-ts-types-3` s1: `Cannot assign to 'a' because it is a read-only property` — `DeepMutable` did not recurse into nested objects.
- `reasoning-ceiling-3` s3: wrote `1` instead of the computed tiling count.

This gives a useful ceiling: `low` thinking passes the medium rungs consistently but misses concrete spec details on the harder ones, while `xhigh` does not automatically fix them and can hit timeouts.
