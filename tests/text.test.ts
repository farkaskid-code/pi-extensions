import { describe, expect, it } from "vitest";
import { sanitizeLine, stripAnsi, truncatePlain } from "../extensions/ui-changes/src/lib/text.ts";

describe("sanitizeLine", () => {
	it("collapses whitespace and control characters to single spaces", () => {
		expect(sanitizeLine("a\n\tb\u0000c")).toBe("a b c");
		expect(sanitizeLine("  padded  ")).toBe("padded");
	});

	it("strips ANSI escapes", () => {
		expect(sanitizeLine("\x1b[31mred\x1b[0m")).toBe("red");
	});
});

describe("stripAnsi", () => {
	it("keeps newlines and tabs", () => {
		expect(stripAnsi("a\n\tb")).toBe("a\n\tb");
	});

	it("removes escapes, carriage returns, and bidi overrides", () => {
		expect(stripAnsi("\x1b[31mx\x1b[0m")).toBe("x");
		expect(stripAnsi("a\rb")).toBe("ab");
		expect(stripAnsi("a\u202eb")).toBe("ab");
	});
});

describe("truncatePlain", () => {
	it("passes short text through", () => {
		expect(truncatePlain("abc", 10)).toBe("abc");
	});

	it("truncates to the requested width including the ellipsis", () => {
		const out = truncatePlain("x".repeat(50), 10);
		expect(out.length).toBeLessThanOrEqual(10);
		expect(out.endsWith("…")).toBe(true);
	});
});