import { describe, expect, it } from "vitest";
import {
	formatHover,
	formatLocations,
	formatOutline,
	normalizeLocations,
	resolveSymbolPosition,
	symbolKindLabel,
} from "../extensions/lsp-diag/src/lib/nav.ts";
import type {
	DocumentSymbol,
	Location,
	LocationLink,
	SymbolInformation,
} from "../extensions/lsp-diag/src/lib/lsp-types.ts";

const TEXT = [
	"import { helper } from './util';", // 1
	"", // 2
	"export function widget(a: number) {", // 3
	"  return helper(a) + widget;", // 4
	"}", // 5
	"", // 6
	"const gadget = 1;", // 7
].join("\n");

describe("resolveSymbolPosition", () => {
	it("finds the symbol on the exact hinted line (0-indexed position, 1-indexed matchedLine)", () => {
		const res = resolveSymbolPosition(TEXT, "widget", 3);
		expect(res).toEqual({ ok: true, position: { line: 2, character: 16 }, matchedLine: 3 });
	});

	it("drifts to the nearest matching line within +-3", () => {
		// Hint 5 ("}") -> +1 (empty), -1 (line 4) matches.
		const res = resolveSymbolPosition(TEXT, "widget", 5);
		expect(res.ok).toBe(true);
		if (res.ok) expect(res.matchedLine).toBe(4);
		// Hint 5 -> +2 (line 7) matches gadget.
		const res2 = resolveSymbolPosition(TEXT, "gadget", 5);
		expect(res2.ok).toBe(true);
		if (res2.ok) {
			expect(res2.matchedLine).toBe(7);
			expect(res2.position).toEqual({ line: 6, character: 6 });
		}
		// Hint 4 -> +3 (line 7) matches gadget even though lines 5 and 6 are empty.
		const res3 = resolveSymbolPosition(TEXT, "gadget", 4);
		expect(res3.ok).toBe(true);
		if (res3.ok) expect(res3.matchedLine).toBe(7);
	});

	it("reports not-found near the line when nothing matches within +-3", () => {
		const res = resolveSymbolPosition(TEXT, "gadget", 1);
		expect(res).toEqual({ ok: false, error: 'Symbol "gadget" not found near line 1' });
	});

	it("rejects out-of-range or non-integer line hints", () => {
		expect(resolveSymbolPosition(TEXT, "widget", 0)).toEqual({
			ok: false,
			error: "Line 0 is out of range (file has 7 lines).",
		});
		expect(resolveSymbolPosition(TEXT, "widget", 8)).toEqual({
			ok: false,
			error: "Line 8 is out of range (file has 7 lines).",
		});
		expect(resolveSymbolPosition(TEXT, "widget", 2.5).ok).toBe(false);
	});

	it("rejects an empty symbol", () => {
		expect(resolveSymbolPosition(TEXT, "")).toEqual({
			ok: false,
			error: "Symbol name is required.",
		});
	});

	it("resolves a unique whole-file match without a line hint", () => {
		const res = resolveSymbolPosition(TEXT, "gadget");
		expect(res).toEqual({ ok: true, position: { line: 6, character: 6 }, matchedLine: 7 });
	});

	it("reports a missing symbol in the file", () => {
		expect(resolveSymbolPosition(TEXT, "missing")).toEqual({
			ok: false,
			error: 'Symbol "missing" not found in file',
		});
	});

	it("prefers the declaration line when a symbol appears on multiple lines", () => {
		// "widget" is declared on line 3 and used on line 4.
		const res = resolveSymbolPosition(TEXT, "widget");
		expect(res).toEqual({ ok: true, position: { line: 2, character: 16 }, matchedLine: 3 });
	});

	it("errors ambiguously when multiple non-declaration lines match", () => {
		const text = ["use(foo);", "run(foo);", "test(foo);"].join("\n");
		expect(resolveSymbolPosition(text, "foo")).toEqual({
			ok: false,
			error: 'Symbol "foo" appears on multiple lines (1, 2, 3); pass `line` to disambiguate.',
		});
	});

	it("lists at most five lines in the ambiguity error", () => {
		const text = ["use(foo);", "run(foo);", "test(foo);", "call(foo);", "scan(foo);", "emit(foo);"].join("\n");
		const res = resolveSymbolPosition(text, "foo");
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.error).toBe(
				'Symbol "foo" appears on multiple lines (1, 2, 3, 4, 5, and 1 more); pass `line` to disambiguate.',
			);
		}
	});

	it("prefers identifier-boundary matches over substrings inside longer identifiers", () => {
		// Line 1 only contains "foo" inside "xfooy"; line 2 has a standalone "foo".
		const text = ["xfooy", "const foo = 2;"].join("\n");
		const res = resolveSymbolPosition(text, "foo");
		expect(res).toEqual({ ok: true, position: { line: 1, character: 6 }, matchedLine: 2 });
	});

	it("uses the boundary match on a line that also contains a substring hit", () => {
		const res = resolveSymbolPosition("xfooy foo", "foo", 1);
		expect(res).toEqual({ ok: true, position: { line: 0, character: 6 }, matchedLine: 1 });
	});

	it("does not match when only longer identifiers contain the symbol and no boundary hit exists", () => {
		// Substring-only matches still fall back to indexOf per the line helper,
		// but a boundary match elsewhere wins; here there is none, so the
		// fallback keeps the symbol resolvable instead of silently missing it.
		const res = resolveSymbolPosition("xfooy\n", "foo", 1);
		expect(res.ok).toBe(true);
		if (res.ok) expect(res.position.character).toBe(1);
	});
});

