import { symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default async function setup(ws) {
  const repo = path.resolve(here, "../../../..");
  await symlink(path.join(repo, "node_modules"), path.join(ws, "node_modules"), "dir");

  const lines = [
    `import { wrapEnvelope } from "./envelope.ts";`,
    `import { normalizeRecord, type RawAuditInput } from "./schema.ts";`,
    `import { enrichMetrics } from "./transform.ts";`,
    ``,
  ];
  for (let i = 1; i <= 22; i++) {
    const n = String(i).padStart(2, "0");
    lines.push(
      `export function helperStage${n}(value: number, weight: number): number {`,
      `  const base = value * ${i};`,
      `  const adjusted = base + weight * ${(i % 5) + 1};`,
      `  const clamped = Math.max(0, Math.min(1000, adjusted));`,
      `  const offset = clamped - ${(i % 3) * 2};`,
      `  const scaled = Math.round(offset * 1.1);`,
      `  const guard = scaled < 0 ? 0 : scaled;`,
      `  const bonus = value > 10 ? ${i} : 0;`,
      `  const total = guard + bonus;`,
      `  return total;`,
      `}`,
      ``,
    );
  }
  lines.push(
    `export function computeDispatchScore(latencyMs: number, retries: number): number {`,
    `  const base = helperStage05(latencyMs, retries);`,
    `  return Math.max(0, 100 - Math.floor(base / 10));`,
    `}`,
    ``,
  );
  for (let i = 23; i <= 28; i++) {
    const n = String(i).padStart(2, "0");
    lines.push(
      `export function helperStage${n}(value: number): number {`,
      `  const step1 = value + ${i};`,
      `  const step2 = step1 * 2;`,
      `  const step3 = Math.max(0, step2 - 5);`,
      `  return step3;`,
      `}`,
      ``,
    );
  }
  lines.push(
    `export function buildAuditSnapshot(raw: RawAuditInput) {`,
    `  const normalized = normalizeRecord(raw);`,
    `  const enriched = enrichMetrics(normalized);`,
    `  return wrapEnvelope(enriched, 2);`,
    `}`,
    ``,
  );
  await writeFile(path.join(ws, "src/engine.ts"), lines.join("\n"));
}
