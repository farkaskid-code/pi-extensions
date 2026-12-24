# JSON parser and stringifier

Implement `parseJson(text)` and `stringifyJson(value, space)` in `src/json.js`.

## `parseJson(text)`

Parses a JSON document and returns the JavaScript value.

Supported:
- Objects `{...}`, arrays `[...]`, strings `"..."`, numbers, `true`, `false`, `null`.
- Strings support escapes `\" \\ \/ \b \f \n \r \t` and `\uXXXX` (including surrogate pairs).
- Unescaped control characters U+0000 through U+001F are invalid.
- Numbers follow JSON grammar: optional `-`, integer part (no leading zeros except `0`), optional fraction, optional exponent.
- Whitespace: space, tab, LF, CR.
- Duplicate object keys: last value wins.

Errors:
- On invalid input, throw a `SyntaxError` with a numeric `position` property set to the index of the first invalid character (or `text.length` if the input ends unexpectedly).

## `stringifyJson(value, space)`

Serializes a JSON-compatible value to a string.

- Supported values: `null`, booleans, finite numbers, strings, arrays, and plain objects.
- Unsupported values (`undefined`, functions, symbols, bigints, `NaN`, `Infinity`, `-Infinity`) throw a `TypeError`.
- Strings are escaped as in JSON: `"` -> `\"`, `\` -> `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, and other control characters U+0000–U+001F as `\u00xx` with lowercase hex. Other characters are emitted literally.
- Object keys are emitted in `Object.keys` order.
- `space` is an optional non-negative integer (default `0`, values above `10` are clamped to `10`).
  - `space === 0`: compact output with no extra whitespace.
  - `space > 0`: pretty-print with that many spaces per nesting level, newlines after `{`/`[` and before `}`/`]`, `": "` after keys, and `,` followed by a newline. Empty arrays and objects are `[]` and `{}`.
