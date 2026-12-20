import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export default async function setup(ws) {
  const lines = [
    "from src.factory import create_render_context, get_secondary_renderer",
    "",
  ];
  for (let i = 0; i < 20; i++) {
    const n = String(i).padStart(2, "0");
    lines.push(`def view${n}(s: str) -> str:`);
    lines.push("    ctx = create_render_context()");
    if (i === 17) {
      lines.push("    return ctx.fallback.render(s) + ctx.markup.render(s) + ctx.renderer.render(s)");
    } else {
      lines.push("    sec = get_secondary_renderer()");
      lines.push("    return sec.render(s) + ctx.fallback.render(s) + ctx.markup.render(s)");
    }
    lines.push("");
  }
  await mkdir(path.join(ws, "src"), { recursive: true });
  await writeFile(path.join(ws, "src/views.py"), lines.join("\n"));
}
