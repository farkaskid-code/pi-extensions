# parseCsv

`parseCsv(text)` parses RFC 4180-style CSV into an array of rows, each an array of string fields.

Rules:
- Fields are separated by commas; records by LF (`\n`) or CRLF (`\r\n`).
- A field may be quoted with double quotes. Quoted fields may contain commas, newlines, and escaped quotes written as `""`.
- Unquoted fields are taken literally (no trimming).
- A trailing newline at the end of the input does not produce an extra empty row.
- An empty input returns `[]`.
- A single empty line (`"\n"`) returns `[[""]]`.
