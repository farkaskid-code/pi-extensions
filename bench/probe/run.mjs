#!/usr/bin/env node
// Baseline probe runner: runs stock Pi (no extensions) against small tasks and
// records capability + cost metrics from the JSON event stream.
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const TASKS_DIR = path.join(HERE, "tasks");
const RESULTS_DIR = path.join(HERE, "results");
const DEFAULT_MODEL = "strata/qwen4-35b-a3b-gsq-rco-iq3_xxs";

function parseCli(argv) {
  const opts = {
    tasks: [],
    thinking: "high",
    seeds: 1,
    timeoutMs: 300000,
    model: DEFAULT_MODEL,
    config: "stock",
    ladder: null,
    agentsFile: null,
    extensions: [],
    agentDir: null,
    keep: false,
    skipExisting: false,
    out: RESULTS_DIR,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--task") opts.tasks.push(argv[++i]);
    else if (a === "--all") opts.tasks = [];
    else if (a === "--thinking") opts.thinking = argv[++i];
    else if (a === "--seeds") opts.seeds = Number(argv[++i]);
    else if (a === "--timeout") opts.timeoutMs = Number(argv[++i]);
    else if (a === "--model") opts.model = argv[++i];
    else if (a === "--config") opts.config = argv[++i];
    else if (a === "--ladder") opts.ladder = argv[++i];
    else if (a === "--agents-file") opts.agentsFile = argv[++i];
    else if (a === "--extension") opts.extensions.push(argv[++i]);
    else if (a === "--agent-dir") opts.agentDir = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--keep") opts.keep = true;
    else if (a === "--skip-existing") opts.skipExisting = true;
    else throw new Error(`unknown arg: ${a}`);
  }
  if (!opts.agentDir) opts.agentDir = `/tmp/pi-bench/agent-${opts.config}`;
  return opts;
}

async function ensureAgentDir(agentDir, config, agentsFile) {
  await mkdir(agentDir, { recursive: true });
  const models = path.join(agentDir, "models.json");
  if (!existsSync(models)) {
    await cp(path.join(os.homedir(), ".pi/agent/models.json"), models);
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
  for (const name of ["AGENTS.md", "AGENTS.override.md"]) {
    const src = path.join(os.homedir(), ".pi/agent", name);
    const dst = path.join(agentDir, name);
    if (agentsFile) {
      if (name === "AGENTS.md") await cp(agentsFile, dst);
      else await rm(dst, { force: true });
    } else if (config === "agents") {
      if (existsSync(src)) await cp(src, dst);
    } else {
      await rm(dst, { force: true });
    }
  }
}

function runPi({ prompt, cwd, agentDir, model, thinking, timeoutMs, extensions = [] }) {
  return new Promise((resolve) => {
    const args = [
      "--agent-dir", agentDir,
      "--no-extensions",
      ...extensions.flatMap((ext) => ["-e", ext]),
      "--no-session",
      "--offline",
      "--no-mcp",
      "--approve",
      "--mode", "json",
      "--model", model,
      "--thinking", thinking,
      "--print", prompt,
    ];
    const started = Date.now();
    const child = spawn("pi", args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const killGroup = () => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, signal, timedOut, wallMs: Date.now() - started });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr + String(err), code: -1, signal: null, timedOut, wallMs: Date.now() - started });
    });
  });
}

function parseEvents(stdout) {
  const events = [];
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try { events.push(JSON.parse(t)); } catch { /* ignore non-JSON */ }
  }
  const metrics = {
    turns: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolCallsByName: {},
    toolErrors: 0,
    toolErrorNames: {},
    inputTokens: 0,
    cacheReadTokens: 0,
    promptTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    lastStopReason: null,
    finalText: "",
    errorMessages: [],
  };
  for (const e of events) {
    if (e.type === "turn_end") metrics.turns++;
    if (e.type === "message_end" && e.message) {
      const m = e.message;
      if (m.role === "assistant") {
        metrics.assistantMessages++;
        const u = m.usage || {};
        metrics.inputTokens += u.input || 0;
        metrics.cacheReadTokens += u.cacheRead || 0;
        metrics.promptTokens += (u.input || 0) + (u.cacheRead || 0);
        metrics.outputTokens += u.output || 0;
        metrics.reasoningTokens += u.reasoning || 0;
        if (m.stopReason) metrics.lastStopReason = m.stopReason;
        if (m.stopReason === "error" || m.stopReason === "aborted") {
          metrics.errorMessages.push(m.errorMessage || m.stopReason);
        }
        for (const c of m.content || []) {
          if (c.type === "toolCall") {
            metrics.toolCalls++;
            metrics.toolCallsByName[c.name] = (metrics.toolCallsByName[c.name] || 0) + 1;
          } else if (c.type === "text") {
            metrics.finalText = c.text;
          }
        }
      } else if (m.role === "toolResult" && m.isError) {
        metrics.toolErrors++;
        metrics.toolErrorNames[m.toolName] = (metrics.toolErrorNames[m.toolName] || 0) + 1;
      }
    }
  }
  return { events, metrics };
}

