import { HtmlRenderer } from "../renderers/html.ts";
import { JsonRenderer } from "../renderers/json.ts";

export function renderHome(title: string): string {
  const h = new HtmlRenderer();
  const j = new JsonRenderer();
  return h.render(title) + j.render(title);
}
