import { parseFlags } from "./args.js";
import { formatComment, formatIssue, formatIssueLine } from "./format.js";

export function runCommand({ command, rest, issueService, commentService, searchService }) {
  if (command === "create") {
    const { flags } = parseFlags(rest, ["--title", "--description", "--priority"]);
    if (flags.title === undefined) throw new Error("--title is required");
    const issue = issueService.create({
      title: flags.title,
      description: flags.description ?? "",
      priority: flags.priority,
    });
    console.log(`Created ${issue.id}: ${issue.title}`);
    return;
  }
  if (command === "list") {
    const { flags } = parseFlags(rest, ["--status", "--priority", "--query", "--sort"]);
    const issues = issueService.list({
      status: flags.status,
      priority: flags.priority,
      query: flags.query,
      sort: flags.sort,
    });
    for (const issue of issues) console.log(formatIssueLine(issue));
    return;
  }
  if (command === "show") {
    const id = rest[0];
    if (!id) throw new Error("id is required");
    console.log(formatIssue(issueService.getIssue(id)));
    return;
  }
  if (command === "update") {
    const id = rest.shift();
    if (!id) throw new Error("id is required");
    const { flags } = parseFlags(rest, ["--title", "--description", "--priority"]);
    const patch = {};
    if (flags.title !== undefined) patch.title = flags.title;
    if (flags.description !== undefined) patch.description = flags.description;
    if (flags.priority !== undefined) patch.priority = flags.priority;
    const issue = issueService.update(id, patch);
    console.log(`Updated ${issue.id}: ${issue.title}`);
    return;
  }
  if (command === "close" || command === "reopen") {
    const id = rest[0];
    if (!id) throw new Error("id is required");
    const issue = command === "close" ? issueService.close(id) : issueService.reopen(id);
    console.log(`Updated ${issue.id}: ${issue.status}`);
    return;
  }
  if (command === "comment") {
    const id = rest.shift();
    if (!id) throw new Error("id is required");
    const { flags } = parseFlags(rest, ["--author", "--body"]);
    if (flags.author === undefined) throw new Error("--author is required");
    if (flags.body === undefined) throw new Error("--body is required");
    const comment = commentService.add(id, { author: flags.author, body: flags.body });
    console.log(`Added comment ${comment.id}`);
    return;
  }
  if (command === "comments") {
    const id = rest[0];
    if (!id) throw new Error("id is required");
    for (const comment of commentService.list(id)) console.log(formatComment(comment));
    return;
  }
  if (command === "search") {
    const query = rest.join(" ");
    if (!query.trim()) throw new Error("query is required");
    for (const issue of searchService.search(query)) console.log(formatIssueLine(issue));
    return;
  }
  if (command === "delete") {
    const id = rest[0];
    if (!id) throw new Error("id is required");
    issueService.remove(id);
    console.log(`Deleted ${id}`);
    return;
  }
  throw new Error(`Unknown command: ${command ?? "(none)"}`);
}
