import { describe, expect, it } from "vitest";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { DiagBlock } from "../extensions/lsp-diag/src/components/diag-block.ts";

/** A theme that renders colors as plain text, so output is assertable. */
function fakeTheme(): Theme {
	return { fg: (_color: unknown, text: string) => text } as unknown as Theme;
}

function block(lines: string[], expanded = false): DiagBlock {
	return new DiagBlock(fakeTheme(), "tsc src/a.ts", "2 errors", lines, 1, expanded, "ctrl+o");
}

const PREVIEW = 3;

describe("DiagBlock.render", () => {
	it("renders a header line plus gutter-prefixed output", () => {
		const out = block(["  1:1  error  a", "  2:1  error  b"]).render(60);
		expect(out).toHaveLength(3);
		expect(out[0]).toContain("tsc src/a.ts");
		expect(out[0]).toContain("2 errors");
		expect(out[1].startsWith(" │ ")).toBe(true);
	});

	it("renders no output lines when there are no diagnostics", () => {
		const out = block([]).render(60);
		expect(out).toHaveLength(1);
	});

	it("collapses to a preview with an expand hint when lines overflow", () => {
		const lines = Array.from({ length: PREVIEW + 3 }, (_, i) => `  line ${i}`);
		const out = block(lines).render(60);
		// header + preview + hint
		expect(out).toHaveLength(PREVIEW + 2);
		expect(out[PREVIEW + 1]).toContain(`+${lines.length - PREVIEW} lines`);
		expect(out[PREVIEW + 1]).toContain("ctrl+o");
	});

	it("shows every line once expanded, with no hint", () => {
		const lines = Array.from({ length: PREVIEW + 3 }, (_, i) => `  line ${i}`);
		const out = block(lines, true).render(60);
		expect(out).toHaveLength(lines.length + 1);
		expect(out.at(-1)).toContain(`line ${lines.length - 1}`);
	});

	it("truncates instead of crashing on narrow widths", () => {
		const out = block(["  1:1  error  a very long diagnostic message"]).render(12);
		expect(out.length).toBeGreaterThan(0);
		// Truncation inserts ANSI resets, so measure visible width, not string length.
		for (const line of out) expect(visibleWidth(line)).toBeLessThanOrEqual(12);
	});
});

describe("DiagBlock.handleMouse", () => {
	it("toggles expansion on left clicks and reports the new state", () => {
		const states: boolean[] = [];
		const component = new DiagBlock(
			fakeTheme(),
			"tsc",
			"1 error",
			["  1:1  error  a"],
			1,
			false,
			"ctrl+o",
			(expanded) => states.push(expanded),
		);
		const event = { type: "click", button: "left" } as TuiMouseEvent;
		expect(component.handleMouse(event)).toEqual({ handled: true, render: true });
		expect(component.handleMouse(event)).toEqual({ handled: true, render: true });
		expect(states).toEqual([true, false]);
	});

	it("ignores non-click events", () => {
		const component = block(["  1:1  error  a"]);
		expect(component.handleMouse({ type: "click", button: "right" } as TuiMouseEvent)).toBeUndefined();
		expect(component.handleMouse({ type: "move" } as TuiMouseEvent)).toBeUndefined();
	});
});