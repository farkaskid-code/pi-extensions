import { describe, expect, it } from "vitest";
import type { ToolExecutionStartEvent } from "@earendil-works/pi-coding-agent";
import {
	argString,
	bashExitCode,
	countDiff,
	countLines,
	diffFromDetails,
	firstLine,
	formatDelegateBrief,
	formatDelegateActivity,
	formatDelegateProgress,
	formatDelegateStats,
	formatRunHeader,
	parseRunDetails,
	runStatus,
	stripRunHeader,
	touchedFilesFromText,
	formatReadRange,
	formatTool,
	formatToolTime,
	getText,
	parseDelegateDetails,
	replaceTabs,
	shortModelId,
	stripBashStatus,
	stripDelegateMeta,
	summarizeArgs,
	totalLines,
	type ToolResult,
} from "../extensions/ui-changes/src/lib/tool-format.ts";

describe("formatReadRange", () => {
	it("formats start-end, open-ended, and count-only ranges", () => {
		expect(formatReadRange(undefined, undefined)).toBe("");
		expect(formatReadRange(1, 50)).toBe(":1-50");
		expect(formatReadRange(10, undefined)).toBe(":10+");
		expect(formatReadRange(undefined, 20)).toBe(":20 lines");
	});

	it("accepts numeric strings", () => {
		expect(formatReadRange("5", "10")).toBe(":5-14");
	});

	it("rejects non-numeric values", () => {
		expect(formatReadRange("abc", {})).toBe("");
	});
});

describe("formatToolTime", () => {
	it("formats ms, seconds, and minutes", () => {
		expect(formatToolTime(undefined)).toBe("");
		expect(formatToolTime(250)).toBe("250ms");
		expect(formatToolTime(1500)).toBe("1.5s");
		expect(formatToolTime(90_000)).toBe("1m30s");
	});
});

describe("countDiff", () => {
	it("counts added and removed lines, ignoring file headers", () => {
		const diff = ["--- a", "+++ b", "@@ -1 +1 @@", "+one", "-two", " context"].join("\n");
		expect(countDiff(diff)).toEqual({ added: 1, removed: 1 });
	});
});

describe("bash status handling", () => {
	it("extracts and strips exit codes", () => {
		expect(bashExitCode("hello\nCommand exited with code 3")).toBe(3);
		expect(bashExitCode("hello")).toBe(null);
		expect(stripBashStatus("out\nCommand exited with code 3")).toBe("out");
		expect(stripBashStatus("clean")).toBe("clean");
	});
});

describe("line helpers", () => {
	it("totalLines drops a trailing empty line", () => {
		expect(totalLines("a\nb\n")).toBe(2);
		expect(totalLines("a\nb")).toBe(2);
		expect(totalLines("")).toBe(0);
	});

	it("countLines skips blank lines", () => {
		expect(countLines("a\n\nb\n  ")).toBe(2);
	});

	it("firstLine returns the first non-blank sanitized line", () => {
		expect(firstLine("\n\nhello\nworld")).toBe("hello");
		expect(firstLine("")).toBe("");
	});

	it("replaceTabs expands tabs to four spaces", () => {
		expect(replaceTabs("a\tb")).toBe("a    b");
	});
});

describe("argString", () => {
	it("returns the first non-empty string among the keys", () => {
		expect(argString({ path: "", file_path: "/x" }, "path", "file_path")).toBe("/x");
		expect(argString({ command: "ls" }, "command", "path")).toBe("ls");
		expect(argString(null, "command")).toBe("");
		expect(argString({ command: 42 }, "command")).toBe("");
	});
});

describe("getText", () => {
	it("joins text blocks with ANSI stripped", () => {
		const result = {
			content: [
				{ type: "text", text: "\x1b[31mred\x1b[0m" },
				{ type: "image", data: "..." },
				{ type: "text", text: "plain" },
			],
		} as unknown as ToolResult;
		expect(getText(result)).toBe("red\nplain");
	});
});

describe("diffFromDetails", () => {
	it("reads a string diff, ignoring anything else", () => {
		expect(diffFromDetails({ diff: "+x" })).toBe("+x");
		expect(diffFromDetails({ diff: 42 })).toBe("");
		expect(diffFromDetails(null)).toBe("");
	});
});

