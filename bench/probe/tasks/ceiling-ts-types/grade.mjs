import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;
const tsc = "node_modules/.bin/tsc";

const check = spawnSync(tsc, ["--noEmit"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (check.status !== 0) { pass = false; detail.push(`tsc --noEmit failed: ${(check.stdout + check.stderr).slice(-400)}`); }

writeFileSync(".hidden-types.ts", `
import type { DeepReadonly, DeepPartial, Path, Get } from "./src/types";

type T = { a: { b: string; c: number }; d: boolean };
const p1: Path<T> = "a.b";
const p2: Path<T> = "a.c";
const p3: Path<T> = "d";
// @ts-expect-error
const bad: Path<T> = "a.z";
const v1: Get<T, "a.b"> = "hello";
const v2: Get<T, "a.c"> = 42;
const v3: Get<T, "d"> = true;
// @ts-expect-error
const bad2: Get<T, "a.b"> = 123;

type R = DeepReadonly<{ a: { b: number[] } }>;
const r: R = { a: { b: [1, 2] } };
// @ts-expect-error
r.a.b.push(3);
// @ts-expect-error
r.a = { b: [] };

type P = DeepPartial<{ a: { b: number }; c: string }>;
const part1: P = { a: {} };
const part2: P = { c: "x" };
`);
const hidden = spawnSync(tsc, ["--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", "--skipLibCheck", ".hidden-types.ts"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden-types.ts", { force: true });
if (hidden.status !== 0) { pass = false; detail.push(`hidden types failed: ${(hidden.stdout + hidden.stderr).slice(-800)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