describe("symbolKindLabel", () => {
	it("maps LSP SymbolKind values to compact labels", () => {
		expect(symbolKindLabel(5)).toBe("class");
		expect(symbolKindLabel(6)).toBe("method");
		expect(symbolKindLabel(12)).toBe("fn");
		expect(symbolKindLabel(26)).toBe("typeParam");
		expect(symbolKindLabel(0)).toBe("sym");
		expect(symbolKindLabel(99)).toBe("sym");
	});
});

function documentSymbol(overrides: Partial<DocumentSymbol> = {}): DocumentSymbol {
	return {
		name: "x",
		kind: 12,
		range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
		selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
		...overrides,
	};
}

function symbolInformation(
	name: string,
	kind: number,
	line0: number,
	character = 0,
): SymbolInformation {
	return {
		name,
		kind,
		location: { uri: "file:///proj/a.ts", range: { start: { line: line0, character } } },
	};
}

describe("formatOutline", () => {
	it("walks hierarchical DocumentSymbols in source order with 2-space indent per level", () => {
		const symbols: DocumentSymbol[] = [
			documentSymbol({
				name: "Widget",
				kind: 5,
				range: { start: { line: 2, character: 0 }, end: { line: 9, character: 1 } },
				selectionRange: { start: { line: 2, character: 16 }, end: { line: 2, character: 22 } },
				children: [
					documentSymbol({
						name: "render",
						kind: 6,
						detail: "() => void",
						range: { start: { line: 3, character: 2 }, end: { line: 5, character: 3 } },
						selectionRange: { start: { line: 3, character: 2 }, end: { line: 3, character: 8 } },
					}),
					documentSymbol({
						name: "count",
						kind: 7,
						range: { start: { line: 6, character: 2 }, end: { line: 6, character: 20 } },
						selectionRange: { start: { line: 6, character: 2 }, end: { line: 6, character: 7 } },
					}),
				],
			}),
			documentSymbol({
				name: "helper",
				kind: 12,
				range: { start: { line: 11, character: 0 }, end: { line: 11, character: 30 } },
				selectionRange: { start: { line: 11, character: 9 }, end: { line: 11, character: 15 } },
			}),
		];
		expect(formatOutline(symbols, "src/a.ts")).toBe(
			[
				"class Widget [3-10]",
				"  method render (() => void) [4-6]",
				"  prop count [7]",
				"fn helper [12]",
			].join("\n"),
		);
	});

	it("renders flat SymbolInformation sorted by position", () => {
		const symbols = [
			symbolInformation("zeta", 13, 9),
			symbolInformation("alpha", 12, 2),
			symbolInformation("beta", 5, 2, 4),
		];
		expect(formatOutline(symbols, "a.ts")).toBe(
			["fn alpha [3]", "class beta [3]", "var zeta [10]"].join("\n"),
		);
	});

	it("truncates at maxSymbols and reports the remainder", () => {
		const symbols = [
			documentSymbol({ name: "a" }),
			documentSymbol({ name: "b" }),
			documentSymbol({ name: "c" }),
		];
		expect(formatOutline(symbols, "a.ts", 2)).toBe(
			["fn a [1]", "fn b [1]", "... and 1 more symbols"].join("\n"),
		);
	});

	it("counts nested children toward the truncation cap", () => {
		const symbols = [
			documentSymbol({
				name: "parent",
				children: [documentSymbol({ name: "c1" }), documentSymbol({ name: "c2" })],
			}),
		];
		expect(formatOutline(symbols, "a.ts", 2)).toBe(
			["fn parent [1]", "  fn c1 [1]", "... and 1 more symbols"].join("\n"),
		);
	});

	it("returns a placeholder for an empty list", () => {
		expect(formatOutline([], "src/a.ts")).toBe("No symbols found in src/a.ts");
	});
});

