#!/usr/bin/env node
import { parseArgs } from "../src/cli/args.js";
import { runCommand } from "../src/cli/commands.js";
import { createFileStore } from "../src/store/file-store.js";
import { createIssueService } from "../src/service/issue-service.js";
import { createCommentService } from "../src/service/comment-service.js";
import { createSearchService } from "../src/service/search-service.js";

function main() {
  const { dataPath, rest } = parseArgs(process.argv.slice(2));
  if (!dataPath) {
    console.error("Error: --data <file> is required");
    process.exit(1);
  }
  const command = rest.shift();
  const store = createFileStore(dataPath);
  const issueService = createIssueService(store);
  const commentService = createCommentService(store, issueService);
  const searchService = createSearchService(issueService);
  try {
    runCommand({ command, rest, issueService, commentService, searchService });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();
