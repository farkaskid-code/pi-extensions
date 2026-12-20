# mini interpreter

`run(source)` executes a program and returns an array of the values passed to `print` (in order).

Statements (separated by newlines or `;`):
- `let <name> = <expr>;`
- `<name> = <expr>;`
- `print <expr>;`
- `if (<expr>) { <statements> } else { <statements> }`
- `while (<expr>) { <statements> }`

Expressions:
- Numbers (integers and decimals), variables, parentheses.
- Unary `-`.
- Binary `+ - * /` with standard precedence and left associativity.
- Comparisons `< <= > >= == !=` (lower precedence than arithmetic). Comparisons evaluate to `1` (true) or `0` (false).

Semantics:
- Variables must be declared with `let` before use; otherwise throw an Error.
- Assigning to an undeclared variable throws an Error.
- Division by zero throws an Error.
- `if`/`while` conditions are truthy when non-zero.
- `else` is optional.
