/** Line selection for tool output previews: cap, collapse, and hint lines. */

import type { Theme } from "@earendil-works/pi-coding-agent";

const TOOL_PREVIEW_LINES = 3;
/** Cap on lines shown for an expanded tool row. */
const TOOL_EXPANDED_MAX_LINES = 200;

export interface PreviewSelection {
	shown: string[];
	hidden: number;
}

/**
 * Select the lines to show before styling, so large outputs are not styled in full.
 * Blank lines are dropped; a single hidden line is kept as the last shown line so a
 * two-line result never shows a lone "… +1 line".
 */
export function selectPreviewLines(
	lines: string[],
	expanded: boolean,
	keep: "start" | "end",
): PreviewSelection {
	const max = expanded ? TOOL_EXPANDED_MAX_LINES : TOOL_PREVIEW_LINES;
	const shown: string[] = [];
	let hidden = 0;
	let overflow: string | undefined;
	if (!expanded && keep === "end") {
		for (let i = lines.length - 1; i >= 0; i--) {
			const line = lines[i];
			if (line.trim().length === 0) continue;
			if (shown.length < max) shown.unshift(line);
			else {
				if (hidden === 0) overflow = line;
				hidden++;
			}
		}
		if (hidden === 1 && overflow !== undefined) {
			shown.unshift(overflow);
			hidden = 0;
		}
	} else {
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			// Keep blank lines when expanded so paragraph structure survives; collapsed previews stay compact.
			if (!expanded && line.trim().length === 0) continue;
			if (shown.length < max) shown.push(line);
			else {
				if (hidden === 0) overflow = line;
				hidden++;
			}
		}
		if (hidden === 1 && overflow !== undefined) {
			shown.push(overflow);
			hidden = 0;
		}
	}
	return { shown, hidden };
}

/** Style the selected lines and append the "… +N lines" hint when lines are hidden. */
export function previewLines(
	theme: Theme,
	lines: string[],
	expanded: boolean,
	expandHint: string,
	keep: "start" | "end" = "start",
	style: (line: string, index: number) => string = (line) => line,
): string[] {
	const { shown, hidden } = selectPreviewLines(lines, expanded, keep);
	const styled = shown.map((line, index) => style(line, index));
	if (hidden > 0) {
		const unit = hidden === 1 ? "line" : "lines";
		const hint = expanded ? `… +${hidden} ${unit}` : `… +${hidden} ${unit} (${expandHint})`;
		styled.push(theme.fg("muted", hint));
	}
	return styled;
}