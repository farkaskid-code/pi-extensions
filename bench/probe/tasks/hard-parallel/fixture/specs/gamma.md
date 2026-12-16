# formatBytes

`formatBytes(n)` formats a non-negative integer byte count as a human-readable string.

- Units: `B`, `KB`, `MB`, `GB` (1024 base).
- For `B`, print the integer with no decimal.
- For larger units, print one decimal place, trimming a trailing `.0` (e.g. `1 KB`, `1.5 KB`).
- `0` formats as `0 B`.
