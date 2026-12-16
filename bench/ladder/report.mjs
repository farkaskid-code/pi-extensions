#!/usr/bin/env node
// Aggregate ladder results into a stock-vs-agents comparison.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const resultsDir = arg("--results", path.join(HERE, "results"));
const ladderPath = arg("--ladder", path.join(HERE, "ladder.json"));
const configs = arg("--configs", "stock,agents").split(",");
const ladder = JSON.parse(await readFile(ladderPath, "utf8"));

const files = (await readdir(resultsDir)).filter((f) => f.endsWith(".result.json"));
const results = [];
for (const f of files) {
  results.push(JSON.parse(await readFile(path.join(resultsDir, f), "utf8")));
}

const by = new Map();
for (const r of results) {
  const key = `${r.config}|${r.task}`;
  if (!by.has(key)) by.set(key, []);
  by.get(key).push(r);
}

function agg(config, task) {
  const arr = by.get(`${config}|${task}`) || [];
  if (!arr.length) return null;
  const n = arr.length;
  const sum = (fn) => arr.reduce((s, r) => s + fn(r), 0);
  return {
    runs: n,
    passRate: sum((r) => (r.pass ? 1 : 0)) / n,
    promptTokens: sum((r) => r.metrics.promptTokens) / n,
    outputTokens: sum((r) => r.metrics.outputTokens) / n,
    reasoningTokens: sum((r) => r.metrics.reasoningTokens) / n,
    turns: sum((r) => r.metrics.turns) / n,
    toolCalls: sum((r) => r.metrics.toolCalls) / n,
    wallMs: sum((r) => r.wallMs) / n,
  };
}

const fmt = (n) => (n == null ? "-" : Math.round(n).toLocaleString("en-US"));
const pct = (x) => (x == null ? "-" : `${Math.round(x * 100)}%`);
const sec = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(1)}s`);

console.log("=== Pass rate ===");
console.log(
  ["L", "type", "task", ...configs].map((s) => s.padEnd(22)).join(" "),
);
for (const rung of ladder) {
  const cells = [
    String(rung.level),
    rung.type,
    rung.task,
    ...configs.map((c) => {
      const a = agg(c, rung.task);
      return a ? `${pct(a.passRate)} (${a.runs})` : "-";
    }),
  ];
  console.log(cells.map((s) => s.padEnd(22)).join(" "));
}

console.log("\n=== Cost (avg per run) ===");
const header = ["L", "type", "task"];
for (const c of configs) header.push(`${c} prompt`, `${c} out`, `${c} turns`, `${c} wall`);
console.log(header.map((s) => s.padEnd(16)).join(" "));
for (const rung of ladder) {
  const cells = [String(rung.level), rung.type, rung.task];
  for (const c of configs) {
    const a = agg(c, rung.task);
    cells.push(
      a ? fmt(a.promptTokens) : "-",
      a ? fmt(a.outputTokens) : "-",
      a ? a.turns.toFixed(1) : "-",
      a ? sec(a.wallMs) : "-",
    );
  }
  console.log(cells.map((s) => s.padEnd(16)).join(" "));
}

console.log("\n=== Aggregate ===");
for (const c of configs) {
  const rungs = ladder.map((r) => agg(c, r.task)).filter(Boolean);
  if (!rungs.length) continue;
  const total = (k) => rungs.reduce((s, a) => s + a[k], 0);
  const passes = rungs.reduce((s, a) => s + a.passRate, 0);
  const prompt = total("promptTokens");
  const out = total("outputTokens");
  const wall = total("wallMs");
  console.log(
    `${c.padEnd(8)} pass=${passes.toFixed(1)}/${rungs.length} ` +
    `promptTok=${fmt(prompt)} outTok=${fmt(out)} turns=${total("turns").toFixed(1)} ` +
    `wall=${sec(wall)} promptTok/pass=${fmt(prompt / Math.max(passes, 1))}`,
  );
}

console.log("\n=== By type ===");
for (const c of configs) {
  for (const type of ["coding", "reasoning"]) {
    const rungs = ladder.filter((r) => r.type === type).map((r) => agg(c, r.task)).filter(Boolean);
    if (!rungs.length) continue;
    const prompt = rungs.reduce((s, a) => s + a.promptTokens, 0);
    const out = rungs.reduce((s, a) => s + a.outputTokens, 0);
    const wall = rungs.reduce((s, a) => s + a.wallMs, 0);
    const passes = rungs.reduce((s, a) => s + a.passRate, 0);
    console.log(
      `${c.padEnd(8)} ${type.padEnd(10)} pass=${passes.toFixed(1)}/${rungs.length} ` +
      `promptTok=${fmt(prompt)} outTok=${fmt(out)} wall=${sec(wall)}`,
    );
  }
}
