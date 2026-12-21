# Notes App

A small layered notes application.

## Usage

```bash
node bin/notes.js --data notes.json add --title "Buy milk" --body "2%"
node bin/notes.js --data notes.json list
node bin/notes.js --data notes.json get <id>
node bin/notes.js --data notes.json update <id> --title "Buy oat milk"
node bin/notes.js --data notes.json search milk
node bin/notes.js --data notes.json delete <id>
```

## Layers

- `src/model.js` — note validation and creation/update.
- `src/store.js` — in-memory and JSON file persistence.
- `src/service.js` — note operations and search.
- `src/index.js` — public API re-exports.
- `bin/notes.js` — CLI.
