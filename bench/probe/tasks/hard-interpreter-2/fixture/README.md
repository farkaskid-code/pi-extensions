# Mini interpreter

Implement `run(source)` in `src/mini.js`. It executes a program and returns an array of values passed to `print`, in order.

## Statements

Statements are separated by newlines or `;`. `//` starts a line comment.

- `let <name> = <expr>;`
- `<name> = <expr>;`
- `print <expr>;`
- `if (<expr>) { <statements> }` with optional `else { <statements> }`
- `while (<expr>) { <statements> }`
- `for (<init>; <cond>; <update>) { <statements> }`
  - `<init>` is `let <name> = <expr>`, `<name> = <expr>`, or empty.
  - `<cond>` is an expression or empty (empty means truthy).
  - `<update>` is `<name> = <expr>` or empty.
- `break;` and `continue;` inside loops.
- `fn <name>(<param>, ...) { <statements> }`
- `return <expr>;` inside functions (`return;` returns `0`).

Function declarations are hoisted: functions may be called before their declaration and may call each other recursively.

## Expressions

- Numbers (integers and decimals), double-quoted strings with escapes `\" \\ \n \t`, variables, parentheses.
- Unary `-` and `!`.
- Binary `+ - * / %`, comparisons `< <= > >= == !=`, and logical `&& ||`.
- Function calls `name(arg1, arg2, ...)`.
- `+` is numeric addition when both operands are numbers; if either operand is a string, it concatenates string representations.
- Comparisons and logical operators evaluate to `1` (true) or `0` (false). `&&` and `||` short-circuit.
- Truthiness: `0` and `""` are false; other numbers and non-empty strings are true.

## Scoping and errors

- There is a global scope. Each function call creates a new local scope containing its parameters.
- `let` declares in the current scope (global or function-local). Blocks do not create scopes.
- Reading an undeclared variable throws `Error`.
- Assigning to an undeclared variable throws `Error`; assignment updates the nearest scope that already has the variable.
- Division or modulo by zero throws `Error`.
- Calling an undefined function or calling a function with the wrong number of arguments throws `Error`.
- `return` outside a function, and `break`/`continue` outside a loop, throw `Error`.
- Syntax errors throw `Error`.
