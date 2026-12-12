/**
 * UI Changes Extension
 *
 * Replaces the built-in editor and footer with a compact OpenCode-style panel:
 * a top activity divider, the prompt, and a status row with model › project on
 * the left and session stats on the right.
 *
 * Also renders built-in tool calls as compact, muted rows: one header line with
 * a right-aligned status, followed by a short dim output preview. Clicking a row
 * still expands the full output.
 *
 * Folds in the session metrics from the old session-metrics extension.
 */

import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
	AssistantMessageComponent,
	CustomEditor,
	Theme,
	type AgentToolResult,
	type AppKeybinding,
	type ContextUsage,
	type ExtensionAPI,
	type ExtensionContext,
	type KeybindingsManager,
	type ReadonlyFooterDataProvider,
	type ThemeBg,
	type ThemeColor,
	type ThemeAppearance,
	type ToolExecutionStartEvent,
	type ToolRenderers,
	type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import {
	backgroundAnsi,
	type Component,
	Container,
	type EditorTheme,
	mixColors,
	rgbColor,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const TOP_SENTINEL = "\u0000TOP";
const BOTTOM_SENTINEL = "\u0000BOTTOM";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const CHIP_BG_CANDIDATES: ThemeBg[] = ["toolPendingBg"];

/**
 * Opt-in diagnostics. Set `PI_UI_CHANGES_DEBUG` to a file path, or to `1` for a
 * file in the temp directory, to record errors this extension swallows. Off by
 * default so a healthy session writes nothing.
 */
const DEBUG_TARGET = process.env.PI_UI_CHANGES_DEBUG;

/** Minimum gap between identical diagnostics, so a failing render cannot flood the log. */
const DEBUG_REPEAT_MS = 5000;
const debugLastLogged = new Map<string, number>();

function debugLog(scope: string, error: unknown): void {
	if (!DEBUG_TARGET) return;
	try {
		const now = Date.now();
		const last = debugLastLogged.get(scope);
		if (last !== undefined && now - last < DEBUG_REPEAT_MS) return;
		debugLastLogged.set(scope, now);
		const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		const target = DEBUG_TARGET === "1" ? join(tmpdir(), "pi-ui-changes.log") : DEBUG_TARGET;
		appendFileSync(target, `${new Date().toISOString()} ${scope}: ${detail}\n`);
	} catch {
		// Diagnostics must never break rendering.
	}
}

/**
 * Panel backgrounds for the transcript. `customMessageBg` is dropped so compaction,
 * branch summaries, and skill blocks read as plain lines. `null` means transparent.
 * `userMessageBg` is handled separately, in {@link userPanelAnsi}.
 */
const BACKGROUND_OVERRIDES = new Map<ThemeBg, ThemeBg | null>([["customMessageBg", null]]);

/** The escape a theme uses for "no background". */
const DEFAULT_BACKGROUND = "\x1b[49m";

/**
 * How far the user-message panel is pulled from `toolPendingBg` toward the appearance's
 * extreme. The panel is the only filled surface left in the transcript, so it stays a
 * distinct channel; this only dials its weight down.
 *
 * The lever's strength depends on how far the terminal background sits from that extreme,
 * which pi does not expose: a dark terminal at #242933 needs ~0.08, a white one ~0.60 for
 * the same reduction. Past ~0.15 on a dark terminal the panel crosses below the background
 * and reads as a hole, so tune by eye rather than by formula.
 */
const USER_PANEL_MIX: Record<ThemeAppearance, number> = { dark: 0.08, light: 0.6 };

/** Computed panel escapes, one per theme instance. `bg()` is on the render hot path. */
const userPanelCache = new WeakMap<Theme, string>();

/**
 * The user-message panel: `toolPendingBg` mixed toward black (dark themes) or white (light
 * themes), which approximates mixing toward the terminal background. pi resolves that
 * background internally but does not expose it as a token, so this is the closest stand-in.
 */
function userPanelAnsi(theme: Theme): string {
	const cached = userPanelCache.get(theme);
	if (cached !== undefined) return cached;
	const appearance = theme.appearance;
	const extreme = appearance === "light" ? rgbColor(255, 255, 255) : rgbColor(0, 0, 0);
	const mix = USER_PANEL_MIX[appearance] ?? USER_PANEL_MIX.dark;
	const ansi = backgroundAnsi(mixColors(theme.colors.toolPendingBg, extreme, mix), theme.getColorMode());
	userPanelCache.set(theme, ansi);
	return ansi;
}

type BgMethod = (this: Theme, color: ThemeBg, text: string) => string;
type PatchedBgMethod = BgMethod & { __owner?: object; __original?: BgMethod };

/**
 * Identifies this module instance. A reload re-evaluates the module, so a fresh token
 * means "patch again"; the same token means "already patched, do not stack".
 */
const PATCH_OWNER = {};

/**
 * Apply {@link BACKGROUND_OVERRIDES} and the {@link userPanelAnsi} panel through
 * `Theme.prototype.bg`.
 *
 * The system theme is rebuilt whenever the terminal reports its colors, so this
 * patches the prototype rather than an instance: every current and future theme
 * inherits it, and every other token stays terminal-derived.
 *
 * Re-patching on reload is deliberate. The patched function closes over this module
 * load's overrides, so keeping the previous one would pin the panel to a stale value
 * until pi restarts. Unwrapping through `__original` keeps the chain one deep.
 *
 * The patch lives for the process lifetime: removing the extension needs a restart,
 * not just a reload.
 */
function applyBackgroundOverrides(themeClass: { prototype: Theme }): boolean {
	const proto = themeClass.prototype as unknown as { bg: PatchedBgMethod };
	const current = proto.bg;
	if (current.__owner === PATCH_OWNER) return false;
	const original = current.__original ?? current;
	const patched: PatchedBgMethod = function (this: Theme, color: ThemeBg, text: string): string {
		if (color === "userMessageBg") return userPanelAnsi(this) + text + DEFAULT_BACKGROUND;
		const override = BACKGROUND_OVERRIDES.get(color);
		if (override === null) return text;
		if (override !== undefined) return original.call(this, override, text);
		return original.call(this, color, text);
	};
	patched.__owner = PATCH_OWNER;
	patched.__original = original;
	proto.bg = patched;
	return true;
}

// Patch at load so the override is in place before the first frame renders. A
// pi upgrade that renames `bg` must not take the whole extension down.
try {
	applyBackgroundOverrides(Theme);
} catch (error) {
	debugLog("theme.patch.load", error);
}

/** How long each dot phase of the active thinking label lasts. */
const THINKING_DOT_MS = 300;

/** Measured thinking time per assistant message, keyed by the message's start timestamp. */
const thinkingDurations = new Map<number, number>();

/** Start of the thinking run currently streaming, if one is open. */
let liveThinkingStart: number | null = null;

/** The parts of an assistant message this extension reads. */
interface ThinkingMessage {
	content: Array<{ type: string }>;
	timestamp: number;
	usage?: { reasoning?: number };
}

function asThinkingMessage(message: unknown): ThinkingMessage | undefined {
	if (!message || typeof message !== "object") return undefined;
	const record = message as { content?: unknown; timestamp?: unknown };
	if (!Array.isArray(record.content) || typeof record.timestamp !== "number") return undefined;
	return record as ThinkingMessage;
}

/**
 * The label for a collapsed thinking block. While a run is streaming the dots are the
 * spinner; once it ends the measured duration and the provider's reasoning tokens take
 * over. Tokens only arrive with the final stream chunk, so they appear at `message_end`.
 */
function thinkingLabel(message: ThinkingMessage, streaming: boolean): string | undefined {
	const last = message.content[message.content.length - 1];
	if (streaming && last?.type === "thinking") {
		return `Thinking${".".repeat((Math.floor(Date.now() / THINKING_DOT_MS) % 3) + 1)}`;
	}
	if (!message.content.some((block) => block.type === "thinking")) return undefined;
	const parts = ["Thought"];
	const duration = thinkingDurations.get(message.timestamp);
	if (duration !== undefined && duration > 0) parts.push(formatDuration(duration));
	const tokens = message.usage?.reasoning;
	if (typeof tokens === "number" && tokens > 0) parts.push(`${formatTokens(tokens)} tok`);
	return parts.join(" · ");
}

type UpdateContentMethod = (this: unknown, message: unknown, isStreaming?: boolean) => void;
type PatchedUpdateContent = UpdateContentMethod & { __owner?: object; __original?: UpdateContentMethod };

/**
 * Replace the static "Thinking..." label with a computed one, per message.
 *
 * `ctx.ui.setHiddenThinkingLabel()` cannot do this: it is a global setter that stamps the
 * same string onto every assistant message in the chat. `updateContent` runs per component
 * with that component's own message, so each block keeps its own numbers.
 */
function applyThinkingLabel(componentClass: { prototype: object }): boolean {
	const proto = componentClass.prototype as { updateContent: PatchedUpdateContent };
	const current = proto.updateContent;
	if (current.__owner === PATCH_OWNER) return false;
	const original = current.__original ?? current;
	const patched: PatchedUpdateContent = function (this: unknown, message: unknown, isStreaming?: boolean) {
		const parsed = asThinkingMessage(message);
		if (parsed) {
			const streaming = isStreaming ?? (this as { isStreaming?: boolean }).isStreaming ?? false;
			const label = thinkingLabel(parsed, streaming);
			if (label !== undefined) (this as { hiddenThinkingLabel?: string }).hiddenThinkingLabel = label;
		}
		return original.call(this, message, isStreaming);
	};
	patched.__owner = PATCH_OWNER;
	patched.__original = original;
	proto.updateContent = patched;
	return true;
}

try {
	applyThinkingLabel(AssistantMessageComponent);
} catch (error) {
	debugLog("thinking.patch.load", error);
}

/**
 * Patch the class pi actually renders with, in case it is a subclass of the imported
 * `Theme`. A pi upgrade that renames `bg` makes this a silent no-op; the extension then
 * renders with the stock theme rather than failing.
 */
function patchLiveThemeClass(ctx: ExtensionContext): void {
	const liveClass = ctx.ui.theme?.constructor as { prototype: Theme } | undefined;
	if (liveClass && liveClass !== Theme) applyBackgroundOverrides(liveClass);
}

interface TokenTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	/** Prompt tokens summed over the last few assistant messages, for a stable cache-hit rate. */
	recentPromptTokens: number;
	recentCacheRead: number;
	/** Output tokens from assistant messages that recorded a generation duration. */
	generationOutput: number;
	/** Total generation duration for those messages, in milliseconds. */
	generationMs: number;
}

