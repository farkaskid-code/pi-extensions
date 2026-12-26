/**
 * The compact editor: OpenCode-style panel with a top activity divider, the prompt,
 * and a status row with model › project on the left and session stats on the right.
 */

import { basename, resolve } from "node:path";
import {
	CustomEditor,
	type ContextUsage,
	type ExtensionContext,
	type KeybindingsManager,
	type Theme,
	type ThemeColor,
} from "@earendil-works/pi-coding-agent";
import {
	type EditorTheme,
	truncateToWidth,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { getCalibrationBridge } from "../lib/calibration-bridge.ts";
import { formatChip, pickChipBg } from "../lib/chips.ts";
import { debugLog } from "../lib/debug.ts";
import {
	CONTEXT_USAGE_MIN_MS,
	type TokenTotals,
	computeTotals,
	emptyAccumulator,
	formatAvgRate,
	formatDuration,
	formatTokens,
	renderBar,
} from "../lib/metrics.ts";
import { sanitizeLine, truncatePlain } from "../lib/text.ts";
import { type Segment, type UiState } from "../ui-state.ts";

export const TOP_SENTINEL = "\u0000TOP";
export const BOTTOM_SENTINEL = "\u0000BOTTOM";
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function parseHidden(line: string | undefined): number {
	if (!line) return 0;
	const match = line.match(/:(\d+)$/);
	return match ? Number(match[1]) : 0;
}

/** Set once the first time the editor's border layout stops matching the sentinels. */
let sentinelMismatchLogged = false;

export class UiEditor extends CustomEditor {
	private uiState: UiState;
	private ctx: ExtensionContext;
	private getTheme: () => Theme;
	private editorKeybindings: KeybindingsManager;
	private contentLineCount = 0;
	private topHidden = 0;
	private bottomHidden = 0;
	private totals = emptyAccumulator();
	private totalsLeafId = "";
	private contextKey = "";
	private contextAt = 0;
	private cachedContextUsage: ContextUsage | undefined;
	private lastLines: string[] = [""];

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		state: UiState,
		ctx: ExtensionContext,
		getTheme: () => Theme,
	) {
		super(tui, theme, keybindings, { embedWorkingStatus: false });
		this.uiState = state;
		this.ctx = ctx;
		this.getTheme = getTheme;
		this.editorKeybindings = keybindings;
	}

	override handleInput(data: string): void {
		// Match CustomEditor's precedence: autocomplete page keys win over app actions.
		if (
			this.isShowingAutocomplete() &&
			(this.editorKeybindings.matches(data, "tui.select.pageUp") ||
				this.editorKeybindings.matches(data, "tui.select.pageDown"))
		) {
			super.handleInput(data);
			return;
		}
		// Shift+Tab (app.thinking.cycle) cycles calibration profiles when the
		// current model has any; otherwise fall through to Pi's stock cycle.
		if (this.editorKeybindings.matches(data, "app.thinking.cycle")) {
			try {
				const bridge = getCalibrationBridge();
				if (bridge?.cycle(this.ctx, "next")) {
					this.uiState.requestRender();
					return;
				}
			} catch (error) {
				debugLog("editor.calibrationCycle", error);
			}
		}
		super.handleInput(data);
	}

	protected renderTopBorder(_width: number, hiddenLineCount: number): string {
		return `${TOP_SENTINEL}:${hiddenLineCount}`;
	}

	protected renderBottomBorder(_width: number, hiddenLineCount: number): string {
		return `${BOTTOM_SENTINEL}:${hiddenLineCount}`;
	}

	render(width: number): string[] {
		try {
			return this.renderInternal(width);
		} catch (error) {
			debugLog("editor.render", error);
			// Stale lines may come from a wider terminal; clamp them to this width.
			const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
			return this.lastLines.map((line) => truncateToWidth(line, inner, "…"));
		}
	}

	private renderInternal(width: number): string[] {
		const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
		// A failure here reaches render(), which clamps the stale frame to this width.
		const raw = super.render(inner);
		let topIdx = -1;
		let bottomIdx = -1;
		for (let i = 0; i < raw.length; i++) {
			if (raw[i].startsWith(`${TOP_SENTINEL}:`)) topIdx = i;
			else if (raw[i].startsWith(`${BOTTOM_SENTINEL}:`)) bottomIdx = i;
		}
		if ((topIdx < 0 || bottomIdx < 0) && !sentinelMismatchLogged) {
			sentinelMismatchLogged = true;
			debugLog("editor.sentinels", "editor borders no longer match the TOP/BOTTOM sentinels");
		}
		this.topHidden = parseHidden(topIdx >= 0 ? raw[topIdx] : undefined);
		this.bottomHidden = parseHidden(bottomIdx >= 0 ? raw[bottomIdx] : undefined);
		const content = topIdx >= 0 ? raw.slice(topIdx + 1, bottomIdx >= 0 ? bottomIdx : raw.length) : raw;
		const autocomplete = bottomIdx >= 0 ? raw.slice(bottomIdx + 1) : [];

		const chrome = this.renderChrome(inner);
		const lines: string[] = [];
		lines.push(this.prefix(chrome.topLine, inner));
		for (const line of content) lines.push(this.prefix(line, inner));
		for (const line of autocomplete) lines.push(this.prefix(line, inner));
		lines.push(this.prefix("", inner));
		lines.push(this.prefix(chrome.statusRow, inner));
		this.contentLineCount = content.length;
		this.lastLines = lines;
		return lines;
	}

	/** The border and status row. If they fail, the editor content still renders. */
	private renderChrome(inner: number): { topLine: string; statusRow: string } {
		try {
			const theme = this.getTheme();
			const snapshot = this.getCached();
			return {
				topLine: this.buildTopLine(inner, theme, snapshot.totals),
				statusRow: this.buildStatusRow(inner, theme, snapshot),
			};
		} catch (error) {
			debugLog("editor.chrome", error);
			return { topLine: "─".repeat(inner), statusRow: "" };
		}
	}

	private buildTopLine(inner: number, theme: Theme, totals: TokenTotals): string {
		const activity = this.buildActivityLine(theme, totals);
		if (activity && inner > 4) {
			const activityText = truncateToWidth(activity, inner - 4, "…");
			const fill = Math.max(0, inner - 4 - visibleWidth(activityText));
			return (
				theme.fg("borderMuted", "── ") +
				activityText +
				theme.fg("borderMuted", " " + "─".repeat(fill))
			);
		}
		return theme.fg("borderMuted", "─".repeat(inner));
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		try {
			if (!Number.isFinite(event.y)) return undefined;
			// Before the first render the layout is unknown; pass the event through untouched.
			if (this.contentLineCount === 0) return super.handleMouse(event);
			let editorY: number;
			if (event.y < 1) editorY = 0;
			else if (event.y < 1 + this.contentLineCount) editorY = event.y;
			else editorY = event.y + 1;
			return super.handleMouse({ ...event, y: editorY });
		} catch (error) {
			debugLog("editor.handleMouse", error);
			return undefined;
		}
	}

	private prefix(content: string, inner: number): string {
		return content + " ".repeat(Math.max(0, inner - visibleWidth(content)));
	}

	private getUptime(): number {
		return (
			this.uiState.busyMs +
			(this.uiState.busyStart !== null ? performance.now() - this.uiState.busyStart : 0)
		);
	}

	private buildActivityLine(theme: Theme, totals: TokenTotals): string {
		if (this.uiState.promptTitle) {
			const title = sanitizeLine(this.uiState.promptTitle);
			if (title) return theme.fg("accent", "?") + " " + theme.fg("muted", title);
		}
		// Session-average speed belongs to the session-progress states, not the exception states.
		const rate = formatAvgRate(totals);
		const rateText = rate ? " " + theme.fg("dim", `· ${rate}`) : "";
		if (this.uiState.busyStart !== null) {
			const frame = SPINNER[Math.floor(Date.now() / 100) % SPINNER.length];
			const uptime = formatDuration(this.getUptime());
			return (
				theme.fg("accent", frame) +
				" " +
				theme.fg("muted", "Working") +
				" " +
				theme.fg("dim", `· ${uptime}`) +
				rateText
			);
		}
		if (this.uiState.lastError) {
			const error = sanitizeLine(this.uiState.lastError);
			if (error) return theme.fg("error", "✕") + " " + theme.fg("error", error);
		}
		const uptime = this.getUptime();
		const uptimeText = uptime > 0 ? theme.fg("dim", ` · ${formatDuration(uptime)} worked`) : "";
		return theme.fg("dim", "○") + " " + theme.fg("muted", "Idle") + uptimeText + rateText;
	}

	private buildStatusRow(
		inner: number,
		theme: Theme,
		snapshot: { totals: TokenTotals; contextUsage: ContextUsage | undefined },
	): string {
		const { totals, contextUsage } = snapshot;
		if (inner < 8) {
			const right = this.buildRightSegments(totals, contextUsage, theme)
				.map((segment) => segment.text)
				.join("  ");
			return truncateToWidth(right, inner, "…");
		}
		const leftFixed = this.formatModel(theme) + " " + theme.fg("dim", "›") + " ";
		const rightSegments = this.buildRightSegments(totals, contextUsage, theme);
		let right = rightSegments.map((segment) => segment.text).join("  ");
		let availableForChip = inner - visibleWidth(leftFixed) - visibleWidth(right) - 2;
		while (availableForChip < 8 && rightSegments.length > 2) {
			let minIdx = 0;
			for (let i = 1; i < rightSegments.length; i++) {
				if (rightSegments[i].priority < rightSegments[minIdx].priority) minIdx = i;
			}
			rightSegments.splice(minIdx, 1);
			right = rightSegments.map((segment) => segment.text).join("  ");
			availableForChip = inner - visibleWidth(leftFixed) - visibleWidth(right) - 2;
		}
		if (visibleWidth(right) > inner - 6) {
			right = truncateToWidth(right, Math.max(1, inner - 6), "…");
		}
		const chip = this.renderChip(Math.max(8, availableForChip), theme);
		const left = leftFixed + chip;
		let gap = inner - visibleWidth(left) - visibleWidth(right);
		if (gap < 2) {
			const maxLeft = Math.max(4, inner - visibleWidth(right) - 2);
			const truncated = truncateToWidth(left, maxLeft, "…");
			gap = Math.max(0, inner - visibleWidth(truncated) - visibleWidth(right));
			return truncated + " ".repeat(gap) + right;
		}
		return left + " ".repeat(gap) + right;
	}

	private buildRightSegments(
		totals: TokenTotals,
		contextUsage: ContextUsage | undefined,
		theme: Theme,
	): Segment[] {
		const segments: Segment[] = [];

		// Context: absolute size for precision, bar for the ratio and the threshold color.
		// pi reports a null percent right after compaction, until a fresh response measures the
		// new context. Keep the segment in place then, so the status row does not reflow.
		const percent = contextUsage?.percent;
		const percentValue = percent != null && Number.isFinite(percent) ? percent : null;
		const contextWindow = contextUsage?.contextWindow ?? 0;
		if (contextWindow > 0) {
			const usedTokens = contextUsage?.tokens;
			const sizeText =
				usedTokens != null && Number.isFinite(usedTokens)
					? `${formatTokens(usedTokens)}/${formatTokens(contextWindow)}`
					: `—/${formatTokens(contextWindow)}`;
			const color: ThemeColor =
				percentValue == null
					? "dim"
					: percentValue > 90
						? "error"
						: percentValue > 70
							? "warning"
							: "accent";
			const comp =
				this.uiState.compactionCount > 0
					? theme.fg("dim", " · ") + theme.fg("muted", `${this.uiState.compactionCount} comp`)
					: "";
			segments.push({
				id: "ctx",
				text:
					theme.fg("dim", sizeText) +
					" " +
					renderBar(theme, percentValue ?? 0, color, pickChipBg(theme)) +
					comp,
				priority: 95,
			});
		}

		segments.push({
			id: "tokens",
			text:
				theme.bold(theme.fg("text", "↑")) +
				theme.fg("text", formatTokens(totals.input)) +
				" " +
				theme.bold(theme.fg("text", "↓")) +
					theme.fg("text", formatTokens(totals.output)),
			priority: 70,
		});

		// Gate on reads, not writes: a freshly written cache has nothing to hit yet, and
		// showing "hit 0%" on the first turn reads as a broken cache.
		if (totals.recentCacheRead > 0 && totals.recentPromptTokens > 0) {
			const hit = Math.round((totals.recentCacheRead / totals.recentPromptTokens) * 100);
			segments.push({
				id: "cacheHit",
				text: theme.fg("muted", "hit") + " " + theme.fg("text", `${hit}%`),
				priority: 62,
			});
		}

		if (Number.isFinite(totals.cost) && totals.cost > 0) {
			segments.push({
				id: "cost",
				text:
					theme.fg("muted", "$") +
					theme.fg("text", totals.cost < 0.01 ? totals.cost.toFixed(3) : totals.cost.toFixed(2)),
				priority: 65,
			});
		}
		if (this.topHidden > 0) {
			segments.push({ id: "scrollUp", text: theme.fg("dim", `↑${this.topHidden}`), priority: 30 });
		}
		if (this.bottomHidden > 0) {
			segments.push({ id: "scrollDown", text: theme.fg("dim", `↓${this.bottomHidden}`), priority: 30 });
		}
		const statuses = this.uiState.footerData
			? [...this.uiState.footerData.getExtensionStatuses()]
					.filter(([key]) => key !== "calibration")
					.sort(([a], [b]) => a.localeCompare(b))
					.map(([, text]) => sanitizeLine(text))
					.filter(Boolean)
					.join(" · ")
			: "";
		if (statuses) {
			segments.push({ id: "statuses", text: theme.fg("dim", statuses), priority: 40 });
		}
		return segments.filter((segment) => visibleWidth(segment.text) > 0);
	}

	private getCalibrationProfile(): string | undefined {
		const raw = this.uiState.footerData?.getExtensionStatuses().get("calibration");
		if (!raw) return undefined;
		const name = sanitizeLine(raw);
		return name || undefined;
	}

	private formatModel(theme: Theme): string {
		const model = this.ctx.model;
		if (!model) return theme.fg("muted", "no-model");
		const rawName =
			typeof model.name === "string" && model.name
				? model.name
				: typeof model.id === "string" && model.id
					? model.id
					: "model";
		const name = truncatePlain(rawName, 28);
		let text = theme.fg("muted", name);
		const profile = this.getCalibrationProfile();
		if (profile) {
			// A profile implies its thinking level, so show the profile instead of `(level)`.
			text += theme.fg("dim", " · ") + theme.fg("accent", truncatePlain(profile, 14));
		} else if (model.reasoning) {
			const level = this.ctx.thinkingLevel || "off";
			text += theme.fg("dim", ` (${level})`);
		}
		return text;
	}

	private renderChip(maxWidth: number, theme: Theme): string {
		const chipBg = pickChipBg(theme);
		const cwd = this.ctx.sessionManager.getCwd();
		const home = process.env.HOME || process.env.USERPROFILE;
		let dirname: string;
		if (home && resolve(cwd) === resolve(home)) dirname = "~";
		else if (resolve(cwd) === resolve("/")) dirname = "/";
		else dirname = basename(cwd) || cwd;
		const branch = this.uiState.footerData?.getGitBranch() ?? null;
		return formatChip(theme, dirname, branch, this.uiState.gitDirty, maxWidth, chipBg);
	}

	private getCached(): { totals: TokenTotals; contextUsage: ContextUsage | undefined } {
		const sessionManager = this.ctx.sessionManager;
		const sessionId = sessionManager.getSessionId?.() ?? "";
		const leafId = sessionManager.getLeafId?.() ?? "";

		// Totals cover the current branch only. getEntries() would mix usage from
		// abandoned branches into the totals and the cache-hit window, so rescan the
		// leaf path whenever it moves. O(entries), but only on leaf changes.
		if (leafId !== this.totalsLeafId) {
			this.totalsLeafId = leafId;
			this.totals = computeTotals(sessionManager.getBranch());
		}

		// Context usage rebuilds the session projection, so throttle it while a turn is busy.
		const model = this.ctx.model;
		const contextKey = `${sessionId}\0${leafId}\0${model?.id ?? ""}\0${model?.contextWindow ?? 0}`;
		if (contextKey !== this.contextKey) {
			const now = Date.now();
			if (this.uiState.busyStart === null || now - this.contextAt >= CONTEXT_USAGE_MIN_MS) {
				this.cachedContextUsage = this.ctx.getContextUsage();
				this.contextKey = contextKey;
				this.contextAt = now;
			}
		}

		return { totals: this.totals.totals, contextUsage: this.cachedContextUsage };
	}
}