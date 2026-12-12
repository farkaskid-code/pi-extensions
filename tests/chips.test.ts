import { describe, expect, it } from "vitest";
import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import { formatChip, pickChipBg } from "../extensions/ui-changes/src/lib/chips.ts";

/** A theme that renders colors as plain text, so output is assertable. */
function fakeTheme(chipBg: string | null): Theme {
	return {
		fg: (_color: unknown, text: string) => text,
		bg: (_color: unknown, text: string) => text,
		getBgAnsi: (token: ThemeBg) => (token === "toolPendingBg" && chipBg !== null ? chipBg : "\x1b[49m"),
	} as unknown as Theme;
}

describe("pickChipBg", () => {
	it("returns the token when it has a background, undefined otherwise", () => {
		expect(pickChipBg(fakeTheme("\x1b[44m"))).toBe("toolPendingBg");
		expect(pickChipBg(fakeTheme(null))).toBeUndefined();
	});
});

describe("formatChip", () => {
	it("renders dirname and branch in brackets without a chip background", () => {
		expect(formatChip(fakeTheme(null), "proj", "main", false, 40, undefined)).toBe("[proj ⑂ main]");
	});

	it("marks dirty state only when a branch is shown", () => {
		expect(formatChip(fakeTheme(null), "proj", "main", true, 40, undefined)).toBe("[proj ⑂ main*]");
		expect(formatChip(fakeTheme(null), "proj", null, true, 40, undefined)).toBe("[proj]");
	});

	it("uses the chip background token when available", () => {
		const out = formatChip(fakeTheme("\x1b[44m"), "proj", "main", false, 40, "toolPendingBg");
		expect(out).toBe(" proj ⑂ main ");
	});

	it("truncates long content to the available width", () => {
		const out = formatChip(fakeTheme(null), "verylongprojectname".repeat(3), "main", false, 20, undefined);
		expect(out.length).toBeLessThanOrEqual(20);
	});
});