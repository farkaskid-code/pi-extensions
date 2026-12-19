import { createRenderContext, getPrimaryRenderer } from "../factory.ts";

export function renderDocs(doc: string): string {
  const ctx = createRenderContext();
  const m = ctx.markup.render(doc);
  const x = ctx.xml.render(doc);
  return getPrimaryRenderer().render(doc) + m + x;
}
