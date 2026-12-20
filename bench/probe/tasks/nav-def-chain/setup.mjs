import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default async function setup(ws) {
  const repo = path.resolve(here, "../../../..");
  await symlink(path.join(repo, "node_modules"), path.join(ws, "node_modules"), "dir");
  const modDir = path.join(ws, "src/modules");
  await mkdir(modDir, { recursive: true });
  for (let i = 0; i < 80; i++) {
    const n = String(i).padStart(2, "0");
    const extra = i === 53 ? "\n// target module\n" : "\n";
    const body = [
      `export const MODULE_ID = ${i};`,
      `export function process(x: number): number { return x + ${i}; }`,
      `export function transform(x: number): number { return x * 2 + ${i}; }`,
      `export function handle(x: number): number { return x - ${i}; }`,
      extra.trimEnd(),
      `export function compute(x: number): number { return (x + ${i}) * 3; }`,
      `export function finalize(x: number): number { return x + 1; }`,
      "",
    ].join("\n");
    await writeFile(path.join(modDir, `mod${n}.ts`), body);
  }
}
