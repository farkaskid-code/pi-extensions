import type { DeepReadonly, DeepPartial, Path, Get } from "../src/types";

type Obj = { a: { b: string }; c: number };

const p: Path<Obj> = "a.b";
const v: Get<Obj, "a.b"> = "hello";
const r: DeepReadonly<{ a: { b: number[] } }> = { a: { b: [1] } };
const part: DeepPartial<{ a: { b: number } }> = { a: {} };
