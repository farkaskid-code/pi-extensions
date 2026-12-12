/** The project chip: dirname and git branch, with the theme's chip background when available. */

import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeLine, truncatePlain } from "./text.ts";

export const CHIP_BG_CANDIDATES: ThemeBg[] = ["toolPendingBg"];

/** Pick the first non-empty chip background token. */
export function pickChipBg(theme: Theme): ThemeBg | undefined {
	for (const token of CHIP_BG_CANDIDATES) {
		if (theme.getBgAnsi(token) !== "\x1b[49m") return token;
	}
	return undefined;
}

/** Render the project chip: dirname and branch, with a background when the theme has one. */
export function formatChip(
	theme: Theme,
	dirname: string,
	branch: string | null,
	dirty: boolean,
	maxWidth: number,
	chipBg: ThemeBg | undefined,
): string {
	let d = sanitizeLine(dirname);
	let b = branch ? sanitizeLine(branch) : "";
	const dirtyWidth = b && dirty ? 1 : 0;
	const contentMax = Math.max(1, maxWidth - 2);
	if (visibleWidth(d) + (b ? 3 + visibleWidth(b) + dirtyWidth : 0) > contentMax) {
		const sepWidth = b ? 3 + dirtyWidth : 0;
		const dMax = Math.min(18, Math.max(4, contentMax - sepWidth - 4));
		const dCandidate = truncatePlain(d, dMax);
		const bMax = Math.max(0, contentMax - sepWidth - visibleWidth(dCandidate));
		if (b && bMax >= 4) {
			d = dCandidate;
			b = truncatePlain(b, bMax);
		} else {
			b = "";
			d = truncatePlain(d, contentMax);
		}
	}
	const dirtySuffix = b && dirty ? theme.fg("warning", "*") : "";
	if (chipBg) {
		const body =
			theme.fg("text", ` ${d}`) +
			(b ? theme.fg("accent", ` ⑂ ${b}`) + dirtySuffix + " " : " ");
		return theme.bg(chipBg, body);
	}
	const text =
		theme.fg("text", d) + (b ? theme.fg("accent", ` ⑂ ${b}`) + dirtySuffix : "");
	return theme.fg("borderMuted", "[") + text + theme.fg("borderMuted", "]");
}