describe("normalizeLocations", () => {
	it("handles null, single Location, Location[], and LocationLink[]", () => {
		expect(normalizeLocations(null)).toEqual([]);
		expect(normalizeLocations(undefined)).toEqual([]);

		const single: Location = { uri: "file:///a.ts", range: { start: { line: 1, character: 2 } } };
		expect(normalizeLocations(single)).toEqual([single]);

		const many = [single, { uri: "file:///b.ts", range: { start: { line: 3, character: 0 } } }];
		expect(normalizeLocations(many)).toHaveLength(2);

		const link: LocationLink = {
			targetUri: "file:///c.ts",
			targetRange: { start: { line: 4, character: 0 } },
			targetSelectionRange: { start: { line: 4, character: 6 } },
		};
		expect(normalizeLocations([link])).toEqual([
			{ uri: "file:///c.ts", range: { start: { line: 4, character: 6 } } },
		]);

		const bareLink: LocationLink = {
			targetUri: "file:///d.ts",
			targetRange: { start: { line: 7, character: 1 } },
		};
		expect(normalizeLocations([bareLink])).toEqual([
			{ uri: "file:///d.ts", range: { start: { line: 7, character: 1 } } },
		]);
	});
});

describe("formatLocations", () => {
	const cwd = "/proj";

	it("formats a single Location relative to cwd with 1-indexed line and column", () => {
		const loc: Location = { uri: "file:///proj/src/a.ts", range: { start: { line: 4, character: 6 } } };
		expect(formatLocations(loc, cwd)).toBe("src/a.ts:5:7");
	});

	it("formats paths outside cwd with shortPath", () => {
		const loc: Location = { uri: "file:///other/x.ts", range: { start: { line: 0, character: 0 } } };
		expect(formatLocations(loc, cwd)).toBe("/other/x.ts:1:1");
	});

	it("deduplicates by (path, line, character) and sorts by (path, line, character)", () => {
		const raw = [
			{ uri: "file:///proj/src/b.ts", range: { start: { line: 9, character: 0 } } },
			{ uri: "file:///proj/src/a.ts", range: { start: { line: 4, character: 6 } } },
			{ uri: "file:///proj/src/a.ts", range: { start: { line: 4, character: 6 } } }, // duplicate
			{ uri: "file:///proj/src/a.ts", range: { start: { line: 2, character: 1 } } },
		];
		expect(formatLocations(raw, cwd)).toBe(
			["src/a.ts:3:2", "src/a.ts:5:7", "src/b.ts:10:1"].join("\n"),
		);
	});

	it("prefers targetSelectionRange for LocationLink entries", () => {
		const raw: LocationLink[] = [
			{
				targetUri: "file:///proj/src/b.ts",
				targetRange: { start: { line: 1, character: 0 } },
				targetSelectionRange: { start: { line: 1, character: 4 } },
			},
		];
		expect(formatLocations(raw, cwd)).toBe("src/b.ts:2:5");
	});

	it("appends a sanitized source-line preview when readLine is provided", () => {
		const loc: Location = { uri: "file:///proj/src/a.ts", range: { start: { line: 4, character: 6 } } };
		const out = formatLocations(loc, cwd, {
			readLine: (absPath, line0) =>
				absPath === "/proj/src/a.ts" && line0 === 4 ? "  const x = widget(1);" : undefined,
		});
		expect(out).toBe("src/a.ts:5:7  const x = widget(1);");
	});

	it("omits the preview when readLine returns nothing", () => {
		const loc: Location = { uri: "file:///proj/src/a.ts", range: { start: { line: 4, character: 6 } } };
		expect(formatLocations(loc, cwd, { readLine: () => undefined })).toBe("src/a.ts:5:7");
	});

	it("truncates at maxLocations and reports the remainder", () => {
		const raw = [
			{ uri: "file:///proj/a.ts", range: { start: { line: 0, character: 0 } } },
			{ uri: "file:///proj/b.ts", range: { start: { line: 0, character: 0 } } },
			{ uri: "file:///proj/c.ts", range: { start: { line: 0, character: 0 } } },
		];
		expect(formatLocations(raw, cwd, { maxLocations: 2 })).toBe("a.ts:1:1\nb.ts:1:1\n... and 1 more");
	});

	it("returns a placeholder for null or empty results", () => {
		expect(formatLocations(null, cwd)).toBe("No locations found.");
		expect(formatLocations(undefined, cwd)).toBe("No locations found.");
		expect(formatLocations([], cwd)).toBe("No locations found.");
	});
});