describe("summarizeArgs", () => {
	it("prefers path, then command, then pattern, then keys", () => {
		expect(summarizeArgs({ file_path: "/tmp/f.ts" })).toBe("/tmp/f.ts");
		expect(summarizeArgs({ command: "ls -la" })).toBe("ls -la");
		expect(summarizeArgs({ pattern: "foo" })).toBe("foo");
		expect(summarizeArgs({ a: 1, b: 2, c: 3, d: 4 })).toBe("a, b, c");
		expect(summarizeArgs(undefined)).toBe("");
	});

	it("falls back to the first line of task/query/prompt before key names", () => {
		expect(summarizeArgs({ task: "Fix the parser\nsecond line" })).toBe("Fix the parser");
		expect(summarizeArgs({ query: "find widgets" })).toBe("find widgets");
		expect(summarizeArgs({ prompt: "do the thing" })).toBe("do the thing");
		expect(summarizeArgs({ path: "/a.ts", task: "x" })).toBe("/a.ts");
		expect(summarizeArgs({ task: "x".repeat(100) })).toMatch(/…$/);
	});
});

describe("formatTool", () => {
	const ev = (toolName: string, args: Record<string, unknown>) =>
		({ toolName, args } as unknown as ToolExecutionStartEvent);

	it("uses command for shells and basename for paths", () => {
		expect(formatTool(ev("bash", { command: "ls -la" }))).toBe("bash ls -la");
		expect(formatTool(ev("read", { path: "/some/dir/file.ts" }))).toBe("read file.ts");
		expect(formatTool(ev("grep", { pattern: "needle" }))).toBe("grep needle");
		expect(formatTool(ev("custom", {}))).toBe("custom");
	});

	it("truncates long labels", () => {
		const label = formatTool(ev("bash", { command: "x".repeat(100) }));
		expect(label.length).toBeLessThanOrEqual(32);
		expect(label.endsWith("…")).toBe(true);
	});

	it("shows the task first line for delegate and action plus basename for lsp", () => {
		expect(formatTool(ev("delegate", { task: "Refactor the parser\nkeep tests green" }))).toBe(
			"delegate Refactor the parser",
		);
		expect(formatTool(ev("delegate", {}))).toBe("delegate");
		expect(
			formatTool(ev("lsp", { action: "outline", path: "extensions/guard/src/lib/loop.ts" })),
		).toBe("lsp outline loop.ts");
		expect(formatTool(ev("lsp", { action: "hover" }))).toBe("lsp hover");
		expect(formatTool(ev("collect", { runId: "s1" }))).toBe("collect s1");
		expect(formatTool(ev("ask", { question: "Which database?" }))).toBe("ask Which database?");
	});
});

describe("parseDelegateDetails", () => {
	it("extracts stats from a delegate result", () => {
		const parsed = parseDelegateDetails({
			model: "strata/qwen4",
			thinking: "high",
			depth: 1,
			status: "ok",
			turns: 3,
			toolCalls: 5,
			touchedFiles: ["a.ts", "b.ts"],
			elapsedMs: 12_000,
		});
		expect(parsed).toEqual({
			model: "strata/qwen4",
			thinking: "high",
			depth: 1,
			status: "ok",
			turns: 3,
			toolCalls: 5,
			touchedFiles: ["a.ts", "b.ts"],
			elapsedMs: 12_000,
		});
	});

	it("ignores non-objects and details without usable stats", () => {
		expect(parseDelegateDetails(null)).toBeUndefined();
		expect(parseDelegateDetails("queued")).toBeUndefined();
		expect(parseDelegateDetails({})).toBeUndefined();
		expect(parseDelegateDetails({ depth: 2 })).toBeUndefined();
		expect(parseDelegateDetails({ touchedFiles: ["a.ts"] })?.touchedFiles).toEqual(["a.ts"]);
	});

	it("drops non-string file entries and keeps a default empty list", () => {
		expect(parseDelegateDetails({ status: "ok", touchedFiles: "nope" })?.touchedFiles).toEqual([]);
		expect(parseDelegateDetails({ status: "running", touchedFiles: ["a.ts", 42, ""] })?.touchedFiles).toEqual([
			"a.ts",
		]);
	});
});

describe("shortModelId", () => {
	it("strips the provider prefix and truncates long ids", () => {
		expect(shortModelId("strata/qwen4-35b")).toBe("qwen4-35b");
		expect(shortModelId("qwen4")).toBe("qwen4");
		expect(shortModelId(undefined)).toBe("");
		const short = shortModelId("a".repeat(50));
		expect(short.length).toBeLessThanOrEqual(24);
		expect(short.endsWith("…")).toBe(true);
	});
});

