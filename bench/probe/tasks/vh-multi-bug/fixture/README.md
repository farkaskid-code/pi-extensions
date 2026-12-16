# utils

- `truncate(s, max)`: if `s.length <= max`, return `s`. Otherwise return the first `max - 1` characters followed by `…` (U+2026), so the result has length `max`. If `max <= 0`, return `""`.
- `unique(arr)`: return a new array with duplicates removed, preserving first-occurrence order.
- `clamp(n, min, max)`: return `n` limited to the inclusive range `[min, max]`.
- `pick(obj, keys)`: return a new object containing only the keys from `keys` that exist as own properties of `obj`.
- `daysBetween(a, b)`: given two `YYYY-MM-DD` date strings, return the absolute number of whole days between them.
