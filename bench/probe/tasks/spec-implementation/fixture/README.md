# parseDuration

`parseDuration(input)` parses a human duration string into milliseconds.

Supported units: `ms`, `s`, `m`, `h`, `d`.

- A duration is one or more `<number><unit>` segments concatenated, e.g. `1h30m`, `2d`, `500ms`.
- Segments may appear in any order.
- Leading/trailing whitespace is ignored.
- An empty string, a missing unit, an unknown unit, or a negative number must throw an Error.
- `0s` is valid and returns 0.
