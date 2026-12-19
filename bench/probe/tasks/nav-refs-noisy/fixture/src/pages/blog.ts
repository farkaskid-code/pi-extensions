import { createRenderContext } from "../factory.ts";

export function renderBlog(post: string): string {
  const ctx = createRenderContext();
  const alt = ctx.fallback.render(post);
  return ctx.renderer.render(post) + alt;
}
