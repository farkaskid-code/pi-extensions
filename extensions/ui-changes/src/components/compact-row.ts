/** TUI components for compact tool rows: the header row, output body, and expanded command. */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

/** Minimum gap between a row's left label and its right-aligned status. */
const ROW_GAP = 5;

/** A single line with a left label and a right-aligned status. */
export class CompactRow implements Component {
	private left = "";
	private right = "";

	setLeft(left: string): void {
		this.left = left;
	}

	setRight(right: string): void {
		this.right = right;
	}

	/** Visible width of the status, so output can stop where the label stops. */
	rightWidth(): number {
		return visibleWidth(this.right);
	}

	render(width: number): string[] {
		const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
		if (inner < 8) return [truncateToWidth(this.left, inner, "…")];
		let right = this.right;
		const maxRight = Math.max(1, Math.floor(inner / 2));
		if (visibleWidth(right) > maxRight) right = truncateToWidth(right, maxRight, "…");
		const rightWidth = visibleWidth(right);
		const maxLeft = Math.max(1, inner - rightWidth - ROW_GAP);
		const left = truncateToWidth(this.left, maxLeft, "…");
		const gap = Math.max(1, inner - visibleWidth(left) - rightWidth);
		return [left + " ".repeat(gap) + right];
	}

	invalidate(): void {}
}

/** Gutter-prefixed output lines, truncated to the available width. */
export class CompactOutput implements Component {
	private theme: Theme;
	private lines: string[];
	private indent: number;
	private reserve: number;
	private expanded: boolean;
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;

	constructor(theme: Theme, lines: string[], indent: number, reserve = 0, expanded = false) {
		this.theme = theme;
		this.lines = lines;
		this.indent = Math.max(0, indent);
		this.reserve = Math.max(0, reserve);
		this.expanded = expanded;
	}

	render(width: number): string[] {
		if (this.lines.length === 0) return [];
		if (this.cachedLines !== undefined && this.cachedWidth === width) return this.cachedLines;
		const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
		const gutterWidth = this.indent + 2;
		let rendered: string[];
		if (inner <= gutterWidth) {
			rendered = this.lines.map((line) => truncateToWidth(line, inner, "…"));
		} else {
			const gutter = " ".repeat(this.indent) + this.theme.fg("borderMuted", "│ ");
			// Stop where the header's label stops, so the block reads as one column.
			const max = Math.max(1, inner - gutterWidth - ROW_GAP - this.reserve);
			if (this.expanded) {
				// Expanded shows the whole line, so wrap instead of cutting it at the edge.
				const bodyMax = Math.max(1, max - 2);
				rendered = [];
				for (const line of this.lines) {
					wrapTextWithAnsi(line, bodyMax).forEach((segment, index) =>
						rendered.push(gutter + (index === 0 ? segment : `  ${segment}`)),
					);
				}
			} else {
				rendered = this.lines.map((line) => gutter + truncateToWidth(line, max, "…"));
			}
		}
		this.cachedWidth = width;
		this.cachedLines = rendered;
		return rendered;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}
}

/** The full command, wrapped and gutter-prefixed, shown when a shell row expands. */
export class CompactCommand implements Component {
	private theme: Theme;
	private prompt: string;
	private command: string;
	private indent: number;
	private reserve: number;
	private wrappedWidth: number | undefined;
	private wrappedLines: string[] | undefined;

	constructor(theme: Theme, prompt: string, command: string, indent: number, reserve = 0) {
		this.theme = theme;
		this.prompt = prompt;
		this.command = command;
		this.indent = Math.max(0, indent);
		this.reserve = Math.max(0, reserve);
	}

	/** Wrap once per width; `wrapTextWithAnsi` breaks long words in linear time. */
	private wrap(width: number): string[] {
		if (this.wrappedLines === undefined || this.wrappedWidth !== width) {
			this.wrappedLines = wrapTextWithAnsi(this.command, width);
			this.wrappedWidth = width;
		}
		return this.wrappedLines;
	}

	render(width: number): string[] {
		const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
		const gutterWidth = this.indent + 2;
		const promptWidth = visibleWidth(this.prompt) + 1;
		// The gutter and prompt must both fit, or the first line overflows the row.
		if (inner <= gutterWidth + promptWidth) {
			return this.wrap(inner).map((line) =>
				truncateToWidth(this.theme.fg("mdCode", line), inner, "…"),
			);
		}
		const gutter = " ".repeat(this.indent) + this.theme.fg("mdCode", "│ ");
		// Stop where the header's label stops, so the block reads as one column.
		const max = Math.max(1, inner - gutterWidth - ROW_GAP - this.reserve);
		const bodyMax = Math.max(1, max - promptWidth);
		const lines = this.wrap(bodyMax);
		const contIndent = " ".repeat(promptWidth);
		return lines.map((line, index) => {
			const prefix = index === 0 ? this.theme.fg("mdCode", `${this.prompt} `) : contIndent;
			return gutter + prefix + truncateToWidth(this.theme.fg("mdCode", line), bodyMax, "…");
		});
	}

	invalidate(): void {
		this.wrappedWidth = undefined;
		this.wrappedLines = undefined;
	}
}