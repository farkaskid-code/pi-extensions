import { describe, expect, it } from "vitest";
import { selectPreviewLines } from "../extensions/ui-changes/src/lib/tool-preview.ts";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

describe("selectPreviewLines", () => {
	it("keeps the first lines when collapsed", () => {
		const { shown, hidden } = selectPreviewLines(lines(10), false, "start");
		expect(shown).toEqual(["line 1", "line 2", "line 3"]);
		expect(hidden).toBe(7);
	});

	it("keeps the last lines when collapsed with keep=end", () => {
		const { shown, hidden } = selectPreviewLines(lines(10), false, "end");
		expect(shown).toEqual(["line 8", "line 9", "line 10"]);
		expect(hidden).toBe(7);
	});

	it("shows everything when only one line would be hidden", () => {
		const { shown, hidden } = selectPreviewLines(lines(4), false, "start");
		expect(shown).toHaveLength(4);
		expect(hidden).toBe(0);
		const end = selectPreviewLines(lines(4), false, "end");
		expect(end.shown).toHaveLength(4);
		expect(end.hidden).toBe(0);
	});

	it("drops blank lines", () => {
		const { shown, hidden } = selectPreviewLines(["a", "", "  ", "b"], false, "start");
		expect(shown).toEqual(["a", "b"]);
		expect(hidden).toBe(0);
	});

	it("keeps blank lines when expanded", () => {
		const { shown, hidden } = selectPreviewLines(["a", "", "b"], true, "start");
		expect(shown).toEqual(["a", "", "b"]);
		expect(hidden).toBe(0);
	});

	it("caps expanded output at 200 lines", () => {
		const { shown, hidden } = selectPreviewLines(lines(250), true, "start");
		expect(shown).toHaveLength(200);
		expect(hidden).toBe(50);
	});
});