import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export default async function setup(ws) {
  const dirs = 40;
  const perDir = 20;
  const body = [
    "export function process(input) { return input + 1; }",
    "export function handle(input) { return input * 2; }",
    "export function transform(input) { return input - 3; }",
    "export function compute(input) { return input + 4; }",
    "export function finalize(input) { return input * 5; }",
    "export function run(input) { return input; }",
  ].join("\n");
  for (let d = 0; d < dirs; d++) {
    const dir = path.join(ws, "src/features", `mod${String(d).padStart(2, "0")}`);
    await mkdir(dir, { recursive: true });
    for (let f = 0; f < perDir; f++) {
      const idx = d * perDir + f;
      await writeFile(
        path.join(dir, `file${String(f).padStart(2, "0")}.js`),
        `${body}\nexport const id = ${idx};\n`,
      );
    }
  }
}
