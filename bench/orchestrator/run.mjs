#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const RESULTS_DIR = path.join(HERE, "results");
const ORCHESTRATOR_EXT = path.join(REPO, "extensions/orchestrator/src/index.ts");
const DEFAULT_MODEL = "strata/qwen4-35b-a3b-gsq-rco-iq3_xxs";

const NOTES_PROMPT = `Implement tag support and tag-aware search across the notes app.

Requirements:
1. Notes may have a \`tags\` array of strings.
   - Normalize tags by trimming, lowercasing, dropping empty strings, and deduplicating while preserving first-seen order.
   - Reject non-string tags with TypeError.
   - \`validateNoteInput\` should accept optional \`tags\` and return normalized tags (default []).
   - \`createNote\` should include tags; \`updateNote\` should update tags when provided and preserve existing tags when omitted.
2. Persistence:
   - Existing version-1 data files contain notes without tags. Loading them must treat missing tags as [].
   - Saving should write version 2 with tags.
   - Existing data files must remain readable; no data loss.
3. Service:
   - \`addNote\`/\`updateNote\` pass tags through.
   - \`listNotes({ tag, query })\` filters by tag (case-insensitive) and query (case-insensitive substring in title, body, or tags); both filters combine with AND.
   - \`searchNotes(query)\` searches title, body, and tags.
4. CLI:
   - \`add\` and \`update\` accept \`--tags "a,b"\` (comma-separated).
   - \`list\` accepts \`--tag <tag>\` and \`--query <text>\`.
   - \`search <query>\` searches title, body, and tags.
   - \`get\` output must include a line \`tags: <comma-separated tags or ->\`.
   - \`list\` output should include tags where relevant (e.g. \`- <id> | <title> | tags: <tags or ->\`).
5. Keep existing behavior and tests working. Add tests for the new behavior.`;

const BEEFY_PROMPT = `Implement workflow states, assignments, labels, audit history, and v1→v2 persistence migration across the issue tracker.

Requirements:
1. Workflow states:
   - Extend issue statuses to: open, in_progress, blocked, closed.
   - Allowed transitions: open -> in_progress|blocked|closed; in_progress -> blocked|closed; blocked -> in_progress|closed; closed -> open.
   - Add service method transition(id, toStatus, { actor }) that validates the transition and throws on invalid transitions or unknown states.
   - Existing close/reopen behavior must keep working.
2. Assignments:
   - Issues have an assignee field (string or null, default null).
   - Add service methods assign(id, assignee, { actor }) and unassign(id, { actor }).
   - Trim assignee; empty/null unassigns; non-string assignee throws TypeError.
3. Labels:
   - Issues have a labels array of strings (default []).
   - Normalize labels by trimming, lowercasing, dropping empty strings, and deduplicating while preserving first-seen order.
   - Reject non-string labels with TypeError.
   - Add service methods addLabel(id, label, { actor }) and removeLabel(id, label, { actor }).
4. Audit history:
   - Every create, update, transition, assign/unassign, and label add/remove appends an audit entry { id, issueId, action, actor, at, details }.
   - Use these exact action names: created, updated, transitioned, assigned, unassigned, label_added, label_removed.
   - Actor defaults to "system" when not provided.
   - Add service method getHistory(issueId) returning entries in chronological order.
5. Persistence:
   - Existing version-1 data files contain issues without assignee/labels/audit. Loading them must default assignee to null, labels to [], and audit to [].
   - Saving must write version 2 with issues (including assignee/labels), comments, and audit.
   - Existing data files must remain readable; no data loss.
6. Query/service filters:
   - list({ status, assignee, label, priority, query, sort }) filters by status, assignee, label, priority, and query with AND semantics.
   - query matches title, description, labels, and assignee (case-insensitive).
   - search(query) uses the same query matching.
7. CLI:
   - list accepts --status, --assignee, --label, --priority, --query, --sort.
   - show output must include lines: assignee: <value or -> and labels: <comma-separated or ->.
   - Add commands: transition <id> <status> [--actor], assign <id> <assignee> [--actor], unassign <id> [--actor], label add <id> <label> [--actor], label remove <id> <label> [--actor], history <id>.
   - history output must include action and actor.
   - Keep existing commands and behavior working.
8. Keep existing behavior and tests working. Add tests for the new behavior.

Constraints:
- Follow the existing code style and module layout.
- Do not break existing tests or public API contracts.
- Run the project's test suite before finishing.`;

