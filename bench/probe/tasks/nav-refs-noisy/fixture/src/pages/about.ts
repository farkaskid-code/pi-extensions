import { getPrimaryRenderer, getSecondaryRenderer } from "../factory.ts";

export function renderAbout(body: string): string {
  const primary = getPrimaryRenderer();
  const secondary = getSecondaryRenderer();
  return primary.render(body) + secondary.render(body);
}