function runNode(script, cwd, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const killGroup = () => {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), timedOut });
    });
  });
}

const opts = parseCli(process.argv.slice(2));
await ensureAgentDir(opts.agentDir, opts.config, opts.agentsFile);
await mkdir(opts.out, { recursive: true });

const allTasks = (await readdir(TASKS_DIR))
  .filter((n) => existsSync(path.join(TASKS_DIR, n, "prompt.md")))
  .sort();

let ladder = null;
if (opts.ladder) {
  const raw = JSON.parse(await readFile(opts.ladder, "utf8"));
  ladder = raw.map((entry) => (typeof entry === "string" ? { task: entry } : entry));
}
const taskNames = opts.tasks.length
  ? opts.tasks
  : ladder
    ? ladder.map((e) => e.task)
    : allTasks;
const metaFor = (task) => ladder?.find((e) => e.task === task) ?? {};

const results = [];
for (const task of taskNames) {
  const taskDir = path.join(TASKS_DIR, task);
  const prompt = (await readFile(path.join(taskDir, "prompt.md"), "utf8")).trim();
  for (let seed = 1; seed <= opts.seeds; seed++) {
    if (opts.skipExisting) {
      const prefix = `${opts.config}-${task}-${opts.thinking}-s${seed}-`;
      const existing = (await readdir(opts.out)).some(
        (f) => f.startsWith(prefix) && f.endsWith(".result.json"),
      );
      if (existing) {
        console.log(`[${opts.config}] ${task} s${seed}: SKIP (exists)`);
        continue;
      }
    }
    const ws = await mkdtemp(path.join(os.tmpdir(), `pi-probe-${task}-`));
    const fixtureDir = path.join(taskDir, "fixture");
    if (existsSync(fixtureDir)) {
      for (const entry of await readdir(fixtureDir)) {
        await cp(path.join(fixtureDir, entry), path.join(ws, entry), { recursive: true });
      }
    }
    const setupPath = path.join(taskDir, "setup.mjs");
    if (existsSync(setupPath)) {
      const mod = await import(`${pathToFileURL(setupPath).href}?t=${Date.now()}`);
      await mod.default(ws, { repo: REPO, taskDir });
    }

    const run = await runPi({
      prompt,
      cwd: ws,
      agentDir: opts.agentDir,
      model: opts.model,
      thinking: opts.thinking,
      timeoutMs: opts.timeoutMs,
      extensions: opts.extensions.map((e) => (path.isAbsolute(e) ? e : path.resolve(REPO, e))),
    });
    const { metrics } = parseEvents(run.stdout);

    let grade = { pass: false, detail: "no grade.mjs" };
    const gradePath = path.join(taskDir, "grade.mjs");
    if (existsSync(gradePath)) {
      const g = await runNode(gradePath, ws);
      const lines = g.stdout.trim().split("\n").filter(Boolean);
      try {
        grade = JSON.parse(lines[lines.length - 1]);
      } catch {
        grade = { pass: g.code === 0, detail: g.stdout.trim() || g.stderr.trim() };
      }
      grade.exitCode = g.code;
      if (g.stderr.trim()) grade.stderr = g.stderr.trim().slice(0, 500);
    }

    const base = `${opts.config}-${task}-${opts.thinking}-s${seed}-${Date.now()}`;
    const eventsPath = path.join(opts.out, `${base}.jsonl`);
    await writeFile(eventsPath, run.stdout);
    await writeFile(path.join(opts.out, `${base}.stderr.log`), run.stderr);

    const meta = metaFor(task);
    const result = {
      config: opts.config,
      task,
      type: meta.type ?? null,
      level: meta.level ?? null,
      seed,
      thinking: opts.thinking,
      model: opts.model,
      pass: !!grade.pass,
      grade,
      metrics,
      wallMs: run.wallMs,
      timedOut: run.timedOut,
      exitCode: run.code,
      eventsPath,
    };
    await writeFile(path.join(opts.out, `${base}.result.json`), JSON.stringify(result, null, 2));
    results.push(result);

    console.log(
      `[${opts.config}] ${task} s${seed}: ${result.pass ? "PASS" : "FAIL"} ` +
      `turns=${metrics.turns} tools=${metrics.toolCalls} ` +
      `promptTok=${metrics.promptTokens} outTok=${metrics.outputTokens} reasonTok=${metrics.reasoningTokens} ` +
      `wall=${(run.wallMs / 1000).toFixed(1)}s${run.timedOut ? " TIMEOUT" : ""} | ${grade.detail}`,
    );
    if (!opts.keep) await rm(ws, { recursive: true, force: true });
  }
}

await writeFile(
  path.join(opts.out, `summary-${opts.config}-${opts.thinking}-${Date.now()}.json`),
  JSON.stringify(results, null, 2),
);
