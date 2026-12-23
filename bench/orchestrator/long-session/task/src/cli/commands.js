import { dirname } from "node:path";
import { createFileStore } from "../store.js";
import { createService } from "../service.js";
import { readImportFile } from "../import.js";
import { parseArgs, parseTags, takeOption } from "./args.js";
import { formatBookmark, formatTags } from "./format.js";

export function runCli(argv) {
  const { dataFile, args } = parseArgs(argv);
  if (!dataFile) {
    throw new Error("--data <file> is required");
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
    const bookmarks = service.list({ query });
    for (const bookmark of bookmarks) {
      console.log(`- ${bookmark.id} | ${bookmark.title} | tags: ${formatTags(bookmark.tags)}`);
    }
    return;
  }

  if (command === "get") {
    const id = args[0];
    const bookmark = service.getBookmark(id);
    console.log(formatBookmark(bookmark));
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

  throw new Error(`unknown command: ${command ?? "(none)"}`);
}
