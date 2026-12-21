# Issue Tracker

A small layered issue tracker.

## Usage

```bash
node bin/issues.js --data issues.json create --title "Fix login" --description "..." --priority high
node bin/issues.js --data issues.json list [--status open|closed] [--priority low|medium|high] [--query text]
node bin/issues.js --data issues.json show <id>
node bin/issues.js --data issues.json update <id> [--title ...] [--description ...] [--priority ...]
node bin/issues.js --data issues.json close <id>
node bin/issues.js --data issues.json reopen <id>
node bin/issues.js --data issues.json comment <id> --author alice --body "Looks good"
node bin/issues.js --data issues.json comments <id>
node bin/issues.js --data issues.json search <query>
node bin/issues.js --data issues.json delete <id>
```

## Layers

- `src/model/` — issue/comment validation and domain helpers.
- `src/store/` — in-memory and JSON file persistence, migrations.
- `src/service/` — issue/comment operations and search.
- `src/query/` — filtering and sorting.
- `src/cli/` — argument parsing, formatting, commands.
- `src/index.js` — public API re-exports.
- `bin/issues.js` — CLI entrypoint.
