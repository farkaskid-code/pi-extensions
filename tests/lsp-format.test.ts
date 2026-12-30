import { describe, expect, it } from "vitest";
import {
	diagnosticCode,
	formatDiagnostic,
	formatDiagnosticBlock,
	isErrorDiagnostic,
	isReportableDiagnostic,
	sanitize,
	severityLabel,
	shortPath,
} from "../extensions/lsp-diag/src/lib/format.ts";
import type { LspDiagnostic } from "../extensions/lsp-diag/src/lib/lsp-types.ts";
import { MAX_DIAGNOSTIC_LINES, MAX_DIAGNOSTIC_MESSAGE } from "../extensions/lsp-diag/src/lib/limits.ts";

function diagnostic(overrides: Partial<LspDiagnostic> = {}): LspDiagnostic {
	return { range: { start: { line: 0, character: 0 } }, ...overrides };
}

describe("sanitize", () => {
	it("strips ANSI sequences, control characters, and collapses newlines", () => {
		expect(sanitize("\x1b[31mred\x1b[0m")).toBe("red");
		expect(sanitize("a\u202bb")).toBe("ab");
		expect(sanitize("line1\r\nline2")).toBe("line1 line2");
		expect(sanitize("  spaced  ")).toBe("spaced");
	});
});

describe("severityLabel", () => {
	it("maps LSP severities and defaults unknown to error", () => {
		expect(severityLabel(1)).toBe("error");
		expect(severityLabel(2)).toBe("warning");
		expect(severityLabel(3)).toBe("info");
		expect(severityLabel(4)).toBe("hint");
		expect(severityLabel(undefined)).toBe("error");
		expect(severityLabel(9)).toBe("error");
	});
});

describe("diagnosticCode", () => {
	it("renders string, number, and {value} codes; omits empty ones", () => {
		expect(diagnosticCode("no-eol")).toBe(" [no-eol]");
		expect(diagnosticCode(42)).toBe(" [42]");
		expect(diagnosticCode({ value: "ts(2304)" })).toBe(" [ts(2304)]");
		expect(diagnosticCode({})).toBe("");
		// Servers may send `null` codes at runtime.
		expect(diagnosticCode(null as unknown as LspDiagnostic["code"])).toBe("");
		expect(diagnosticCode(undefined)).toBe("");
	});
});

describe("formatDiagnostic", () => {
	it("converts 0-based positions to 1-based and includes severity and code", () => {
		const line = formatDiagnostic(
			diagnostic({
				range: { start: { line: 4, character: 7 } },
				severity: 1,
				message: "Cannot find name 'x'",
				code: "ts(2304)",
			}),
		);
		expect(line).toBe("  5:8  error  Cannot find name 'x' [ts(2304)]");
	});

	it("truncates long messages to the cap", () => {
		const line = formatDiagnostic(diagnostic({ message: "x".repeat(MAX_DIAGNOSTIC_MESSAGE * 3) }));
		const message = line.slice("  1:1  error  ".length);
		expect(message).toHaveLength(MAX_DIAGNOSTIC_MESSAGE);
	});

	it("sanitizes multiline messages into one line", () => {
		const line = formatDiagnostic(diagnostic({ message: "first\nsecond" }));
		expect(line).toBe("  1:1  error  first second");
	});
});

describe("isReportableDiagnostic", () => {
	it("keeps errors, warnings, and missing severity; drops info and hints", () => {
		expect(isReportableDiagnostic(diagnostic({ severity: 1 }))).toBe(true);
		expect(isReportableDiagnostic(diagnostic({ severity: 2 }))).toBe(true);
		expect(isReportableDiagnostic(diagnostic())).toBe(true);
		expect(isReportableDiagnostic(diagnostic({ severity: 3 }))).toBe(false);
		expect(isReportableDiagnostic(diagnostic({ severity: 4 }))).toBe(false);
	});
});

