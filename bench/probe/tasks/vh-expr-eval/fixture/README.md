# evaluate

`evaluate(expr, vars)` evaluates an arithmetic expression and returns a number.

Grammar:
- Numbers: integers and decimals (e.g. `42`, `3.5`).
- Binary operators: `+`, `-`, `*`, `/` with standard precedence; `*` and `/` bind tighter than `+` and `-`; left-associative.
- Unary minus: `-x`.
- Parentheses: `( ... )`.
- Variables: identifiers `[a-zA-Z_][a-zA-Z0-9_]*`, looked up in `vars`; unknown variable throws Error.
- Whitespace is ignored.
- Division by zero throws Error.
- Invalid syntax throws Error.
