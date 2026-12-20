Implement a small todo CLI in `src/todo.js` (and any helper modules you need). It must support these commands via `node src/todo.js <command> [args]`, storing state in `todos.json` in the current directory:

- `add <text>`: adds a todo with `{ id, text, done: false }` and prints the new id.
- `list`: prints one line per todo as `<id> [x] <text>` or `<id> [ ] <text>`, in insertion order.
- `done <id>`: marks the todo done.
- `remove <id>`: removes the todo.
- `clear`: removes all todos.

IDs start at 1 and increment, never reused. `npm test` must pass.