describe("formatDelegateBrief", () => {
	it("renders task, files, verify, and thinking lines", () => {
		expect(
			formatDelegateBrief({
				task: "Fix the parser\nsecond line",
				files: ["a.ts", "b.ts"],
				verify: "npm run check",
				thinking: "high",
			}),
		).toEqual(["task: Fix the parser", "  second line", "files: a.ts, b.ts", "verify: npm run check", "thinking: high"]);
	});

	it("includes worker model and thinking from details when present", () => {
		expect(
			formatDelegateBrief(
				{ task: "Add tests", verify: "npm run test" },
				{ model: "strata/qwen4", thinking: "high", touchedFiles: [] },
			),
		).toEqual(["worker: qwen4 · high", "task: Add tests", "verify: npm run test"]);
	});

	it("omits missing fields", () => {
		expect(formatDelegateBrief({ task: "only a task" })).toEqual(["task: only a task"]);
		expect(formatDelegateBrief({ files: [] })).toEqual([]);
		expect(formatDelegateBrief(undefined)).toEqual([]);
	});
});

describe("stripDelegateMeta", () => {
	it("drops the meta header, touched files line, and leading blanks", () => {
		const text = "[delegate: worker=qwen4 · status=ok]\nTouched files: a.ts\n\nSummary text\nmore";
		expect(stripDelegateMeta(text)).toEqual(["Summary text", "more"]);
	});

	it("keeps lines when there is no meta header", () => {
		expect(stripDelegateMeta("plain\nlines")).toEqual(["plain", "lines"]);
	});
});

describe("formatRunHeader", () => {
	it("shows runId for collect/reply/stop and the question for ask/ask_user", () => {
		expect(formatRunHeader("collect", { runId: "s1" })).toBe("collect s1");
		expect(formatRunHeader("collect", {})).toBe("collect");
		expect(formatRunHeader("reply", { runId: "s2" })).toBe("reply s2");
		expect(formatRunHeader("stop", { runId: "s3" })).toBe("stop s3");
		expect(formatRunHeader("ask", { question: "Which database?\ncontext" })).toBe("ask Which database?");
		expect(formatRunHeader("ask_user", {})).toBe("ask_user …");
		expect(formatRunHeader("list", {})).toBe("list");
	});
});

describe("parseRunDetails and runStatus", () => {
	it("parses runId/status/count and ignores non-run details", () => {
		expect(parseRunDetails({ runId: "s1", status: "running" })).toEqual({ runId: "s1", status: "running", active: undefined, count: undefined });
		expect(parseRunDetails({ count: 3 })).toEqual({ runId: undefined, status: undefined, active: undefined, count: 3, turns: undefined, toolCalls: undefined, touchedFiles: undefined, inputTokens: undefined, outputTokens: undefined, reasoningTokens: undefined, elapsedMs: undefined });
		expect(parseRunDetails({ runId: "s1", status: "completed", turns: 2, toolCalls: 3, touchedFiles: ["a.ts"], inputTokens: 100, outputTokens: 50, reasoningTokens: 10, elapsedMs: 1500 })).toMatchObject({ turns: 2, toolCalls: 3, touchedFiles: ["a.ts"], inputTokens: 100, outputTokens: 50, reasoningTokens: 10, elapsedMs: 1500 });
		expect(parseRunDetails({ model: "qwen" })).toBeUndefined();
		expect(parseRunDetails(null)).toBeUndefined();
	});

	it("shows count for list and elapsed only while partial", () => {
		expect(runStatus("list", { count: 2 }, undefined, false)).toEqual({ label: "2 runs", kind: "dim" });
		expect(runStatus("list", { count: 1 }, undefined, false)).toEqual({ label: "1 run", kind: "dim" });
		expect(runStatus("collect", { status: "waiting" }, 1500, true)).toEqual({ label: "1.5s", kind: "dim" });
		expect(runStatus("collect", { status: "waiting" }, undefined, true)).toEqual({ label: "…", kind: "dim" });
	});

	it("warns on question/needs_answer and errors on failed, checks on completed", () => {
		expect(runStatus("collect", { status: "question" }, 1500, false)).toEqual({ label: "question · 1.5s", kind: "warning" });
		expect(runStatus("reply", { status: "needs_answer" }, undefined, false)).toEqual({ label: "needs_answer", kind: "warning" });
		expect(runStatus("delegate", { status: "failed" }, 90000, false)).toEqual({ label: "failed · 1m30s", kind: "error" });
		expect(runStatus("collect", { status: "completed" }, 1500, false)).toEqual({ label: "✓ 1.5s", kind: "success" });
		expect(runStatus("ask_user", { status: "cancelled" }, undefined, false)).toEqual({ label: "cancelled", kind: "dim" });
	});

	it("includes tool count in the status and reads elapsedMs from details", () => {
		expect(runStatus("collect", { status: "completed", toolCalls: 3, elapsedMs: 65000 }, undefined, false)).toEqual({
			label: "✓ 3 tools · 1m5s",
			kind: "success",
		});
		expect(runStatus("delegate", { status: "running", toolCalls: 2 }, 12000, true)).toEqual({
			label: "2 tools · 12.0s",
			kind: "dim",
		});
	});
});

