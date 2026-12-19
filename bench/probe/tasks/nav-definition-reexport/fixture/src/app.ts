import { parse } from "./index.ts";

export function load(input: string): string {
  const cfg = parse(input);
  return `${cfg.host}:${cfg.port}`;
}
