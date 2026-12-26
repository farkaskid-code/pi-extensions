import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;
const tsc = "node_modules/.bin/tsc";

const check = spawnSync(tsc, ["--noEmit"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (check.status !== 0) { pass = false; detail.push(`tsc --noEmit failed: ${(check.stdout + check.stderr).slice(-400)}`); }

writeFileSync(".hidden-types.ts", `
import type {
  DeepMutable, Tuple, UnionToIntersection, Split, Join, Replace, Trim,
  Length, Push, Pop, Reverse, Flatten, Path, Get,
} from "./src/types";

type M = DeepMutable<{ readonly a: { readonly b: readonly number[] } }>;
const m: M = { a: { b: [1] } };
m.a.b.push(2);
m.a = { b: [] };

const t: Tuple<string, number> = ["a", 1];
// @ts-expect-error
const badT: Tuple<string, number> = [1, "a"];

type U = UnionToIntersection<{ a: 1 } | { b: 2 }>;
const u: U = { a: 1, b: 2 };

const s1: Split<"a,b,c", ","> = ["a", "b", "c"];
const s2: Split<"abc", ","> = ["abc"];
const j1: Join<["a", "b", "c"], "-"> = "a-b-c";
const j2: Join<[], "-"> = "";

const r1: Replace<"a-b-c", "-", "_"> = "a_b-c";
const r2: Replace<"abc", "x", "y"> = "abc";
const tr: Trim<"  hi \\n"> = "hi";

const l: Length<[1, 2, 3]> = 3;
const pu: Push<[1, 2], 3> = [1, 2, 3];
const po: Pop<[1, 2, 3]> = [1, 2];
const rev: Reverse<[1, 2, 3]> = [3, 2, 1];
const fl: Flatten<[1, [2, 3], [4]]> = [1, 2, 3, 4];

type T = { a: { b: string; c: number }; d: boolean };
const p1: Path<T> = "a.b";
const p2: Path<T> = "a.c";
const p3: Path<T> = "d";
// @ts-expect-error
const badP: Path<T> = "a.z";
const v1: Get<T, "a.b"> = "hello";
const v2: Get<T, "a.c"> = 42;
const v3: Get<T, "d"> = true;
// @ts-expect-error
const badV: Get<T, "a.b"> = 123;
`);
const hidden = spawnSync(tsc, ["--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", "--skipLibCheck", ".hidden-types.ts"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync(".hidden-types.ts", { force: true });
if (hidden.status !== 0) { pass = false; detail.push(`hidden types failed: ${(hidden.stdout + hidden.stderr).slice(-1200)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
