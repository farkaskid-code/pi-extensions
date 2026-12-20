# parseQuery

`parseQuery(qs)` parses a query string (without a leading `?`) into a plain object.

- Split on `&`; ignore empty segments.
- Split each segment on the first `=`; a segment without `=` has value `""`.
- Decode keys and values with `decodeURIComponent`.
- Repeated keys: last value wins.
- Empty input returns `{}`.