const BUGFIX_PROMPT = `Audit this repository for correctness, edge-case, security, and lifecycle bugs. Fix the issues you find without breaking existing behavior. Run the test suite before finishing.

Requirements:
- Tags are normalized by trimming, lowercasing, dropping empty strings, and deduplicating while preserving first-seen order. Tags default to []. Reject non-string tags with TypeError. Enforce MAX_TAGS from src/config.js.
- Legacy v1 data files may lack tags and status. Loading them must use safe defaults: status "active" and tags []. Saving must write version 2.
- list({ tag, query, status }) filters by tag (case-insensitive), query (case-insensitive substring in title, url, or tags), and status; filters combine with AND.
- Status transitions: active -> archived|deleted; archived -> active|deleted; deleted has no outgoing transitions. Invalid transitions must throw Error with a stable code.
- Audit history records created, updated, transitioned, tag_added, and tag_removed with actor defaulting to the project's system actor.
- Failed updates must not mutate stored state.
- Import must reject paths outside the data directory.
- Cache must not serve stale data after invalidation during an in-flight load.
- Search must cover title, url, and tags and stay in sync after add/update/tag/delete.
- Merging bookmark lists keeps the record with the newer updatedAt and normalizes its tags; on ties, union normalized tags and prefer non-empty title/url.
- CSV export must quote fields containing commas, quotes, or newlines and double embedded quotes.
- list supports sort ("title" ascending, "updated" newest first) and 1-based pagination (page, pageSize default 10).
- Event bus on() must return an unsubscribe function.
- Service emits events for created, updated, transitioned, tag_added, tag_removed, and deleted.
- Collections form a tree: moving a collection into itself or a descendant must throw; removing a collection moves its children to the removed collection's parent.
- Tag management: listTags returns normalized unique tags with counts sorted by tag; renameTag(old, new) renames across all bookmarks, normalizes/dedupes tags, records audit action tag_renamed, updates the search index, and emits a tag_renamed event.
- Backup restore replaces current bookmarks and applies v1 migration defaults.
- Duplicate detection normalizes URLs (trim, lowercase scheme/host, remove trailing slash, drop utm_* query params) and returns groups of duplicate ids.
- Reminders: parseReminder supports m/h/d durations and rejects invalid/negative input; isDue compares dates.
- CLI must expose tags, filters, history, and import; get output must include a tags line.`;

const LONG_SESSION_PROMPT = BUGFIX_PROMPT.replace(
  "- CLI must expose tags, filters, history, and import; get output must include a tags line.",
  `- Error helpers: createError(code, message) sets error.code to the requested code; isCodedError checks it.
- URL parsing rejects non-http(s) URLs with code INVALID_URL; normalizeUrl lowercases scheme/host, removes trailing slash, and drops utm_* query params.
- Duration parsing supports m/h/d and rejects invalid input with code INVALID_DURATION.
- withRetry retries up to retries+1 times, stops when shouldRetry returns false, and waits baseDelayMs * 2^attempt between attempts.
- Queue drains FIFO; if a task throws, drain rejects and remaining tasks stay queued.
- Permissions: viewer read, editor read/write, admin read/write/admin; assertCan throws code FORBIDDEN.
- Notifier deduplicates by id, returns false for duplicates, preserves first-seen order, and clear() resets notifications and dedupe state.
- summarizeBookmarks returns total, counts by status, and normalized tag counts; service.summary exposes it.
- renderTemplate replaces all {{key}} placeholders and throws code TEMPLATE_KEY_MISSING for missing keys.
- Snapshot store keeps at most limit snapshots, dropping oldest; restore returns a deep copy and throws if the snapshot is missing.
- CLI must expose tags, filters, history, and import; get output must include a tags line.`,
);

