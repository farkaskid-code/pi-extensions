# parseJsonString

`parseJsonString(text)` parses a single JSON string literal (including the surrounding double quotes) and returns the decoded string value.

- Supported escapes: `\" \\ \/ \b \f \n \r \t` and `\uXXXX` (including surrogate pairs).
- Unescaped control characters (U+0000 through U+001F) are invalid.
- The entire input must be the string literal; trailing characters are invalid.
- On invalid input, throw a `SyntaxError` with a numeric `position` property set to the index of the first invalid character (or `text.length` if the input ends unexpectedly).