const zeroTotals: TokenTotals = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	cost: 0,
	recentPromptTokens: 0,
	recentCacheRead: 0,
	generationOutput: 0,
	generationMs: 0,
};

interface UiState {
	busyMs: number;
	busyStart: number | null;
	/** Tool labels by tool call id, so parallel calls attribute errors correctly. */
	activeTools: Map<string, string>;
	promptTitle: string | null;
	lastError: string | null;
	compactionCount: number;
	gitDirty: boolean;
	footerData: ReadonlyFooterDataProvider | undefined;
	requestRender: () => void;
}

interface Segment {
	id: string;
	text: string;
	priority: number;
}

/** Format busy time compactly: "45s", "1m30s", "2h05m30s". */
function formatDuration(ms: number): string {
	if (!Number.isFinite(ms)) return "—";
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const s = totalSeconds % 60;
	if (totalSeconds < 1) return ms > 0 ? "<1s" : "0s";
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const m = Math.floor(totalSeconds / 60) % 60;
	const h = Math.floor(totalSeconds / 3600);
	if (h === 0) return `${m}m${s}s`;
	return `${h}h${String(m).padStart(2, "0")}m${String(s).padStart(2, "0")}s`;
}

/** One decimal place, dropping a trailing ".0". */
function formatDecimal(value: number): string {
	return value.toFixed(1).replace(/\.0$/, "");
}

