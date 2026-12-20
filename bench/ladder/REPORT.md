# Ladder comparison — stock Pi vs AGENTS.md variants (5 seeds)

Model: `strata/qwen4-35b-a3b-gsq-rco-iq3_xxs` · thinking `high` · **5 seeds per cell**
Harness: Pi 1.10.0, no extensions, `--no-session --offline --no-mcp --approve --mode json`
Ladder: `bench/ladder/ladder.json` (9 high-signal rungs, coding + reasoning, L0 → L5)
Runner: `bench/probe/run.mjs --config <config> --ladder bench/ladder/ladder.json --seeds 5`
Report: `bench/ladder/report.mjs` · raw results in `bench/ladder/results-3way-5seed/`

Configs:
- `stock`: no AGENTS.md
- `agents`: current global `~/.pi/agent/AGENTS.md`
- `agents-edit`: first suggested edit (`AGENTS.suggested.md`)
- `agents-calibration`: calibration-only (`AGENTS.calibration.md`)
- `agents-calibration-light`: lighter calibration (`AGENTS.calibration-light.md`)

## Pass rate (5 seeds, 45 runs per config)

| Config | Pass | Failing rungs |
|---|---|---|
| **agents (current)** | **43/45 (95.6%)** | `hard-spec-csv` 3/5 |
| agents-edit | 42/45 (93.3%) | `hard-spec-csv` 4/5, `reasoning-root-cause-hard` 4/5, `ceiling-json-parser` 4/5 |
| stock | 41/45 (91.1%) | `hard-spec-csv` 2/5, `ceiling-json-parser` 4/5 |
| agents-calibration-light | 41/45 (91.1%) | `hard-spec-csv` 4/5, `reasoning-root-cause-hard` 4/5, `ceiling-json-parser` 3/5 |
| agents-calibration (heavy) | 40/45 (88.9%) | `hard-spec-csv` 3/5, `ceiling-json-parser` 2/5 |

Per-rung differences:

| Task | stock | agents | agents-edit | heavy calib | light calib |
|---|---|---|---|---|---|
| hard-spec-csv | 2/5 | 3/5 | 4/5 | 3/5 | 4/5 |
| reasoning-root-cause-hard | 5/5 | 5/5 | 4/5 | 5/5 | 4/5 |
| ceiling-json-parser | 4/5 | 5/5 | 4/5 | 2/5 | 3/5 |
| all other 6 rungs | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 |

## Cost (per-seed totals, 5 seeds)

| Config | Prompt mean (median) | Output mean (median) | Turns mean (median) | Wall mean (median) |
|---|---|---|---|---|
| stock | 228,884 (223,997) | 22,902 (25,650) | 58 (54) | 325.0s (343.5s) |
| **agents** | 217,518 (173,462) | 22,783 (18,387) | 53 (53) | 316.9s (270.8s) |
| agents-edit | 227,191 (243,232) | 24,404 (26,515) | 53 (52) | 348.9s (365.4s) |
| heavy calib | 229,823 (210,646) | 20,902 (19,834) | 56 (54) | 298.6s (276.6s) |
| light calib | 241,872 (**163,061**) | 21,891 (**17,173**) | 54 (**49**) | 320.8s (**265.8s**) |

The light calibration has the lowest medians across all four metrics, but the highest
mean prompt because of two `ceiling-json-parser` outliers (266,870 and 200,199 prompt).

## Per-rung prompt medians

| Task | stock | agents | agents-edit | heavy calib | light calib |
|---|---|---|---|---|---|
| bugfix-test | 14,897 | 16,371 | 16,547 | 14,613 | 16,313 |
| reasoning-bat-ball | 3,538 | 3,879 | 3,977 | 3,877 | 3,745 |
| hard-debug-chain | 19,927 | 20,633 | 19,883 | 22,220 | 16,269 |
| vh-expr-eval | 17,750 | 21,598 | 19,785 | 20,252 | 17,962 |
| reasoning-houses4 | 4,805 | 4,693 | 4,986 | 7,056 | 5,338 |
| hard-spec-csv | 18,672 | 23,729 | 23,283 | 27,400 | 31,887 |
| reasoning-root-cause-hard | 18,291 | 16,704 | 15,979 | 13,197 | 11,839 |
| ceiling-json-parser | 79,508 | 62,559 | 80,272 | 107,522 | 116,656 |
| reasoning-ceiling | 17,938 | 13,346 | 16,055 | 13,686 | 21,862 |

## Thinking / behaviour

- **Current `agents` is the most concise on the expensive rungs** (`ceiling-json-parser`
  18,063 thinking chars vs 20,440 stock / 23,975 edit; `reasoning-ceiling` 4,986 vs
  5,260 / 7,451) and has the lowest median prompt/wall.
- **The edit's verification counterbalance helped `hard-spec-csv`** (4/5 vs 3/5 agents,
  2/5 stock) but cost more overall and regressed on `reasoning-root-cause-hard` and
  `ceiling-json-parser`.
- **Heavy calibration** was the most concise on output tokens and wall mean, but lost
  `ceiling-json-parser` (2/5) — it under-invested in the spec's error-position semantics.
- **Light calibration** was the most concise on easy/medium tasks and best on
  `hard-spec-csv` (4/5), but had high variance on `ceiling-json-parser` (3/5, 4.4 tool
  errors) and an off-by-one on `reasoning-root-cause-hard` (4/5).
- **Stock** was the weakest on pass rate, mainly `hard-spec-csv` (2/5) and
  `ceiling-json-parser` (4/5), and more expensive than agents on median prompt/wall.

## Bottom line

The **current global `AGENTS.md` is the best overall**: highest pass rate (43/45),
lowest median prompt (173k) and median wall (271s), and lower variance than the
calibration variants. The light calibration is the cheapest on medians but has higher
variance and a lower pass rate; the edit is second on pass but more expensive; stock is
the weakest on pass.

## Caveats

- 5 seeds is still a small sample; the 2–3 run pass differences are within noise.
- Aggregate means are dominated by `ceiling-json-parser` outliers; use medians and
  per-seed spread.
- Cost is measured in tokens and wall time; the local model has no monetary cost.
