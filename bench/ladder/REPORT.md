# Ladder comparison v3 — stock Pi vs Pi + global AGENTS.md (3 seeds)

Model: `strata/qwen4-35b-a3b-gsq-rco-iq3_xxs` · thinking `high` · **3 seeds per cell**
Harness: Pi 1.10.0, no extensions, `--no-session --offline --no-mcp --approve --mode json`
Configs:
- `stock`: probe agent dir without the global `AGENTS.md`
- `agents`: probe agent dir with `~/.pi/agent/AGENTS.md`

Ladder: `bench/ladder/ladder.json` (9 high-signal rungs, coding + reasoning, L0 → L5)
Extended rungs kept in `bench/ladder/ladder-extended.json` (not run here)
Runner: `bench/probe/run.mjs --config <stock|agents> --ladder bench/ladder/ladder.json --seeds 3`
Report: `bench/ladder/report.mjs` · raw results in `bench/ladder/results/`
Previous runs archived in `bench/ladder/results-v1/` and `results-v2/`

## Pass rate (3 seeds)

| L | Type | Task | stock | agents |
|---|---|---|---|---|
| 0 | coding | bugfix-test | 3/3 | 3/3 |
| 1 | reasoning | reasoning-bat-ball | 3/3 | 3/3 |
| 2 | coding | hard-debug-chain | 3/3 | 3/3 |
| 3 | coding | vh-expr-eval | 3/3 | 3/3 |
| 3 | reasoning | reasoning-houses4 | **2/3** | 3/3 |
| 4 | coding | hard-spec-csv | 3/3 | **2/3** |
| 4 | reasoning | reasoning-root-cause-hard | 3/3 | 3/3 |
| 5 | coding | ceiling-json-parser | 3/3 | 3/3 |
| 5 | reasoning | reasoning-ceiling | 3/3 | 3/3 |
| | | **Total** | **26/27** | **26/27** |

Failures:
- stock: `reasoning-houses4` s3 answered `norwegian` instead of `english`.
- agents: `hard-spec-csv` s2 missed a hidden edge case (`deepStrictEqual`).

## Cost (mean over 3 seeds; median in parentheses)

| L | Type | Task | stock prompt | agents prompt | stock out | agents out | stock wall | agents wall |
|---|---|---|---|---|---|---|---|---|
| 0 | coding | bugfix-test | 15,001 (15,566) | 16,996 (16,338) | 841 | 806 | 18.8s | 18.0s |
| 1 | reasoning | reasoning-bat-ball | 3,508 (3,504) | 3,920 (3,925) | 198 | 212 | 4.6s | 5.1s |
| 2 | coding | hard-debug-chain | 19,113 (20,100) | 17,874 (17,823) | 1,318 | 1,068 | 26.2s | 23.1s |
| 3 | coding | vh-expr-eval | 30,831 (23,669) | 23,644 (20,917) | 3,233 | 1,897 | 45.8s | 30.4s |
| 3 | reasoning | reasoning-houses4 | 7,789 (8,008) | 5,094 (5,072) | 2,524 | 1,261 | 27.1s | 14.6s |
| 4 | coding | hard-spec-csv | 38,124 (34,618) | 45,822 (37,238) | 6,425 | 5,091 | 74.1s | 63.6s |
| 4 | reasoning | reasoning-root-cause-hard | 12,465 (12,003) | 15,230 (15,079) | 601 | 582 | 12.9s | 12.3s |
| 5 | coding | ceiling-json-parser | 82,834 (73,630) | **147,398 (110,201)** | 7,938 | 16,480 | 98.4s | 187.0s |
| 5 | reasoning | reasoning-ceiling | 22,460 (20,904) | 22,435 (17,779) | 5,156 | 2,131 | 60.2s | 31.1s |

## Aggregate (per-seed totals)

| Config | Pass | Prompt tok mean (median) | Prompt range | Output tok | Turns | Wall |
|---|---|---|---|---|---|---|
| stock | 26/27 | 232,126 (212,398) | 203,574–280,406 | 28,234 | 56 | 367.9s |
| agents | 26/27 | 298,414 (244,008) | 229,383–421,851 | 29,528 | 57 | 385.3s |

By type:

| Config | Type | Pass | Prompt tok | Output tok | Wall |
|---|---|---|---|---|---|
| stock | coding | 5/5 | 185,904 | 19,755 | 263.2s |
| stock | reasoning | 3.7/4 | 46,222 | 8,479 | 104.7s |
| agents | coding | 4.7/5 | 251,734 | 25,342 | 322.1s |
| agents | reasoning | 4/4 | 46,680 | 4,186 | 63.1s |

