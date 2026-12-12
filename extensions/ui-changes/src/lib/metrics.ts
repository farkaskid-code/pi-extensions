/**
 * Session token metrics: totals, cache-hit window, generation-rate average, and
 * the context-usage bar. Pure computation plus session-log reads; no TUI state.
 */

import type { ExtensionContext, Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import { debugLog } from "./debug.ts";

export interface TokenTotals {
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

/** Format busy time compactly: "45s", "1m30s", "2h05m30s". */
export function formatDuration(ms: number): string {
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
export function formatTokens(count: number): string {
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
export function formatAvgRate(totals: TokenTotals): string {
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
export const CONTEXT_USAGE_MIN_MS = 250;

/**
 * Ten-cell bar with sub-cell precision; the fill carries the threshold color.
 * The track is a solid background rather than shade glyphs: a partial block only
 * paints a fraction of its cell, so without a background the remainder shows the
 * terminal background and punches a notch between the fill and the track.
 */
export function renderBar(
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

/** Count compaction markers in the session log. */
export function countCompactions(ctx: ExtensionContext): number {
	try {
		return ctx.sessionManager.getBranch().filter((entry) => entry.type === "compaction").length;
	} catch (error) {
		debugLog("countCompactions", error);
		return 0;
	}
}

type SessionEntries = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;

interface RecentPrompt {
	prompt: number;
	cacheRead: number;
}

/** Running totals plus the recent-prompt window, so new entries can be folded in. */
export interface TotalsAccumulator {
	totals: TokenTotals;
	recent: RecentPrompt[];
}

export function emptyAccumulator(): TotalsAccumulator {
	return { totals: { ...zeroTotals }, recent: [] };
}

/** Fold branch entries into fresh totals. O(entries). */
export function computeTotals(entries: SessionEntries): TotalsAccumulator {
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