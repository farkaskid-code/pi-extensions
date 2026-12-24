# JSON5 parser

Implement `parseJson5(text)` in `src/json5.js`. It parses a JSON5 document and returns the JavaScript value.

Supported:
- Objects `{...}`, arrays `[...]`, strings, numbers, `true`, `false`, `null`.
- Comments: `//` to end of line and `/* ... */` block comments.
- Trailing commas in objects and arrays.
- Object keys may be double-quoted strings, single-quoted strings, or unquoted identifiers (`[A-Za-z_$][A-Za-z0-9_$]*`).
- Strings may use single or double quotes. Escapes: `\"`, `\'`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`, `\v`, `\0`, `\xXX`, `\uXXXX`, and line continuations (backslash followed by a line terminator).
- Numbers: optional `+` or `-`, decimal integers/floats (including leading or trailing decimal point like `.5` and `5.`), hexadecimal `0x...`, `Infinity`, `-Infinity`, `NaN`.
- Whitespace: space, tab, LF, CR, and Unicode whitespace.
- Duplicate object keys: last value wins.

Errors:
- On invalid input, throw a `SyntaxError`.
