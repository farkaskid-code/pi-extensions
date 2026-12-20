import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default async function setup(ws) {
  const repo = path.resolve(here, "../../../..");
  await symlink(path.join(repo, "node_modules"), path.join(ws, "node_modules"), "dir");
  const viewsDir = path.join(ws, "src/views");
  await mkdir(viewsDir, { recursive: true });
  for (let i = 0; i < 60; i++) {
    const n = String(i).padStart(2, "0");
    let content;
    if (i === 37) {
      content = [
        `import { createRenderContext } from "../factory.ts";`,
        ``,
        `export function view${n}(s: string): string {`,
        `  const ctx = createRenderContext();`,
        `  const a = ctx.fallback.render(s);`,
        `  const b = ctx.markup.render(s);`,
        `  return a + b + ctx.renderer.render(s);`,
        `}`,
        ``,
      ].join("\n");
    } else {
      content = [
        `import { createRenderContext, getSecondaryRenderer } from "../factory.ts";`,
        ``,
        `export function view${n}(s: string): string {`,
        `  const ctx = createRenderContext();`,
        `  const sec = getSecondaryRenderer();`,
        `  return sec.render(s) + ctx.fallback.render(s) + ctx.markup.render(s) + ctx.xml.render(s);`,
        `}`,
        ``,
      ].join("\n");
    }
    await writeFile(path.join(viewsDir, `view${n}.ts`), content);
  }
}
