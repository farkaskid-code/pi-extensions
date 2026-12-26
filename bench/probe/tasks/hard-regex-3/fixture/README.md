# regex

`match(pattern, text)` returns `true` if `pattern` matches anywhere in `text`.

Supported syntax:
- Literal characters match themselves.
- `.` matches any character except newline (`\n`).
- `^` matches start of text; `$` matches end of text.
- Quantifiers `*`, `+`, `?`, `{m}`, `{m,}`, `{m,n}` apply to the preceding atom. They are greedy by default; appending `?` makes them non-greedy (`*?`, `+?`, `??`, `{m,n}?`).
- Character classes `[abc]`, `[a-z]`, `[^abc]`. Inside a class, `\d`, `\w`, `\s`, `\D`, `\W`, `\S` are supported, and `\]`, `\\`, `\-`, `\^` escape the next character.
- Shorthand classes outside classes: `\d` (digit), `\w` (`[A-Za-z0-9_]`), `\s` (whitespace), and their negations `\D`, `\W`, `\S`.
- Capturing groups `(...)`, non-capturing groups `(?:...)`, and alternation `|`.
- Backreferences `\1` through `\9` match the exact text captured by the corresponding capturing group (groups are numbered by their opening parenthesis, left to right).
- Positive lookahead `(?=...)` and negative lookahead `(?!...)` are zero-width assertions.
- Backslash escapes the next character.
- Empty pattern matches anywhere.
