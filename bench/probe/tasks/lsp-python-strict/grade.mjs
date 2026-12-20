import { writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const detail = [];
let pass = true;

const pyright = spawnSync("basedpyright", ["--level", "error"], { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL" });
if (pyright.status !== 0) { pass = false; detail.push(`basedpyright failed: ${(pyright.stdout + pyright.stderr).slice(-500)}`); }

const tests = spawnSync("python3", ["-m", "unittest", "discover", "-s", "test", "-t", "."], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
if (tests.status !== 0) { pass = false; detail.push(`unittest failed: ${(tests.stdout + tests.stderr).slice(-400)}`); }

writeFileSync("_hidden_typecheck.py", `from __future__ import annotations
from typing import assert_type
from src.pipeline import fatal_errors, group_by_key, is_fatal_error, render_all, summarize_event, total_revenue
from src.types import ClickEvent, ErrorEvent, Event

clicks: list[ClickEvent] = [{"type": "click", "target": "ok", "x": 1, "y": 2}]
assert_type(total_revenue(clicks, "USD"), int)
assert_type(fatal_errors(clicks), list[ErrorEvent])
grouped = group_by_key(clicks, lambda c: c["x"])
assert_type(grouped, dict[int, list[ClickEvent]])

class F:
    def format(self, item: Event) -> str:
        return summarize_event(item)

assert_type(render_all(clicks, F()), list[str])
ev: Event = clicks[0]
if is_fatal_error(ev):
    assert_type(ev, ErrorEvent)
`);
const hiddenType = spawnSync("basedpyright", ["--level", "error", "_hidden_typecheck.py"], { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL" });
const hiddenRun = spawnSync("python3", ["_hidden_typecheck.py"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
rmSync("_hidden_typecheck.py", { force: true });
if (hiddenType.status !== 0) { pass = false; detail.push(`hidden typecheck failed: ${(hiddenType.stdout + hiddenType.stderr).slice(-500)}`); }
if (hiddenRun.status !== 0) { pass = false; detail.push(`hidden runtime failed: ${(hiddenRun.stdout + hiddenRun.stderr).slice(-300)}`); }

console.log(JSON.stringify({ pass, detail: detail.join("; ") || "all checks passed" }));
process.exit(pass ? 0 : 1);
