import { runStage as execute } from "./pipeline/stage1.ts";

export function main(x: number): number {
  return execute(x) + 1;
}
