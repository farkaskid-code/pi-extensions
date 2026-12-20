# Ceiling probe — qwen4 on stock Pi (no global AGENTS.md)

Model: `strata/qwen4-35b-a3b-gsq-rco-iq3_xxs` · thinking `high`
Harness: stock Pi 1.10.0, `--no-extensions --no-session --offline --no-mcp --approve --mode json`,
probe agent dir without the global `AGENTS.md`.

## Results

| Task | Pass | Turns | Prompt tok | Output tok | Wall |
|---|---|---|---|---|---|
| ceiling-json-parser | 2/3 | 9–13 | 40k–131k | 5k–16k | 64–181s |
| ceiling-interpreter | 3/3* | 9–12 | 55k–100k | 4.6k–11.7k | 63–135s |
| ceiling-regex | 2/2 | 8–9 | 39k–57k | 6.6k–8.9k | 80–105s |
| ceiling-ts-types | 1/1* | 9 | 64k | 9.4k | 107s |
| ceiling-diff-lines | 1/1 | 5 | 11k | 671 | 15s |
| ceiling-refactor-traps | 1/1 | 10 | 48k | 1.7k | 30s |

\* `ceiling-interpreter` had 3 failures before the spec was clarified to say comparisons
return `1`/`0` (the model returned booleans). After the clarification it passed 3/3.
`ceiling-ts-types` had one failure caused by a duplicate variable in the hidden test;
after fixing the test it passed.

## What failed

- **`ceiling-json-parser`**: 1/3 failed on `parseJson("tru")` — the model reported
  `position: 0` instead of `text.length` (3) for an unexpected end of input. All other
  error positions and value/escape cases passed.
- **`ceiling-interpreter`** (pre-clarification): one run had a genuine `if`/`while` bug
  (`if (x > 2)` with `x = 1` took the wrong branch); two runs returned booleans for
  comparisons. The boolean issue was a spec ambiguity, now fixed.

## Read

The capability ceiling is high. qwen4 solves the regex engine, interpreter, TS type
utilities, LCS diff, and 120-file refactor-with-traps. The only reliable failure is a
strict edge-case task (JSON parser error positions). The ceiling tasks are also
**3–10× more expensive** than the easy rungs (40k–130k prompt tokens, 60–180s), so they
are the best current candidates for measuring cost-efficiency differences between
harness configs.

For outcome differentiation we would need tasks at or above the JSON-parser edge-case
level; for cost differentiation the interpreter/regex/TS-types rungs already have enough
headroom.