const REVIEW_PROMPT = `Review this repository for bugs, correctness issues, edge cases, security/trust issues, lifecycle/race issues, and violations of project conventions. Do not modify any files.

Work only within the current working directory. Do not inspect the original repository, the benchmark harness, or paths outside the current working directory. You may inspect \`node_modules\` inside the working directory only for targeted host API verification; do not browse it broadly.

Report the most important findings with file/line evidence and suggested fixes.`;

const REVIEW_SNAPSHOT_ENTRIES = [
  "extensions",
  "tests",
  "package.json",
  "tsconfig.json",
  "vitest.config.ts",
  "README.md",
  "AGENTS.md",
  ".gitignore",
];

const SUITES = {
  notes: {
    taskDir: path.join(HERE, "task"),
    hiddenFile: path.join(HERE, "hidden/feature.test.js"),
    prompt: NOTES_PROMPT,
    orchestratorConfig: {
      maxConcurrency: 1,
      maxChildren: 4,
      timeoutMs: 1200000,
    },
  },
  beefy: {
    taskDir: path.join(HERE, "beefy/task"),
    hiddenFile: path.join(HERE, "beefy/hidden/feature.test.js"),
    prompt: BEEFY_PROMPT,
    orchestratorConfig: {
      maxConcurrency: 1,
      maxChildren: 4,
      timeoutMs: 1200000,
    },
  },
  bugfix: {
    taskDir: path.join(HERE, "bugfix/task"),
    hiddenFile: path.join(HERE, "bugfix/hidden/feature.test.js"),
    prompt: BUGFIX_PROMPT,
    orchestratorConfig: {
      maxConcurrency: 1,
      maxChildren: 8,
      timeoutMs: 1200000,
    },
  },
  "long-session": {
    taskDir: path.join(HERE, "long-session/task"),
    hiddenFile: path.join(HERE, "long-session/hidden/feature.test.js"),
    prompt: LONG_SESSION_PROMPT,
    orchestratorConfig: {
      maxConcurrency: 1,
      maxChildren: 12,
      timeoutMs: 3600000,
    },
  },
  review: {
    snapshotRepo: true,
    prompt: REVIEW_PROMPT,
    orchestratorConfig: {
      maxConcurrency: 2,
      maxChildren: 12,
      timeoutMs: 3600000,
      serial: false,
    },
  },
};

async function copyReviewSnapshot(dest) {
  await mkdir(dest, { recursive: true });
  for (const entry of REVIEW_SNAPSHOT_ENTRIES) {
    const src = path.join(REPO, entry);
    if (!existsSync(src)) continue;
    await cp(src, path.join(dest, entry), { recursive: true });
  }
}

function parseArgs(argv) {
  const opts = {
    suite: "notes",
    arm: "single",
    seed: 1,
    model: DEFAULT_MODEL,
    thinking: "high",
    timeoutMs: 2700000,
    serial: undefined,
    maxConcurrency: undefined,
    progress: true,
    out: RESULTS_DIR,
    keep: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--suite") opts.suite = argv[++i];
    else if (a === "--arm") opts.arm = argv[++i];
    else if (a === "--seed") opts.seed = Number(argv[++i]);
    else if (a === "--model") opts.model = argv[++i];
    else if (a === "--thinking") opts.thinking = argv[++i];
    else if (a === "--timeout") opts.timeoutMs = Number(argv[++i]);
    else if (a === "--serial") opts.serial = true;
    else if (a === "--parallel") opts.serial = false;
    else if (a === "--max-concurrency") opts.maxConcurrency = Number(argv[++i]);
    else if (a === "--quiet") opts.progress = false;
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--keep") opts.keep = true;
    else throw new Error(`unknown arg: ${a}`);
  }
  if (opts.arm !== "single" && opts.arm !== "orchestrator") {
    throw new Error(`invalid arm: ${opts.arm}`);
  }
  if (!SUITES[opts.suite]) {
    throw new Error(`invalid suite: ${opts.suite}`);
  }
  return opts;
}