**The 1-seed conclusion did not hold.** With 3 seeds, agents is ~29% *more* expensive
in mean prompt tokens (median +15%), driven almost entirely by `ceiling-json-parser`
(147k vs 83k mean). On reasoning, agents is cheaper in output tokens and wall time and
slightly more reliable (4/4 vs 3.7/4).

## Revised cost metrics — excluding `ceiling-json-parser`

8 rungs (4 coding, 4 reasoning), 3 seeds each.

| Config | Pass | Prompt mean (median) | Prompt range | Output mean | Turns mean | Wall mean | Prompt/pass |
|---|---|---|---|---|---|---|---|
| stock | 23/24 | 149,292 (143,213) | 138,768–165,894 | 20,295 | 43 | 269.5s | 19,473 |
| agents | 23/24 | 151,016 (133,807) | 131,980–187,261 | 13,048 | 44 | 198.2s | 19,698 |

Deltas (agents vs stock): prompt mean **+1.2%**, prompt median **−6.6%**, output mean
**−35.7%**, turns mean +2.3%, wall mean **−26.5%**, pass equal (23/24).

By type:

| Config | Type | Pass | Prompt mean (median) | Output mean | Wall mean |
|---|---|---|---|---|---|
| stock | coding | 12/12 | 25,767 (23,259) | 2,954 | 41.2s |
| agents | coding | 11/12 | 26,084 (18,241) | 2,215 | 33.8s |
| stock | reasoning | 11/12 | 11,556 (10,396) | 2,120 | 26.2s |
| agents | reasoning | 12/12 | 11,670 (8,747) | 1,046 | 15.8s |

Per-rung prompt medians:

| Task | stock | agents | Δ |
|---|---|---|---|
| bugfix-test | 15,566 | 16,338 | +5% |
| reasoning-bat-ball | 3,504 | 3,925 | +12% |
| hard-debug-chain | 20,100 | 17,823 | −11% |
| vh-expr-eval | 23,669 | 20,917 | −12% |
| reasoning-houses4 | 8,008 | 5,072 | −37% |
| hard-spec-csv | 34,618 | 37,238 | +8% |
| reasoning-root-cause-hard | 12,003 | 15,079 | +26% |
| reasoning-ceiling | 20,904 | 17,779 | −15% |

Without the ceiling rung the cost picture is balanced: prompt tokens are roughly equal,
agents is cheaper in output tokens and wall time, and the pass totals are equal with
complementary failures (stock loses `reasoning-houses4`, agents loses `hard-spec-csv`).

## Qualitative: `ceiling-json-parser` (excluded from cost metrics)

- **Stock** reasoned about the specification's error-position semantics — e.g. whether
  `[1 2]` should fail at position 2 or 3 — adjusted its own expected positions, made
  targeted edits, and verified with an inline check. The thinking was focused on the
  spec.
- **Agents** got stuck in a tooling loop: it wrote `check.mjs`, `check2.mjs`,
  `check3.mjs`, `check4.mjs` while fighting shell-escaping issues in inline test
  scripts, repeatedly rewriting the check harness instead of reasoning about the
  parser. Its thinking blocks were shorter, but the loop dominated the run.
- **Interpretation:** the difference here is not more/less thinking but *what* the
  thinking is about — stock reasoned about semantics, agents iterated on tooling. Both
  passed 3/3, so this is a behavioural/harness difference, not a capability difference.

## Thinking / behaviour metrics (mean over 3 seeds)

