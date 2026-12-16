import { readFileSync } from "node:fs";

export function loadMode() {
  return JSON.parse(readFileSync("build/config.json", "utf8")).mode;
}