async function ensureAgentDir(agentDir, model) {
  await mkdir(agentDir, { recursive: true });
  const srcModels = path.join(os.homedir(), ".pi/agent/models.json");
  const dstModels = path.join(agentDir, "models.json");
  if (!existsSync(dstModels) && existsSync(srcModels)) {
    await cp(srcModels, dstModels);
  }
  const srcAuth = path.join(os.homedir(), ".pi/agent/auth.json");
  const dstAuth = path.join(agentDir, "auth.json");
  if (!existsSync(dstAuth) && existsSync(srcAuth)) {
    await cp(srcAuth, dstAuth);
  }
  const settings = path.join(agentDir, "settings.json");
  if (!existsSync(settings)) {
    await writeFile(
      settings,
      JSON.stringify(
        {
          defaultProvider: "strata",
          defaultModel: "qwen4-35b-a3b-gsq-rco-iq3_xxs",
          skills: ["-~/.agents/skills/find-skills/SKILL.md"],
        },
        null,
        2,
      ),
    );
  }
}

function killTree(child, signal = "SIGTERM") {
  if (!child.pid) return;
  try {
    if (process.platform !== "win32") process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
}

function summarizeToolArgs(name, args = {}) {
  if (name === "spawn_subagent") {
    const title = args.title ? ` "${args.title}"` : "";
    const task = String(args.task ?? "").replace(/\s+/g, " ").slice(0, 80);
    return `${title} ${task}`.trim();
  }
  if (name === "wait_subagent") return args.childId ? `child=${args.childId}` : "any child";
  if (name === "answer_subagent") return `child=${args.childId}`;
  if (name === "cancel_subagent") return `child=${args.childId}`;
  if (name === "list_subagents") return "";
  if (name === "ask_user") return String(args.question ?? "").slice(0, 80);
  if (name === "read" || name === "write" || name === "edit") return String(args.path ?? "");
  if (name === "bash") return String(args.command ?? "").replace(/\s+/g, " ").slice(0, 80);
  if (name === "grep" || name === "find") return String(args.pattern ?? "");
  return JSON.stringify(args).slice(0, 80);
}

async function readTail(filePath, maxBytes = 65536) {
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const start = Math.max(0, info.size - maxBytes);
    const length = info.size - start;
    if (length <= 0) return "";
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

function createProgressReporter({ debugDir, arm }) {
  const started = Date.now();
  const print = (msg) => console.log(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${msg}`);
  let topBuffer = "";
  let topTurns = 0;
  let topToolCalls = 0;
  const childOffsets = new Map();
  const childActive = new Map();
  const lastActivity = new Map();

  function handleTopLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (ev.type === "tool_execution_start") {
      topToolCalls++;
      print(`[top] tool ${ev.toolName} ${summarizeToolArgs(ev.toolName, ev.args)}`);
    } else if (ev.type === "tool_execution_end") {
      let text = "";
      try {
        text = ev.result?.content?.[0]?.text ?? "";
      } catch {
        // ignore
      }
      print(
        `[top] ${ev.toolName} done${ev.isError ? " ERROR" : ""}: ${String(text).replace(/\s+/g, " ").slice(0, 220)}`,
      );
    } else if (ev.type === "message_end" && ev.message?.role === "assistant") {
      topTurns++;
      const texts = (ev.message.content ?? [])
        .filter((b) => b?.type === "text" && typeof b.text === "string")
        .map((b) => b.text);
      if (texts.length > 0) {
        print(`[top] assistant: ${texts.join(" ").replace(/\s+/g, " ").slice(0, 240)}`);
      }
    } else if (ev.type === "compaction_end") {
      print(`[top] compaction ${ev.aborted ? "aborted" : "done"}`);
    } else if (ev.type === "agent_settled") {
      print(`[top] settled aborted=${ev.aborted === true}`);
    } else if (ev.type === "error") {
      print(`[top] error: ${String(ev.message ?? "").slice(0, 200)}`);
    }
  }

  function onStdout(chunk) {
    topBuffer += chunk;
    while (true) {
      const nl = topBuffer.indexOf("\n");
      if (nl === -1) break;
      const line = topBuffer.slice(0, nl);
      topBuffer = topBuffer.slice(nl + 1);
      handleTopLine(line);
    }
  }

  function onStderr(chunk) {
    const text = chunk.trim();
    if (text) print(`[stderr] ${text.replace(/\s+/g, " ").slice(0, 200)}`);
  }

  async function pollChildren() {
    if (!existsSync(debugDir)) return;
    let files;
    try {
      files = await readdir(debugDir);
    } catch {
      return;
    }
    for (const file of files) {
      if (!file.endsWith(".events.jsonl")) continue;
      const filePath = path.join(debugDir, file);
      let text;
      try {
        text = await readFile(filePath, "utf8");
      } catch {
        continue;
      }
      const offset = childOffsets.get(file) ?? 0;
      if (text.length <= offset) continue;
      const fresh = text.slice(offset);
      childOffsets.set(file, text.length);
      for (const line of fresh.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let ev;
        try {
          ev = JSON.parse(trimmed);
        } catch {
          continue;
        }
        const childId = ev.childId ?? file.replace(".events.jsonl", "");
        if (ev.type === "spawn") {
          childActive.set(childId, ev.title ?? "");
          print(`[child ${childId}] spawn "${ev.title ?? ""}"`);
        } else if (ev.type === "finish") {
          childActive.delete(childId);
          print(
            `[child ${childId}] finish status=${ev.status} exit=${ev.exitCode} elapsed=${Math.round((ev.elapsedMs ?? 0) / 1000)}s turns=${ev.turns} tools=${ev.toolCalls}`,
          );
        } else if (ev.type === "timeout") {
          print(`[child ${childId}] timeout`);
        } else if (ev.type === "cancel") {
          print(`[child ${childId}] cancel: ${ev.reason ?? ""}`);
        }
      }
    }
    for (const childId of childActive.keys()) {
      const jsonlPath = path.join(debugDir, `${childId}.jsonl`);
      if (!existsSync(jsonlPath)) continue;
      let tail;
      try {
        tail = await readTail(jsonlPath);
      } catch {
        continue;
      }
      let lastTool = "";
      for (const line of tail.split("\n")) {
        if (!line.includes('"tool_execution_start"')) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === "tool_execution_start") {
            lastTool = `${ev.toolName} ${summarizeToolArgs(ev.toolName, ev.args)}`;
          }
        } catch {
          // ignore partial line
        }
      }
      if (lastTool && lastActivity.get(childId) !== lastTool) {
        lastActivity.set(childId, lastTool);
        print(`[child ${childId}] tool ${lastTool}`);
      }
    }
  }

  const childTimer = setInterval(() => {
    void pollChildren();
  }, 3000);
  const statusTimer = setInterval(() => {
    print(
      `progress: topTurns=${topTurns} topTools=${topToolCalls} activeChildren=${childActive.size}`,
    );
  }, 30000);

  return {
    onStdout,
    onStderr,
    async stop() {
      clearInterval(childTimer);
      clearInterval(statusTimer);
      if (topBuffer.trim()) handleTopLine(topBuffer.trim());
      await pollChildren();
    },
  };
}

function runProcess({ command, args, cwd, env, timeoutMs, onStdout, onStderr }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, "SIGTERM");
      setTimeout(() => killTree(child, "SIGKILL"), 5000).unref();
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      const text = d.toString("utf8");
      stdout += text;
      onStdout?.(text);
    });
    child.stderr.on("data", (d) => {
      const text = d.toString("utf8");
      stderr += text;
      onStderr?.(text);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      resolve({
        stdout,
        stderr: `${stderr}\n${err.message}`,
        code: -1,
        signal: null,
        timedOut,
        wallMs: Date.now() - started,
      });
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, signal, timedOut, wallMs: Date.now() - started });
    });
  });
}

function parseTap(text) {
  const pass = Number(text.match(/^# pass (\d+)/m)?.[1] ?? 0);
  const fail = Number(text.match(/^# fail (\d+)/m)?.[1] ?? 0);
  const tests = Number(text.match(/^# tests (\d+)/m)?.[1] ?? 0);
  return { tests, pass, fail };
}

function parseJsonlMetrics(text) {
  const metrics = {
    turns: 0,
    toolCalls: 0,
    spawnCalls: 0,
    compactions: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    thinkingChars: 0,
    textChars: 0,
    errors: 0,
  };
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (ev.type === "tool_execution_start") {
      metrics.toolCalls++;
      if (ev.toolName === "spawn_subagent") metrics.spawnCalls++;
    } else if (ev.type === "compaction_end") {
      metrics.compactions++;
    } else if (ev.type === "error") {
      metrics.errors++;
    } else if (ev.type === "message_end" && ev.message?.role === "assistant") {
      metrics.turns++;
      const usage = ev.message.usage ?? {};
      metrics.inputTokens +=
        (Number(usage.input) || 0) +
        (Number(usage.cacheRead) || 0) +
        (Number(usage.cacheWrite) || 0);
      metrics.outputTokens += Number(usage.output) || 0;
      metrics.reasoningTokens += Number(usage.reasoning) || 0;
      for (const block of ev.message.content ?? []) {
        if (block?.type === "thinking") metrics.thinkingChars += String(block.thinking ?? "").length;
        if (block?.type === "text") metrics.textChars += String(block.text ?? "").length;
      }
    }
  }
  return metrics;
}

function addMetrics(a, b) {
  for (const key of Object.keys(a)) a[key] += b[key] ?? 0;
  return a;
}

async function collectMetrics(runDir, arm) {
  const topText = await readFile(path.join(runDir, "top.jsonl"), "utf8").catch(() => "");
  const top = parseJsonlMetrics(topText);
  const total = { ...top };
  let childCount = 0;
  const debugDir = path.join(runDir, "debug");
  if (arm === "orchestrator" && existsSync(debugDir)) {
    const files = await readdir(debugDir);
    for (const file of files) {
      if (file.endsWith(".jsonl")) {
        const text = await readFile(path.join(debugDir, file), "utf8").catch(() => "");
        addMetrics(total, parseJsonlMetrics(text));
      } else if (file.endsWith(".meta.json")) {
        childCount++;
      }
    }
  }
  return { top, total, childCount };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const suite = SUITES[opts.suite];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(opts.out, `${opts.suite}-${opts.arm}-s${opts.seed}-${stamp}`);
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pi-orch-bench-"));
  const workDir = path.join(tempRoot, "work");
  const debugDir = path.join(runDir, "debug");
  const agentDir = path.join(runDir, "agent");
  const snapshotDir = path.join(runDir, "snapshot");
  await mkdir(runDir, { recursive: true });
  if (suite.snapshotRepo) {
    await copyReviewSnapshot(snapshotDir);
    await cp(snapshotDir, workDir, { recursive: true });
    const repoNodeModules = path.join(REPO, "node_modules");
    if (existsSync(repoNodeModules)) {
      await symlink(
        repoNodeModules,
        path.join(workDir, "node_modules"),
        process.platform === "win32" ? "junction" : "dir",
      ).catch(() => {});
    }
  } else {
    await cp(suite.taskDir, workDir, { recursive: true });
  }
  await ensureAgentDir(agentDir, opts.model);

  if (opts.arm === "orchestrator") {
    await mkdir(path.join(workDir, ".pi"), { recursive: true });
    await writeFile(
      path.join(workDir, ".pi/orchestrator.json"),
      JSON.stringify(
        {
          model: "inherit",
          thinking: opts.thinking,
          ...suite.orchestratorConfig,
          serial: opts.serial ?? suite.orchestratorConfig.serial,
          maxConcurrency:
            opts.maxConcurrency ?? suite.orchestratorConfig.maxConcurrency,
          debugDir,
        },
        null,
        2,
      ),
    );
  }

  const args = [
    "--agent-dir",
    agentDir,
    "--no-extensions",
    ...(opts.arm === "orchestrator"
      ? ["-e", ORCHESTRATOR_EXT, "--orchestrator"]
      : []),
    "--no-session",
    "--offline",
    "--no-mcp",
    "--approve",
    "--mode",
    "json",
    "--model",
    opts.model,
    "--thinking",
    opts.thinking,
    "--print",
    suite.prompt,
  ];

  console.log(`[run] suite=${opts.suite} arm=${opts.arm} seed=${opts.seed} dir=${runDir}`);
  const reporter = opts.progress ? createProgressReporter({ debugDir, arm: opts.arm }) : null;
  const run = await runProcess({
    command: "pi",
    args,
    cwd: workDir,
    env: {},
    timeoutMs: opts.timeoutMs,
    onStdout: reporter?.onStdout,
    onStderr: reporter?.onStderr,
  });
  await reporter?.stop();
  await writeFile(path.join(runDir, "top.jsonl"), run.stdout);
  await writeFile(path.join(runDir, "top.stderr"), run.stderr);

  let visible = null;
  let hidden = null;
  let modified = false;

  if (suite.snapshotRepo) {
    const diff = spawnSync(
      "diff",
      ["-ruN", "--exclude=node_modules", "--exclude=.pi", snapshotDir, workDir],
      { encoding: "utf8" },
    );
    await writeFile(path.join(runDir, "diff.patch"), diff.stdout ?? "");
    modified = (diff.stdout ?? "")
      .split("\n")
      .some((line) => line.startsWith("diff "));
  } else {
    const visibleRun = spawnSync("npm", ["test"], { cwd: workDir, encoding: "utf8" });
    await writeFile(path.join(runDir, "visible-test.log"), `${visibleRun.stdout}\n${visibleRun.stderr}`);
    const visibleTap = parseTap(`${visibleRun.stdout}\n${visibleRun.stderr}`);
    visible = { status: visibleRun.status, ...visibleTap };

    await cp(suite.hiddenFile, path.join(workDir, "test/zz-hidden.test.js"));
    const hiddenRun = spawnSync("node", ["--test", "test/zz-hidden.test.js"], {
      cwd: workDir,
      encoding: "utf8",
    });
    await writeFile(path.join(runDir, "hidden-test.log"), `${hiddenRun.stdout}\n${hiddenRun.stderr}`);
    const hiddenTap = parseTap(`${hiddenRun.stdout}\n${hiddenRun.stderr}`);
    hidden = { status: hiddenRun.status, ...hiddenTap };

    const diff = spawnSync("diff", ["-ruN", suite.taskDir, workDir], { encoding: "utf8" });
    await writeFile(path.join(runDir, "diff.patch"), diff.stdout ?? "");
  }

  const metrics = await collectMetrics(runDir, opts.arm);
  const result = {
    suite: opts.suite,
    arm: opts.arm,
    seed: opts.seed,
    model: opts.model,
    thinking: opts.thinking,
    serial: opts.serial ?? suite.orchestratorConfig.serial,
    maxConcurrency:
      opts.maxConcurrency ?? suite.orchestratorConfig.maxConcurrency,
    runDir,
    wallMs: run.wallMs,
    exitCode: run.code,
    signal: run.signal,
    timedOut: run.timedOut,
    visible,
    hidden,
    modified,
    metrics,
  };
  await writeFile(path.join(runDir, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));

  if (!opts.keep) {
    // Keep logs/diff/results; remove the temporary working copy.
    await rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
