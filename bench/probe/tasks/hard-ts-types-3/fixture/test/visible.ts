import type { DeepMutable, Tuple, Split, Join, Length, Path, Get } from "../src/types";

type Obj = { a: { b: string }; c: number };

const t: Tuple<string, number> = ["a", 1];
const s: Split<"a,b", ","> = ["a", "b"];
const j: Join<["a", "b"], "-"> = "a-b";
const l: Length<[1, 2, 3]> = 3;
const p: Path<Obj> = "a.b";
const v: Get<Obj, "a.b"> = "hello";
const m: DeepMutable<{ readonly a: { readonly b: number[] } }> = { a: { b: [1] } };
m.a.b.push(2);