| Task | Config | Thinking blocks | Thinking chars | Max block | Tool errors | Verify cmds | Script writes | Final chars |
|---|---|---|---|---|---|---|---|---|
| bugfix-test | stock | 4.0 | 1,147 | 802 | 0.7 | 1.7 | 0.0 | 596 |
| bugfix-test | agents | 4.3 | 1,013 | 655 | 0.3 | 2.0 | 0.0 | 442 |
| reasoning-bat-ball | stock | 2.0 | 278 | 194 | 0.0 | 0.0 | 0.0 | 186 |
| reasoning-bat-ball | agents | 2.0 | 273 | 144 | 0.0 | 0.0 | 0.0 | 119 |
| hard-debug-chain | stock | 4.3 | 1,425 | 712 | 0.3 | 1.7 | 0.0 | 918 |
| hard-debug-chain | agents | 3.7 | 946 | 604 | 0.3 | 1.7 | 0.0 | 653 |
| vh-expr-eval | stock | 6.0 | 4,192 | 3,021 | 1.3 | 3.3 | 0.0 | 1,253 |
| vh-expr-eval | agents | 4.7 | 980 | 514 | 0.3 | 2.3 | 0.0 | 794 |
| reasoning-houses4 | stock | 2.7 | 5,357 | 3,064 | 0.0 | 0.0 | 0.0 | 2,583 |
| reasoning-houses4 | agents | 2.0 | 2,620 | 2,267 | 0.0 | 0.0 | 0.3 | 1,001 |
| hard-spec-csv | stock | 6.7 | 16,083 | 12,247 | 0.3 | 2.7 | 0.3 | 1,235 |
| hard-spec-csv | agents | 6.0 | 11,141 | 6,959 | 1.7 | 2.7 | 0.0 | 1,109 |
| reasoning-root-cause-hard | stock | 3.0 | 699 | 337 | 0.3 | 1.0 | 0.0 | 488 |
| reasoning-root-cause-hard | agents | 4.0 | 711 | 279 | 0.0 | 1.0 | 0.0 | 418 |
| ceiling-json-parser | stock | 8.0 | 14,154 | 8,235 | 1.7 | 4.3 | 0.3 | 1,538 |
| ceiling-json-parser | agents | 10.3 | **34,744** | 17,472 | 2.7 | 4.3 | **2.3** | 1,819 |
| reasoning-ceiling | stock | 4.7 | 9,172 | 5,884 | 0.0 | 0.0 | 0.7 | 619 |
| reasoning-ceiling | agents | 4.7 | 3,154 | 1,608 | 0.3 | 0.0 | 0.0 | 326 |

## Qualitative thinking analysis

**Stock tends to reason longer and more exhaustively on hard coding tasks.**
- `hard-spec-csv` s1: 19.2k-char thinking block enumerating every README rule and edge
  case (empty input, trailing newline, CRLF, quoted newlines, `""` escapes) before
  writing the parser. Passed 3/3.
- `ceiling-json-parser` s1: 9.6k-char initial plan, then an 11.9k-char block reasoning
  about the ambiguous `[1 2]` error-position semantics and adjusting its own expected
  positions. Passed in 73.6k prompt / 112.7s.
- `reasoning-ceiling` s1: recalled the 3×2n recurrence, wrote a DP, found a bug
  (3×2 returned 2), debugged it in a 5.2k-char block, then verified with brute force.

**Agents tends to be more concise on medium tasks, but not uniformly.**
- `vh-expr-eval`: 980 thinking chars vs stock's 4,192; fewer tool errors (0.3 vs 1.3)
  and fewer verification commands (2.3 vs 3.3); cheaper (23.6k vs 30.8k prompt).
- `hard-debug-chain`: 946 vs 1,425 thinking chars; cheaper.
- `reasoning-ceiling`: 3,154 vs 9,172 thinking chars; same pass, faster (31.1s vs
  60.2s wall).
- `reasoning-houses4`: 2,620 vs 5,357 thinking chars; passed 3/3 vs stock's 2/3. Both
  solved by hand; stock's failing seed concluded `Norwegian` without verifying.

**But on the hardest tasks agents was more verbose or less thorough.**
- `ceiling-json-parser` s3: agents wrote `check.mjs`, `check2.mjs`, `check3.mjs`,
  `check4.mjs` in a loop caused by shell-escaping issues in inline test scripts. That
  drove 234.6k prompt / 271.5s for one seed and the 147k mean. Stock's s1 reasoned
  about the spec instead of looping on tooling.
- `hard-spec-csv` s2: agents' 4.6k-char thinking was shorter than stock's 19.2k and
  missed a hidden edge case; it had 1.7 tool errors on average vs stock's 0.3.

**Summary of the behavioural shift:** the global `AGENTS.md` ("minimal, focused
action", "narrow checks first") makes the model more concise and less verification-
heavy on medium tasks, which usually saves tokens. On the hardest tasks that same
brevity can cost correctness (`hard-spec-csv`), and the agents config is not immune to
tooling loops (`ceiling-json-parser`). The effect is task-dependent, not a uniform
"more efficient" shift.

## Caveats

- **3 seeds is still small.** The 2/3 vs 3/3 pass differences are not statistically
  significant; the `ceiling-json-parser` mean is dominated by one agents seed (234.6k
  prompt) and one stock seed (114.5k).
- **Aggregate cost is dominated by the most expensive rung.** Per-rung medians are more
  robust than the aggregate mean; on medians agents is cheaper on 4 rungs and more
  expensive on 5.
- **Thinking traces are model-generated** and qualitative reading is subjective; the
  countable metrics above are reproducible, the interpretation is not.
- The `ceiling-json-parser` agents loop may be seed-specific; more seeds would tell.
