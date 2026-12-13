import { describe, expect, it } from "vitest";
import {
	clipLine,
	compactOutput,
	formatBytes,
	isSignalLine,
	needsCompaction,
	stripAnsi,
} from "../extensions/guard/src/lib/output.ts";

describe("output helpers", () => {
	it("strips ANSI escape sequences", () => {
		expect(stripAnsi("\x1b[31mFAIL\x1b[0m tests/foo.test.ts")).toBe("FAIL tests/foo.test.ts");
	});

	it("identifies error/signal lines while ignoring zero-count summaries", () => {
		expect(isSignalLine("FAIL tests/foo.test.ts")).toBe(true);
		expect(isSignalLine("\x1b[31merror TS2304: Cannot find name 'x'\x1b[0m")).toBe(true);
		expect(isSignalLine("TypeError: Cannot read properties of undefined")).toBe(true);
		expect(isSignalLine("  ✗ should parse tokens")).toBe(true);
		expect(isSignalLine("Found 0 errors.")).toBe(false);
		expect(isSignalLine("Tests: 42 passed, 0 failed")).toBe(false);
		expect(isSignalLine("   passing normal log line")).toBe(false);
	});

	it("clips wide lines and formats byte sizes", () => {
		expect(clipLine("short", 10)).toBe("short");
		expect(clipLine("a".repeat(25), 10)).toBe("aaaaaaaaaa… [clipped 15 chars]");
		expect(formatBytes(512)).toBe("512 B");
		expect(formatBytes(2048)).toBe("2.0 KB");
	});
});

describe("needsCompaction and compactOutput", () => {
	it("leaves short outputs untouched", () => {
		const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
		expect(needsCompaction(text)).toBe(false);
		const res = compactOutput(text, "/tmp/pi-guard/out.log");
		expect(res.compacted).toBe(false);
		expect(res.text).toBe(text);
	});

	it("compacts tall multi-line logs while keeping head, tail, and deduplicated middle errors", () => {
		const lines = Array.from({ length: 300 }, (_, i) => `log line ${i + 1} ok`);
		lines[120] = "error TS2345: Argument of type 'string' is not assignable";
		lines[150] = "error TS2345: Argument of type 'string' is not assignable"; // duplicate
		lines[180] = "FAIL tests/parse.test.ts > parses edge case";
		const raw = lines.join("\n");

		expect(needsCompaction(raw)).toBe(true);
		const res = compactOutput(raw, "/tmp/pi-guard/bash-1.log");

		expect(res.compacted).toBe(true);
		expect(res.omittedLines).toBe(200);
		expect(res.signalLines).toBe(2);
		expect(res.text).toContain("log line 1 ok");
		expect(res.text).toContain("log line 40 ok");
		expect(res.text).not.toContain("log line 100 ok");
		expect(res.text).toContain("L121: error TS2345");
		expect(res.text).toContain("L181: FAIL tests/parse.test.ts");
		expect(res.text).toContain("log line 300 ok");
		expect(res.text).toContain("Full output: /tmp/pi-guard/bash-1.log");
		expect(res.text.length).toBeLessThan(raw.length);
	});

	it("compacts single-line minified blobs over maxChars", () => {
		const raw = JSON.stringify({ items: Array.from({ length: 1000 }, (_, i) => ({ id: i, v: "abcdef123456" })) });
		expect(raw.split("\n").length).toBe(1);
		expect(needsCompaction(raw)).toBe(true);

		const res = compactOutput(raw, "/tmp/pi-guard/blob.log");
		expect(res.compacted).toBe(true);
		expect(res.text.length).toBeLessThan(raw.length);
		expect(res.text).toContain("Full output: /tmp/pi-guard/blob.log");
	});

	it("enforces maxChars even when head/tail lines are very wide", () => {
		const lines = Array.from({ length: 200 }, (_, i) => `row-${i}: ` + "x".repeat(500));
		const raw = lines.join("\n");
		const res = compactOutput(raw, "/tmp/pi-guard/wide.log", {
			maxChars: 4000,
			maxLines: 50,
			headLines: 10,
			tailLines: 10,
			maxLineChars: 120,
			charHead: 1200,
			charTail: 1200,
		});
		expect(res.compacted).toBe(true);
		expect(res.text.length).toBeLessThan(4500);
	});
});
