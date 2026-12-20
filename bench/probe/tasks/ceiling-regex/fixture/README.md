# regex

`match(pattern, text)` returns true if `pattern` matches anywhere in `text`.

Supported syntax:
- Literal characters match themselves.
- `.` matches any character except newline.
- `^` matches start of text; `$` matches end of text.
- `*`, `+`, `?` quantifiers apply to the preceding atom (greedy).
- Character classes `[abc]`, `[a-z]`, `[^abc]`.
- Groups `(...)` and alternation `|`.
- Backslash escapes the next character.
