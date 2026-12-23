# Bookmarks app (long-session bench)

A small bookmark manager with tags, statuses, audit history, JSON persistence, import, and a CLI.

## Data

Data files are versioned JSON. Current data version is 2. Legacy version-1 files may contain bookmarks without newer fields.

## Commands

```text
bookmarks --data <file> add --title <title> --url <url> [--tags a,b]
bookmarks --data <file> list [--tag <tag>] [--query <text>] [--status <status>]
bookmarks --data <file> get <id>
bookmarks --data <file> update <id> [--title <title>] [--url <url>] [--tags a,b]
bookmarks --data <file> delete <id>
bookmarks --data <file> transition <id> <status>
bookmarks --data <file> add-tag <id> <tag>
bookmarks --data <file> remove-tag <id> <tag>
bookmarks --data <file> history <id>
bookmarks --data <file> import <file>
```

Run tests with `npm test`.