/** Format token counts for compact display. */
function formatTokens(count: number): string {
	if (!Number.isFinite(count)) return "—";
	if (count < 1000) return count.toString();
	if (count < 10000) return `${formatDecimal(count / 1000)}k`;
	if (count < 1000000) {
		const k = Math.round(count / 1000);
		// Rounding reaches 1000k just below a million; never claim 1M early.
		return k < 1000 ? `${k}k` : "999k";
	}
	if (count < 10000000) return `${formatDecimal(count / 1000000)}M`;
	return `${Math.round(count / 1000000)}M`;
}

/** Session-average output speed, e.g. "avg 55 tok/s". Empty until something has been timed. */
function formatAvgRate(totals: TokenTotals): string {
	if (totals.generationMs <= 0 || totals.generationOutput <= 0) return "";
	const rate = totals.generationOutput / (totals.generationMs / 1000);
	if (!Number.isFinite(rate) || rate <= 0) return "";
	return `avg ${Math.round(rate)} tok/s`;
}

const BAR_CELLS = 10;
const BAR_PARTIALS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
/** Assistant messages averaged for the cache-hit rate, so it does not swing after a compaction. */
const CACHE_HIT_WINDOW = 5;
/** Context usage rebuilds the session projection, so recompute it at most this often while busy. */
const CONTEXT_USAGE_MIN_MS = 250;

/**
 * Ten-cell bar with sub-cell precision; the fill carries the threshold color.
 * The track is a solid background rather than shade glyphs: a partial block only
 * paints a fraction of its cell, so without a background the remainder shows the
 * terminal background and punches a notch between the fill and the track.
 */
function renderBar(
	theme: Theme,
	percent: number,
	color: ThemeColor,
	trackBg: ThemeBg | undefined,
): string {
	const exact = (Math.max(0, Math.min(100, percent)) / 100) * BAR_CELLS;
	let full = Math.floor(exact);
	let partial = Math.round((exact - full) * 8);
	if (partial >= 8) {
		full += 1;
		partial = 0;
	}
	full = Math.min(BAR_CELLS, full);
	const empty = Math.max(0, BAR_CELLS - full - (partial > 0 ? 1 : 0));
	const fill = "█".repeat(full) + (BAR_PARTIALS[partial] ?? "");
	const body = (fill ? theme.fg(color, fill) : "") + " ".repeat(empty);
	return trackBg ? theme.style(body, { bg: trackBg }) : body;
}

function countCompactions(ctx: ExtensionContext): number {
	try {
		return ctx.sessionManager.getBranch().filter((entry) => entry.type === "compaction").length;
	} catch (error) {
		debugLog("countCompactions", error);
		return 0;
	}
}

/** Collapse arbitrary text to a single safe line. */
function sanitizeLine(text: string): string {
	if (typeof text !== "string") return "";
	return text
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
		.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

type SessionEntries = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;

interface RecentPrompt {
	prompt: number;
	cacheRead: number;
}

/** Running totals plus the recent-prompt window, so new entries can be folded in. */
interface TotalsAccumulator {
	totals: TokenTotals;
	recent: RecentPrompt[];
}

function emptyAccumulator(): TotalsAccumulator {
	return { totals: { ...zeroTotals }, recent: [] };
}

/** Fold branch entries into fresh totals. O(entries). */
function computeTotals(entries: SessionEntries): TotalsAccumulator {
	const acc = emptyAccumulator();
	const t = acc.totals;
	for (const entry of entries) {
		if (entry.type === "usage" && entry.usage) {
			t.input += entry.usage.input ?? 0;
			t.output += entry.usage.output ?? 0;
			t.cacheRead += entry.usage.cacheRead ?? 0;
			t.cacheWrite += entry.usage.cacheWrite ?? 0;
			t.cost += entry.usage.cost?.total ?? 0;
		} else if (entry.type === "message" && entry.message?.role === "assistant") {
			const u = entry.message.usage;
			if (!u) continue; // unvalidated session files may lack usage on assistant messages
			t.input += u.input ?? 0;
			t.output += u.output ?? 0;
			t.cacheRead += u.cacheRead ?? 0;
			t.cacheWrite += u.cacheWrite ?? 0;
			t.cost += u.cost?.total ?? 0;
			const prompt = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
			if (prompt > 0) {
				acc.recent.push({ prompt, cacheRead: u.cacheRead ?? 0 });
				if (acc.recent.length > CACHE_HIT_WINDOW) acc.recent.shift();
			}
			const duration = entry.message.durationMs;
			if (
				typeof duration === "number" &&
				Number.isFinite(duration) &&
				duration > 0 &&
				(u.output ?? 0) > 0
			) {
				t.generationOutput += u.output ?? 0;
				t.generationMs += duration;
			}
		} else if (entry.type === "message" && entry.message?.role === "toolResult" && entry.message.usage) {
			const u = entry.message.usage;
			t.input += u.input ?? 0;
			t.output += u.output ?? 0;
			t.cacheRead += u.cacheRead ?? 0;
			t.cacheWrite += u.cacheWrite ?? 0;
			t.cost += u.cost?.total ?? 0;
		} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
			const u = entry.usage;
			t.input += u.input ?? 0;
			t.output += u.output ?? 0;
			t.cacheRead += u.cacheRead ?? 0;
			t.cacheWrite += u.cacheWrite ?? 0;
			t.cost += u.cost?.total ?? 0;
		}
	}
	t.recentPromptTokens = 0;
	t.recentCacheRead = 0;
	for (const item of acc.recent) {
		t.recentPromptTokens += item.prompt;
		t.recentCacheRead += item.cacheRead;
	}
	return acc;
}