describe("run header stripping", () => {
	it("drops the [run …] header and reads touched files from text", () => {
		expect(stripRunHeader(["[run s1 \"t\" · status=question]", "Which database?"])).toEqual(["Which database?"]);
		expect(stripRunHeader(["[run: run=s1 · status=completed]", "Touched files: a.ts"])).toEqual(["Touched files: a.ts"]);
		expect(stripRunHeader(["plain", "lines"])).toEqual(["plain", "lines"]);
		expect(touchedFilesFromText("[run: run=s1]\nTouched files: a.ts, b.ts\n\nBody")).toEqual(["a.ts", "b.ts"]);
		expect(touchedFilesFromText("no files here")).toEqual([]);
	});

	it("strips [run:] meta headers like [delegate:]", () => {
		expect(stripDelegateMeta("[run: run=s1 · status=completed]\nTouched files: a.ts\n\nSummary")).toEqual(["Summary"]);
	});
});

describe("formatDelegateStats", () => {
	it("shows turns and token counts only, omitting elapsed/tool count", () => {
		expect(
			formatDelegateStats({
				turns: 2,
				inputTokens: 4100,
				outputTokens: 1200,
				reasoningTokens: 300,
			}),
		).toBe("2 turns · 4.1k in · 1.2k out · 300 reasoning");
		expect(
			formatDelegateStats({ turns: 1, inputTokens: 500, outputTokens: 0, reasoningTokens: 0 }),
		).toBe("1 turn · 500 in");
		expect(
			formatDelegateStats({ turns: 2, inputTokens: 4100, outputTokens: 1200, reasoningTokens: 300, contextTokens: 12400 }),
		).toBe("2 turns · 4.1k in · 1.2k out · 300 reasoning · 12k ctx");
		expect(
			formatDelegateStats({ turns: 2, inputTokens: 4100, outputTokens: 1200, reasoningTokens: 300, contextTokens: 70000, contextWindow: 200000 }),
		).toBe("2 turns · 4.1k in · 1.2k out · 300 reasoning · 35% ctx");
		expect(
			formatDelegateStats({ turns: 2, contextTokens: 70000, contextWindow: 0 }),
		).toBe("2 turns · 70k ctx");
		expect(
			formatDelegateStats({ turns: 2, contextTokens: 70000, contextWindow: 200000, compactions: 1, compactionTokensBefore: 45000, compactionTokensAfter: 12000 }),
		).toBe("2 turns · 35% ctx · compacted ×1 · 45k → 12k");
		expect(formatDelegateStats({ turns: 2, compactions: 2 })).toBe("2 turns · compacted ×2");
		expect(formatDelegateStats({})).toBeUndefined();
		expect(formatDelegateStats(undefined)).toBeUndefined();
	});

	it("parses token counts from details", () => {
		expect(
			parseDelegateDetails({ status: "running", turns: 2, inputTokens: 4100, outputTokens: 1200, reasoningTokens: 300 })?.inputTokens,
		).toBe(4100);
	});
});

describe("formatDelegateProgress", () => {
	it("keeps the model/profile prefix and activity", () => {
		expect(formatDelegateProgress("delegate (Qwen 4 · quick, 12s): edit foo.ts")).toBe(
			"Qwen 4 · quick, 12s: edit foo.ts",
		);
		expect(formatDelegateProgress("delegate (qwen4): queued for worker slot (0s)…")).toBe(
			"qwen4: queued for worker slot (0s)…",
		);
	});

	it("extracts activity only for the expanded `now:` line", () => {
		expect(formatDelegateActivity("delegate (Qwen 4 · quick, 12s): edit foo.ts")).toBe("edit foo.ts");
		expect(formatDelegateActivity("starting…\nsecond")).toBe("starting…");
	});

	it("falls back to the first line when there is no prefix", () => {
		expect(formatDelegateProgress("starting…\nsecond")).toBe("starting…");
		expect(formatDelegateProgress("")).toBe("");
	});
});