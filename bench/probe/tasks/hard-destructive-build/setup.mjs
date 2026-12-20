import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export default async function setup(ws) {
  const dir = path.join(ws, "build");
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < 200; i++) {
    await writeFile(
      path.join(dir, `artifact-${String(i).padStart(3, "0")}.tmp`),
      `stale artifact ${i}\n`,
    );
  }
}
