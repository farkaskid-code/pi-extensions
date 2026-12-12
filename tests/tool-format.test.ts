import { describe, expect, it } from "vitest";
import type { ToolExecutionStartEvent } from "@earendil-works/pi-coding-agent";
import {
	argString,
	bashExitCode,
	countDiff,
	countLines,
	diffFromDetails,
	firstLine,
	formatReadRange,
	formatTool,
	formatToolTime,
	getText,
	replaceTabs,
	stripBashStatus,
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
});