describe("formatDiagnosticBlock", () => {
	it("returns undefined for empty or non-reportable batches", () => {
		expect(formatDiagnosticBlock("tsc", [])).toBeUndefined();
		expect(
			formatDiagnosticBlock("tsc", [diagnostic({ severity: 3 }), diagnostic({ severity: 4 })]),
		).toBeUndefined();
	});

	it("sorts by position and counts errors and warnings", () => {
		const block = formatDiagnosticBlock("tsc", [
			diagnostic({ range: { start: { line: 5, character: 0 } }, severity: 2 }),
			diagnostic({ range: { start: { line: 1, character: 0 } }, severity: 1 }),
		]);
		expect(block?.errors).toBe(1);
		expect(block?.warnings).toBe(1);
		const lines = block?.body.split("\n") ?? [];
		expect(lines[0]).toContain("2:1");
		expect(lines[1]).toContain("6:1");
	});

	it("caps the visible lines and reports the remainder", () => {
		const diagnostics = Array.from({ length: MAX_DIAGNOSTIC_LINES + 2 }, (_, i) =>
			diagnostic({ range: { start: { line: i, character: 0 } }, severity: 1 }),
		);
		const block = formatDiagnosticBlock("tsc", diagnostics);
		const lines = block?.body.split("\n") ?? [];
		expect(lines).toHaveLength(MAX_DIAGNOSTIC_LINES + 1);
		expect(lines[MAX_DIAGNOSTIC_LINES]).toBe("  ... and 2 more");
	});

	it("builds the header with or without a file path", () => {
		const diagnostics = [diagnostic({ severity: 1 })];
		expect(formatDiagnosticBlock("tsc", diagnostics, "src/a.ts")?.header).toBe("tsc src/a.ts");
		expect(formatDiagnosticBlock("tsc", diagnostics)?.header).toBe("tsc diagnostics:");
	});

	it("returns undefined for empty deliveries when errorsOnly is set (failure-clearing gate)", () => {
		// `deliver` only clears `pool.failures` when a block exists; this is
		// the pure seam for that decision.
		expect(formatDiagnosticBlock("tsc", [], "src/a.ts", { errorsOnly: true })).toBeUndefined();
		expect(
			formatDiagnosticBlock("tsc", [diagnostic({ severity: 2 })], "src/a.ts", { errorsOnly: true }),
		).toBeUndefined();
	});

	it("filters out warnings when errorsOnly is set", () => {
		expect(isErrorDiagnostic(diagnostic({ severity: 1 }))).toBe(true);
		expect(isErrorDiagnostic(diagnostic())).toBe(true);
		expect(isErrorDiagnostic(diagnostic({ severity: 2 }))).toBe(false);
		expect(
			formatDiagnosticBlock("basedpyright", [diagnostic({ severity: 2 })], "src/a.py", {
				errorsOnly: true,
			}),
		).toBeUndefined();
		const block = formatDiagnosticBlock(
			"basedpyright",
			[diagnostic({ severity: 2, message: "warn" }), diagnostic({ severity: 1, message: "err" })],
			"src/a.py",
			{ errorsOnly: true },
		);
		expect(block?.errors).toBe(1);
		expect(block?.warnings).toBe(0);
		expect(block?.body).toContain("err");
		expect(block?.body).not.toContain("warn");
	});
});

describe("shortPath", () => {
	it("shortens paths under the home directory", () => {
		expect(shortPath("/home/user/proj/a.ts", "/home/user")).toBe("~/proj/a.ts");
		expect(shortPath("/home/user", "/home/user")).toBe("~");
		// A trailing slash on the home directory is trimmed before comparison.
		expect(shortPath("/home/user", "/home/user/")).toBe("~");
		expect(shortPath("/home/user/proj", "/home/user/")).toBe("~/proj");
	});

	it("leaves unrelated paths alone", () => {
		expect(shortPath("/var/log/x.ts", "/home/user")).toBe("/var/log/x.ts");
		expect(shortPath("", "/home/user")).toBe("");
	});
});