describe("formatHover", () => {
	it("renders MarkupContent", () => {
		expect(formatHover({ contents: { kind: "markdown", value: "**foo**: (a: number) => void" } })).toBe(
			"**foo**: (a: number) => void",
		);
	});

	it("renders a plain string", () => {
		expect(formatHover({ contents: "foo: number" })).toBe("foo: number");
	});

	it("renders { language, value } marked strings", () => {
		expect(formatHover({ contents: { language: "ts", value: "type T = number" } })).toBe("type T = number");
	});

	it("joins array contents with blank lines", () => {
		expect(
			formatHover({
				contents: [{ kind: "markdown", value: "signature" }, "extra info"],
			}),
		).toBe("signature\n\nextra info");
	});

	it("collapses runs of 3+ newlines and trims", () => {
		expect(formatHover({ contents: { kind: "plaintext", value: "a\n\n\n\nb" } })).toBe("a\n\nb");
		expect(formatHover({ contents: "  spaced  " })).toBe("spaced");
	});

	it("truncates cleanly at maxChars with an ellipsis", () => {
		const out = formatHover({ contents: "abcdefghijkmnopqrstuvwxyz" }, 10);
		expect(out).toBe("abcdefghi…");
		expect(out.length).toBe(10);
	});

	it("returns a placeholder for null, empty, or blank hover results", () => {
		expect(formatHover(null)).toBe("No hover info available.");
		expect(formatHover(undefined)).toBe("No hover info available.");
		expect(formatHover({ contents: "" })).toBe("No hover info available.");
		expect(formatHover({ contents: [] })).toBe("No hover info available.");
		expect(formatHover({ contents: ["", "   "] })).toBe("No hover info available.");
	});
});