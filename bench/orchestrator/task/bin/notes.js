#!/usr/bin/env node
import { createFileStore } from "../src/store.js";
import { createService } from "../src/service.js";

function parseArgs(argv) {
  const args = [...argv];
  let dataPath;
  const rest = [];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--data") {
      dataPath = args.shift();
    } else {
      rest.push(arg);
    }
  }
  return { dataPath, rest };
}

function parseFlags(args) {
  const flags = {};
  const positional = [];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--title" || arg === "--body") {
      flags[arg.slice(2)] = args.shift() ?? "";
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function printList(notes) {
  for (const note of notes) {
    console.log(`- ${note.id} | ${note.title}`);
  }
}

function main() {
  const { dataPath, rest } = parseArgs(process.argv.slice(2));
  if (!dataPath) {
    console.error("Error: --data <file> is required");
    process.exit(1);
  }
  const command = rest.shift();
  const service = createService(createFileStore(dataPath));

  try {
    if (command === "add") {
      const { flags } = parseFlags(rest);
      if (flags.title === undefined) throw new Error("--title is required");
      const note = service.addNote({ title: flags.title, body: flags.body ?? "" });
      console.log(`Added ${note.id}: ${note.title}`);
      return;
    }
    if (command === "list") {
      printList(service.listNotes());
      return;
    }
    if (command === "get") {
      const id = rest[0];
      if (!id) throw new Error("id is required");
      const note = service.getNote(id);
      console.log(`id: ${note.id}`);
      console.log(`title: ${note.title}`);
      console.log(`body: ${note.body}`);
      return;
    }
    if (command === "update") {
      const id = rest.shift();
      if (!id) throw new Error("id is required");
      const { flags } = parseFlags(rest);
      const patch = {};
      if (flags.title !== undefined) patch.title = flags.title;
      if (flags.body !== undefined) patch.body = flags.body;
      const note = service.updateNote(id, patch);
      console.log(`Updated ${note.id}: ${note.title}`);
      return;
    }
    if (command === "delete") {
      const id = rest[0];
      if (!id) throw new Error("id is required");
      service.deleteNote(id);
      console.log(`Deleted ${id}`);
      return;
    }
    if (command === "search") {
      const query = rest.join(" ");
      if (!query.trim()) throw new Error("query is required");
      printList(service.searchNotes(query));
      return;
    }
    throw new Error(`Unknown command: ${command ?? "(none)"}`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();