/** Truncate plain text without leaving ANSI resets inside styled strings. */
function truncatePlain(text: string, maxWidth: number, ellipsis = "…"): string {
	return truncateToWidth(sanitizeLine(text), maxWidth, ellipsis).replace(/\x1b\[[0-9;]*m/g, "");
}

/** Short label for the current tool call. */
function formatTool(event: ToolExecutionStartEvent): string {
	const args = event.args ?? {};
	const name = typeof event.toolName === "string" && event.toolName ? event.toolName : "tool";
	const path = typeof args.path === "string" ? args.path : undefined;
	const command = typeof args.command === "string" ? args.command : undefined;
	const pattern = typeof args.pattern === "string" ? args.pattern : undefined;
	let detail = "";
	if ((name === "bash" || name === "powershell") && command) detail = command;
	else if (path) detail = basename(path);
	else if (pattern) detail = pattern;
	const text = detail ? `${name} ${detail}` : name;
	return truncatePlain(text, 32);
}

const TOOL_PREVIEW_LINES = 3;
/** Cap on lines shown for an expanded tool row. */
const TOOL_EXPANDED_MAX_LINES = 200;
const COMPACT_TOOL_NAMES = new Set([
	"bash",
	"powershell",
	"read",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
]);

type ToolArgs = Record<string, unknown>;

type ToolResult = AgentToolResult<unknown>;

interface CompactToolContext {
	args: unknown;
	cwd: string;
	expanded: boolean;
	isPartial: boolean;
	isError: boolean;
	durationMs: number | undefined;
	outputPad: number;
	state: Record<string, unknown>;
	lastComponent: Component | undefined;
	invalidate: () => void;
	keyHint: (id: AppKeybinding, description: string) => string;
}

interface CompactToolState {
	header?: CompactRow;
	/** Last rendered row, reused while the result, args, options, and theme are unchanged. */
	cache?: {
		content: unknown;
		details: unknown;
		args: unknown;
		expanded: boolean;
		isPartial: boolean;
		isError: boolean;
		theme: Theme;
		durationMs: number | undefined;
		outputPad: number;
		status: string;
		component: Component;
	};
}

/** Minimum gap between a row's left label and its right-aligned status. */
const ROW_GAP = 5;

/** A single line with a left label and a right-aligned status. */
class CompactRow implements Component {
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
class CompactOutput implements Component {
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

/** Remove ANSI escapes, control characters, and bidi overrides while keeping newlines and tabs. */
function stripAnsi(text: string): string {
	return text
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
		.replace(/\r/g, "")
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}

/** The full command, wrapped and gutter-prefixed, shown when a shell row expands. */
class CompactCommand implements Component {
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

function getText(result: ToolResult): string {
	const content = Array.isArray(result.content) ? result.content : [];
	const parts: string[] = [];
	for (const item of content) {
		if (item.type === "text" && typeof item.text === "string") parts.push(stripAnsi(item.text));
	}
	return parts.join("\n");
}

function argString(args: unknown, ...keys: string[]): string {
	if (!args || typeof args !== "object") return "";
	const record = args as ToolArgs;
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value) return value;
	}
	return "";
}

function shortPath(path: string): string {
	if (!path) return "";
	const clean = sanitizeLine(path);
	const home = process.env.HOME || process.env.USERPROFILE;
	if (home) {
		const normalizedHome = home.replace(/[\\/]+$/, "");
		if (clean === normalizedHome) return "~";
		if (clean.startsWith(normalizedHome + "/") || clean.startsWith(normalizedHome + "\\")) {
			return "~" + clean.slice(normalizedHome.length);
		}
	}
	return clean;
}

function parseLineNumber(value: unknown): number | undefined {
	if (typeof value === "string" && value.trim() !== "") value = Number(value);
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function formatReadRange(offset: unknown, limit: unknown): string {
	const start = parseLineNumber(offset);
	const count = parseLineNumber(limit);
	if (start == null && count == null) return "";
	if (start != null && count != null) return `:${start}-${start + count - 1}`;
	if (start != null) return `:${start}+`;
	return `:${count} lines`;
}

function formatToolTime(ms: number | undefined): string {
	if (ms == null || !Number.isFinite(ms)) return "";
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
	return formatDuration(ms);
}

function totalLines(text: string): number {
	if (!text) return 0;
	const lines = text.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

function countLines(text: string): number {
	if (!text) return 0;
	return text.split("\n").filter((line) => line.trim().length > 0).length;
}

function firstLine(text: string): string {
	const line = text.split("\n").find((value) => value.trim().length > 0) ?? "";
	return sanitizeLine(line);
}

function replaceTabs(text: string): string {
	return text.replace(/\t/g, "    ");
}

function countDiff(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed };
}

/** Read the unified diff a tool attached to its result details, if any. */
function diffFromDetails(details: unknown): string {
	if (!details || typeof details !== "object") return "";
	const diff = (details as { diff?: unknown }).diff;
	return typeof diff === "string" ? diff : "";
}

function bashExitCode(text: string): number | null {
	const match = text.match(/Command exited with code (\d+)/);
	return match ? Number(match[1]) : null;
}

function stripBashStatus(text: string): string {
	return text.replace(/\n?Command exited with code \d+\s*$/, "").trimEnd();
}

function summarizeArgs(args: ToolArgs | undefined): string {
	if (!args || typeof args !== "object") return "";
	const path = argString(args, "path", "file_path");
	if (path) return shortPath(path);
	const command = argString(args, "command");
	if (command) return truncatePlain(command, 80);
	const pattern = argString(args, "pattern");
	if (pattern) return truncatePlain(pattern, 80);
	const keys = Object.keys(args).filter((key) => args[key] != null);
	return keys.length > 0 ? truncatePlain(keys.slice(0, 3).join(", "), 80) : "";
}

interface PreviewSelection {
	shown: string[];
	hidden: number;
}

/** Select the lines to show before styling, so large outputs are not styled in full. */
function selectPreviewLines(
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
			if (line.trim().length === 0) continue;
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

function previewLines(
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

function buildToolHeader(toolName: string, args: ToolArgs | undefined, theme: Theme, indent: string): string {
	switch (toolName) {
		case "bash":
		case "powershell": {
			const prompt = toolName === "powershell" ? "PS>" : "$";
			const command = argString(args, "command");
			// CompactRow truncates to the width it is given, so a fixed cap here would only
			// leave a gap between the command and the right-aligned status on wide terminals.
			return (
				indent +
				theme.fg("mdCode", `${prompt} `) +
				theme.fg("mdCode", command ? sanitizeLine(command) : "…")
			);
		}
		case "read": {
			const path = shortPath(argString(args, "file_path", "path"));
			const range = formatReadRange(args?.offset, args?.limit);
			return (
				indent +
				theme.fg("mdCode", "read ") +
				theme.fg("dim", path || "…") +
				(range ? theme.fg("dim", range) : "")
			);
		}
		case "edit": {
			const path = shortPath(argString(args, "file_path", "path"));
			return indent + theme.fg("mdCode", "edit ") + theme.fg("dim", path || "…");
		}
		case "write": {
			const path = shortPath(argString(args, "file_path", "path"));
			return indent + theme.fg("mdCode", "write ") + theme.fg("dim", path || "…");
		}
		case "grep": {
			const pattern = argString(args, "pattern");
			const path = shortPath(argString(args, "path"));
			return (
				indent +
				theme.fg("mdCode", "grep ") +
				theme.fg("dim", pattern ? `"${truncatePlain(pattern, 80)}"` : "…") +
				(path ? theme.fg("dim", ` ${path}`) : "")
			);
		}
		case "find": {
			const pattern = argString(args, "pattern");
			const path = shortPath(argString(args, "path"));
			return (
				indent +
				theme.fg("mdCode", "find ") +
				theme.fg("dim", pattern ? `"${truncatePlain(pattern, 80)}"` : "…") +
				(path ? theme.fg("dim", ` ${path}`) : "")
			);
		}
		case "ls": {
			const path = shortPath(argString(args, "path"));
			return indent + theme.fg("mdCode", "ls ") + theme.fg("dim", path || ".");
		}
		default: {
			const summary = summarizeArgs(args);
			return indent + theme.fg("mdCode", toolName) + (summary ? theme.fg("dim", ` ${summary}`) : "");
		}
	}
}

function buildToolStatus(
	toolName: string,
	result: ToolResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: CompactToolContext,
	text = getText(result),
): string {
	if (options.isPartial) return theme.fg("dim", "…");
	const duration = formatToolTime(context.durationMs);
	const durationText = duration ? theme.fg("dim", duration) : "";

	if (context.isError) {
		const exit = toolName === "bash" || toolName === "powershell" ? bashExitCode(text) : null;
		const label = exit != null ? `exit ${exit}` : "error";
		return theme.fg("error", label) + (durationText ? theme.fg("dim", " · ") + durationText : "");
	}

	switch (toolName) {
		case "bash":
		case "powershell":
			return theme.fg("success", "✓") + (durationText ? " " + durationText : "");
		case "read": {
			if (Array.isArray(result.content) && result.content.some((item) => item.type === "image")) {
				return theme.fg("dim", "image");
			}
			const lines = totalLines(text);
			return theme.fg("dim", lines > 0 ? `${lines} lines` : "read");
		}
		case "edit": {
			const { added, removed } = countDiff(diffFromDetails(result.details));
			if (added === 0 && removed === 0) return theme.fg("dim", "applied");
			const parts: string[] = [];
			if (added > 0) parts.push(theme.fg("toolDiffAdded", `+${added}`));
			if (removed > 0) parts.push(theme.fg("toolDiffRemoved", `−${removed}`));
			return parts.join(" ");
		}
		case "write": {
			const lines = totalLines(argString(context.args, "content"));
			return theme.fg("dim", lines > 0 ? `${lines} lines` : "written");
		}
		case "grep": {
			if (/^No matches found/i.test(text.trim())) return theme.fg("dim", "no matches");
			const matches = countLines(text);
			return theme.fg("dim", matches > 0 ? `${matches} matches` : "no matches");
		}
		case "find": {
			if (/^No files found/i.test(text.trim())) return theme.fg("dim", "no files");
			const files = countLines(text);
			return theme.fg("dim", files > 0 ? `${files} files` : "no files");
		}
		case "ls": {
			if (/^\(empty directory\)/i.test(text.trim())) return theme.fg("dim", "empty");
			const entries = countLines(text);
			return theme.fg("dim", entries > 0 ? `${entries} entries` : "empty");
		}
		default:
			return theme.fg("success", "✓") + (durationText ? " " + durationText : "");
	}
}

function buildToolOutput(
	toolName: string,
	result: ToolResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: CompactToolContext,
	indent: number,
	text: string,
	reserve: number,
): Component {
	const expandHint = context.keyHint("app.tools.expand", "to expand");
	const rawLines = text.split("\n");
	const styleOutput = (line: string) =>
		theme.fg("toolOutput", replaceTabs(line).replace(/\s+$/, ""));
	// Output and expanded commands stop where the header's label stops, so the block reads as one column.
	const output = (lines: string[]) =>
		new CompactOutput(theme, lines, indent, reserve, options.expanded);
	const commandLine = (prompt: string, cmd: string) =>
		new CompactCommand(theme, prompt, cmd, indent, reserve);

	if (context.isError) {
		const isShell = toolName === "bash" || toolName === "powershell";
		const errorText = isShell ? stripBashStatus(text) : text;
		const errorLines = errorText.split("\n");
		if (options.expanded) {
			const preview = previewLines(
				theme,
				errorLines,
				true,
				expandHint,
				"start",
				(line, index) => {
					const clean = replaceTabs(line).replace(/\s+$/, "");
					return index === 0 ? theme.fg("error", clean) : theme.fg("toolOutput", clean);
				},
			);
			if (isShell) {
				const command = stripAnsi(argString(context.args, "command"));
				if (command) {
					const prompt = toolName === "powershell" ? "PS>" : "$";
					const container = new Container();
					container.addChild(commandLine(prompt, command));
					container.addChild(output(preview));
					return container;
				}
			}
			return output(preview);
		}
		const first = firstLine(errorText) || firstLine(text);
		return output(first ? [theme.fg("error", first)] : []);
	}

	switch (toolName) {
		case "bash":
		case "powershell": {
			const outputLines = stripBashStatus(text).split("\n");
			const preview = previewLines(
				theme,
				outputLines,
				options.expanded,
				expandHint,
				"end",
				(line) => styleOutput(line),
			);
			if (options.expanded) {
				const command = stripAnsi(argString(context.args, "command"));
				if (command) {
					const prompt = toolName === "powershell" ? "PS>" : "$";
					const container = new Container();
					container.addChild(commandLine(prompt, command));
					container.addChild(output(preview));
					return container;
				}
			}
			return output(preview);
		}
		case "read": {
			if (!options.expanded) return output([]);
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "edit": {
			const diff = stripAnsi(diffFromDetails(result.details));
			const diffLines = diff.split("\n");
			const visible = options.expanded
				? diffLines
				: diffLines.filter(
						(line) =>
							(line.startsWith("+") && !line.startsWith("+++")) ||
							(line.startsWith("-") && !line.startsWith("---")),
					);
			return output(
				previewLines(theme, visible, options.expanded, expandHint, "start", (line) => {
					const clean = replaceTabs(line).replace(/\s+$/, "");
					if (clean.startsWith("+") && !clean.startsWith("+++")) {
						return theme.fg("toolDiffAdded", clean);
					}
					if (clean.startsWith("-") && !clean.startsWith("---")) {
						return theme.fg("toolDiffRemoved", clean);
					}
					return theme.fg("toolDiffContext", clean);
				}),
			);
		}
		case "write": {
			const content = stripAnsi(argString(context.args, "content"));
			const contentLines = content.split("\n");
			return output(
				previewLines(theme, contentLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "grep": {
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "find":
		case "ls": {
			if (!options.expanded) return output([]);
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		default: {
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
	}
}

function createCompactRenderers(toolName: string): ToolRenderers {
	return {
		renderShell: "self",
		renderCall(args, theme, context) {
			const indent = " ".repeat(Math.max(0, context.outputPad));
			const state = context.state as CompactToolState;
			const previous = context.lastComponent;
			const header = previous instanceof CompactRow ? previous : new CompactRow();
			header.setLeft(buildToolHeader(toolName, args as ToolArgs, theme, indent));
			state.header = header;
			return header;
		},
		renderResult(result, options, theme, context) {
			const indent = Math.max(0, context.outputPad);
			const state = context.state as CompactToolState;
			const setBashHeader = () => {
				// While expanded, the full command is rendered in the output body, so the header
				// falls back to the tool name to avoid showing the command twice.
				if (toolName !== "bash" && toolName !== "powershell") return;
				const command = argString(context.args, "command");
				const prompt = toolName === "powershell" ? "PS>" : "$";
				state.header?.setLeft(
					options.expanded
						? " ".repeat(indent) + theme.fg("mdCode", toolName)
						: " ".repeat(indent) +
							theme.fg("mdCode", `${prompt} `) +
							theme.fg("mdCode", command ? sanitizeLine(command) : "…"),
				);
			};

			// pi passes a fresh `{ content, details }` wrapper each call, so compare the
			// underlying references. They are stable across expand, resize, and theme changes.
			const cached = state.cache;
			if (
				cached &&
				cached.content === result.content &&
				cached.details === result.details &&
				cached.args === context.args &&
				cached.expanded === options.expanded &&
				cached.isPartial === options.isPartial &&
				cached.isError === context.isError &&
				cached.theme === theme &&
				cached.durationMs === context.durationMs &&
				cached.outputPad === context.outputPad
			) {
				state.header?.setRight(cached.status);
				setBashHeader();
				return cached.component;
			}

			const text = getText(result);
			const status = buildToolStatus(toolName, result, options, theme, context, text);
			state.header?.setRight(status);
			setBashHeader();
			// Align the output under the header's label rather than under its status.
			const reserve = state.header?.rightWidth() ?? 0;
			const component = buildToolOutput(toolName, result, options, theme, context, indent, text, reserve);
			state.cache = {
				content: result.content,
				details: result.details,
				args: context.args,
				expanded: options.expanded,
				isPartial: options.isPartial,
				isError: context.isError,
				theme,
				durationMs: context.durationMs,
				outputPad: context.outputPad,
				status,
				component,
			};
			return component;
		},
	};
}

/** Pick the first non-empty chip background token. */
function pickChipBg(theme: Theme): ThemeBg | undefined {
	for (const token of CHIP_BG_CANDIDATES) {
		if (theme.getBgAnsi(token) !== "\x1b[49m") return token;
	}
	return undefined;
}

/** Render the project chip: dirname and branch, with a background when the theme has one. */
function formatChip(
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

function parseHidden(line: string | undefined): number {
	if (!line) return 0;
	const match = line.match(/:(\d+)$/);
	return match ? Number(match[1]) : 0;
}

/** Set once the first time the editor's border layout stops matching the sentinels. */
let sentinelMismatchLogged = false;

class UiEditor extends CustomEditor {
	private uiState: UiState;
	private ctx: ExtensionContext;
	private getTheme: () => Theme;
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
		if (model.reasoning) {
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

export default function (pi: ExtensionAPI) {
	const state: UiState = {
		busyMs: 0,
		busyStart: null,
		activeTools: new Map(),
		promptTitle: null,
		lastError: null,
		compactionCount: 0,
		gitDirty: false,
		footerData: undefined,
		requestRender: () => {},
	};

	// Compact, muted tool rows for the built-in tools. Tools that declare their own
	// renderers keep them; tools without one get the same compact fallback.
	pi.registerToolRenderer((toolName, next) => {
		if (COMPACT_TOOL_NAMES.has(toolName)) return createCompactRenderers(toolName);
		// `next()` hands back the tool definition even when it declares no renderers,
		// so test for the renderers themselves rather than for a truthy object.
		const inherited = next();
		if (inherited && (inherited.renderCall || inherited.renderResult || inherited.renderShell)) {
			return inherited;
		}
		return createCompactRenderers(toolName);
	});

	let timer: ReturnType<typeof setInterval> | undefined;
	let tuiActive = false;

	const GIT_MUTATING_TOOLS = new Set(["write", "edit", "bash", "powershell"]);
	let gitCheckInFlight = false;
	let gitCheckPending = false;
	let gitCheckCwd: string | undefined;
	let gitGeneration = 0;

	const safeRender = () => {
		try {
			state.requestRender();
		} catch (error) {
			// TUI may already be torn down.
			debugLog("safeRender", error);
		}
	};

	const refreshGitDirty = (cwd: string | undefined) => {
		if (!tuiActive || !cwd) return;
		if (state.footerData && !state.footerData.getGitBranch()) {
			if (state.gitDirty) {
				state.gitDirty = false;
				safeRender();
			}
			return;
		}
		gitCheckCwd = cwd;
		if (gitCheckInFlight) {
			gitCheckPending = true;
			return;
		}
		gitCheckInFlight = true;
		const gen = gitGeneration;
		execFile(
			"git",
			["status", "--porcelain", "--untracked-files=normal"],
			{ cwd, encoding: "utf8", timeout: 2000, windowsHide: true },
			(err, stdout) => {
				gitCheckInFlight = false;
				if (gen === gitGeneration && tuiActive) {
					const nextDirty = !err && stdout.trim().length > 0;
					if (nextDirty !== state.gitDirty) {
						state.gitDirty = nextDirty;
						safeRender();
					}
				}
				if (gitCheckPending) {
					gitCheckPending = false;
					if (gen === gitGeneration && tuiActive) refreshGitDirty(gitCheckCwd);
				}
			},
		);
	};

	const startTimer = () => {
		if (!tuiActive || timer) return;
		timer = setInterval(() => {
			if (state.busyStart !== null) safeRender();
		}, 100);
	};

	const stopTimer = () => {
		if (timer) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	const stopTimerIfIdle = () => {
		if (state.busyStart === null) stopTimer();
	};

	pi.on("session_start", async (_event, ctx) => {
		tuiActive = false;
		gitGeneration++;
		gitCheckPending = false;
		stopTimer();
		// Reset before the mode check so a non-TUI session cannot leak state into a later one.
		state.busyMs = 0;
		state.busyStart = null;
		state.activeTools.clear();
		state.promptTitle = null;
		state.lastError = null;
		state.gitDirty = false;
		state.footerData = undefined;
		state.requestRender = () => {};
		state.compactionCount = countCompactions(ctx);
		thinkingDurations.clear();
		liveThinkingStart = null;
		if (ctx.mode !== "tui") return;
		tuiActive = true;
		patchLiveThemeClass(ctx);

		try {
			ctx.ui.setFooter((tui, _theme, footerData) => {
				state.footerData = footerData;
				state.requestRender = () => tui.requestRender();
				const unsub = footerData.onBranchChange(() => {
					safeRender();
					refreshGitDirty(ctx.sessionManager.getCwd());
				});
				return {
					render: () => [],
					invalidate() {},
					dispose: unsub,
				};
			});
		} catch (error) {
			// Footer is optional; keep the editor working.
			debugLog("ui.setFooter", error);
		}

		try {
			ctx.ui.setEditorComponent((tui, theme, keybindings) => {
				state.requestRender = () => tui.requestRender();
				return new UiEditor(tui, theme, keybindings, state, ctx, () => ctx.ui.theme);
			});
		} catch (error) {
			// If the editor cannot be installed, restore the built-in footer.
			debugLog("ui.setEditorComponent", error);
			try {
				ctx.ui.setFooter(undefined);
			} catch (inner) {
				// UI may already be disposed.
				debugLog("ui.setFooter(restore)", inner);
			}
		}

		try {
			ctx.ui.setWorkingVisible(false);
		} catch (error) {
			// Older pi versions may not support this.
			debugLog("ui.setWorkingVisible", error);
		}

		refreshGitDirty(ctx.sessionManager.getCwd());
		safeRender();
	});

	pi.on("message_start", async (event) => {
		if ((event.message as { role?: string }).role === "assistant") liveThinkingStart = null;
	});

	pi.on("message_update", async (event) => {
		const inner = event.assistantMessageEvent;
		if (inner.type === "thinking_start") {
			liveThinkingStart = performance.now();
			return;
		}
		if (inner.type !== "thinking_end" || liveThinkingStart === null) return;
		const elapsed = performance.now() - liveThinkingStart;
		liveThinkingStart = null;
		const timestamp = (event.message as { timestamp?: number }).timestamp;
		if (typeof timestamp !== "number") return;
		thinkingDurations.set(timestamp, (thinkingDurations.get(timestamp) ?? 0) + elapsed);
	});

	pi.on("message_end", async (event) => {
		const message = event.message as { role?: string; stopReason?: string; errorMessage?: string };
		// Model-level failures, the one error source tool events cannot cover.
		// Aborts are user decisions, not failures worth surfacing.
		if (message?.role !== "assistant" || message.stopReason !== "error") return;
		const detail = message.errorMessage ? sanitizeLine(message.errorMessage) : "";
		state.lastError = detail ? `error: ${detail}` : "error";
		safeRender();
	});

	pi.on("turn_start", async (_event, ctx) => {
		if (state.busyStart === null) state.busyStart = performance.now();
		state.lastError = null;
		refreshGitDirty(ctx.sessionManager.getCwd());
		startTimer();
	});

	pi.on("turn_end", async () => {
		if (state.busyStart !== null) {
			state.busyMs += performance.now() - state.busyStart;
			state.busyStart = null;
		}
		state.activeTools.clear();
		stopTimerIfIdle();
		safeRender();
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (state.busyStart !== null) {
			state.busyMs += performance.now() - state.busyStart;
			state.busyStart = null;
		}
		state.activeTools.clear();
		stopTimerIfIdle();
		refreshGitDirty(ctx.sessionManager.getCwd());
		safeRender();
	});

	pi.on("tool_execution_start", async (event) => {
		let label: string;
		try {
			label = formatTool(event);
		} catch (error) {
			debugLog("tool_execution_start", error);
			label = typeof event.toolName === "string" ? event.toolName : "tool";
		}
		state.activeTools.set(event.toolCallId, label);
		safeRender();
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		// Look the label up by call id: parallel calls finish out of order.
		const label = state.activeTools.get(event.toolCallId);
		state.activeTools.delete(event.toolCallId);
		state.lastError = event.isError ? (label ?? event.toolName) : null;
		if (GIT_MUTATING_TOOLS.has(event.toolName)) refreshGitDirty(ctx.sessionManager.getCwd());
		safeRender();
	});

	pi.on("session_compact", async (_event, ctx) => {
		state.compactionCount = countCompactions(ctx);
		state.lastError = null;
		stopTimerIfIdle();
		safeRender();
	});

	pi.on("session_compact_failed", async (event) => {
		// An aborted compaction is a user decision, not a failure worth surfacing.
		if (!event.aborted) {
			const detail = event.errorMessage ? sanitizeLine(event.errorMessage) : "";
			state.lastError = detail ? `compaction failed: ${detail}` : "compaction failed";
		}
		stopTimerIfIdle();
		safeRender();
	});

	pi.on("session_tree", async (_event, ctx) => {
		state.compactionCount = countCompactions(ctx);
		// Navigating away from a failed turn should not leave its error line hanging.
		state.lastError = null;
		safeRender();
	});

	pi.on("model_select", async () => {
		safeRender();
	});

	pi.on("thinking_level_select", async () => {
		safeRender();
	});

	pi.on("ui_prompt_start", async (event) => {
		state.promptTitle = event.title ?? event.kind;
		safeRender();
	});

	pi.on("ui_prompt_end", async () => {
		state.promptTitle = null;
		safeRender();
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		tuiActive = false;
		gitGeneration++;
		gitCheckPending = false;
		stopTimer();
		if (state.busyStart !== null) {
			state.busyMs += performance.now() - state.busyStart;
			state.busyStart = null;
		}
		state.activeTools.clear();
		state.promptTitle = null;
		state.lastError = null;
		state.gitDirty = false;
		state.footerData = undefined;
		state.requestRender = () => {};
		try {
			ctx.ui.setEditorComponent(undefined);
		} catch (error) {
			// UI may already be disposed during teardown.
			debugLog("shutdown.setEditorComponent", error);
		}
		try {
			ctx.ui.setFooter(undefined);
		} catch (error) {
			// UI may already be disposed during teardown.
			debugLog("shutdown.setFooter", error);
		}
		try {
			ctx.ui.setWorkingVisible(true);
		} catch (error) {
			// UI may already be disposed during teardown.
			debugLog("shutdown.setWorkingVisible", error);
		}
	});
}
