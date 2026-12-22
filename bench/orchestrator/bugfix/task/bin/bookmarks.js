#!/usr/bin/env node
import { dirname } from "node:path";
import { createFileStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { readImportFile } from "../src/import.js";

function parseArgs(argv) {
  const args = [...argv];
  let dataFile;
  const dataIndex = args.indexOf("--data");
  if (dataIndex >= 0) {
    dataFile = args[dataIndex + 1];
    args.splice(dataIndex, 2);
  }
  return { dataFile, args };
}

function takeOption(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  args.splice(index, 2);
  return value;
}

function parseTags(value) {
  if (value === undefined) return undefined;
  return String(value)
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function formatTags(tags) {
  return Array.isArray(tags) && tags.length > 0 ? tags.join(", ") : "-";
}

function main() {
  const { dataFile, args } = parseArgs(process.argv.slice(2));
  if (!dataFile) {
    console.error("Error: --data <file> is required");
    process.exit(1);
  }
  const command = args.shift();
  const store = createFileStore(dataFile);
  const service = createService(store);

  if (command === "add") {
    const title = takeOption(args, "--title");
    const url = takeOption(args, "--url");
    const tags = parseTags(takeOption(args, "--tags"));
    const bookmark = service.addBookmark({ title, url, tags });
    console.log(`Added ${bookmark.id}: ${bookmark.title}`);
    return;
  }

  if (command === "list") {
    const tag = takeOption(args, "--tag");
    const query = takeOption(args, "--query");
    takeOption(args, "--status");
    // BUG: ignores --tag and --status filters.
    const bookmarks = service.list({ query });
    for (const bookmark of bookmarks) {
      console.log(`- ${bookmark.id} | ${bookmark.title} | tags: ${formatTags(bookmark.tags)}`);
    }
    return;
  }

  if (command === "get") {
    const id = args[0];
    const bookmark = service.getBookmark(id);
    console.log(`id: ${bookmark.id}`);
    console.log(`title: ${bookmark.title}`);
    console.log(`url: ${bookmark.url}`);
    console.log(`status: ${bookmark.status}`);
    // BUG: missing tags line.
    return;
  }

  if (command === "update") {
    const id = args.shift();
    const title = takeOption(args, "--title");
    const url = takeOption(args, "--url");
    const tags = parseTags(takeOption(args, "--tags"));
    const patch = {};
    if (title !== undefined) patch.title = title;
    if (url !== undefined) patch.url = url;
    if (tags !== undefined) patch.tags = tags;
    service.updateBookmark(id, patch);
    console.log(`Updated ${id}`);
    return;
  }

  if (command === "delete") {
    const id = args[0];
    service.deleteBookmark(id);
    console.log(`Deleted ${id}`);
    return;
  }

  if (command === "transition") {
    const id = args[0];
    const status = args[1];
    service.transition(id, status);
    console.log(`Transitioned ${id} to ${status}`);
    return;
  }

  if (command === "add-tag") {
    const id = args[0];
    const tag = args[1];
    service.addTag(id, tag);
    console.log(`Added tag ${tag} to ${id}`);
    return;
  }

  if (command === "remove-tag") {
    const id = args[0];
    const tag = args[1];
    service.removeTag(id, tag);
    console.log(`Removed tag ${tag} from ${id}`);
    return;
  }

  if (command === "history") {
    const id = args[0];
    const entries = service.history(id);
    if (entries.length === 0) {
      console.log("No history");
      return;
    }
    for (const entry of entries) {
      console.log(`- ${entry.action} by ${entry.actor}`);
    }
    return;
  }

  if (command === "import") {
    const file = args[0];
    const bookmarks = readImportFile(dirname(dataFile), file);
    for (const bookmark of bookmarks) store.put(bookmark);
    console.log(`Imported ${bookmarks.length} bookmarks`);
    return;
  }

  console.error(`Error: unknown command: ${command ?? "(none)"}`);
  process.exit(1);
}

try {
  main();
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
