# parseJson

`parseJson(text)` parses a JSON document and returns the JavaScript value.

Supported:
- Objects `{...}`, arrays `[...]`, strings `"..."`, numbers, `true`, `false`, `null`.
- Strings support escapes `\" \\ \/ \b \f \n \r \t` and `\uXXXX` (including surrogate pairs).
- Numbers follow JSON grammar: optional `-`, integer part (no leading zeros except `0`), optional fraction, optional exponent.
- Whitespace: space, tab, LF, CR.

Errors:
- On invalid input, throw a `SyntaxError` with a numeric `position` property set to the index of the first invalid character (or `text.length` if the input ends unexpectedly).
