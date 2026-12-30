import { describe, expect, it } from "vitest";
import {
	type TokenTotals,
	computeTotals,
	emptyAccumulator,
	formatAvgRate,
	formatDuration,
	formatTokens,
	renderBar,
} from "../extensions/ui-changes/src/lib/metrics.ts";

type Entries = Parameters<typeof computeTotals>[0];

function totals(overrides: Partial<TokenTotals> = {}): TokenTotals {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		recentPromptTokens: 0,
		recentCacheRead: 0,
		generationOutput: 0,
		generationMs: 0,
		...overrides,
	};
}

describe("formatDuration", () => {
	it("handles non-finite and sub-second values", () => {
		expect(formatDuration(NaN)).toBe("—");
		expect(formatDuration(500)).toBe("<1s");
		expect(formatDuration(0)).toBe("0s");
	});

	it("formats seconds, minutes, and hours", () => {
		expect(formatDuration(45_000)).toBe("45s");
		expect(formatDuration(90_000)).toBe("1m30s");
		expect(formatDuration(3_600_000 + 5 * 60_000 + 30_000)).toBe("1h05m30s");
	});
});

describe("formatTokens", () => {
	it("passes through small counts and abbreviates larger ones", () => {
		expect(formatTokens(999)).toBe("999");
		expect(formatTokens(1_500)).toBe("1.5k");
		expect(formatTokens(2_000)).toBe("2k");
		expect(formatTokens(999_499)).toBe("999k");
		expect(formatTokens(1_000_000)).toBe("1M");
		expect(formatTokens(1_500_000)).toBe("1.5M");
		expect(formatTokens(NaN)).toBe("—");
	});
});

describe("formatAvgRate", () => {
	it("is empty until something has been timed", () => {
		expect(formatAvgRate(totals())).toBe("");
		expect(formatAvgRate(totals({ generationOutput: 100 }))).toBe("");
	});

	it("computes rounded tokens per second", () => {
		expect(formatAvgRate(totals({ generationOutput: 550, generationMs: 10_000 }))).toBe("avg 55 tok/s");
	});
});

describe("computeTotals", () => {
	it("folds usage entries", () => {
		const acc = computeTotals([
			{ type: "usage", usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, cost: { total: 0.5 } } },
		] as unknown as Entries);
		expect(acc.totals).toMatchObject({ input: 10, output: 5, cacheRead: 2, cacheWrite: 1, cost: 0.5 });
	});

	it("sums a usage entry and an assistant message distinctly", () => {
		// Distinct entry kinds must both count: a `usage` entry and an
		// assistant message with usage are separate calls, not duplicates.
		const acc = computeTotals([
			{ type: "usage", usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, cost: { total: 0.5 } } },
			{ type: "message", message: { role: "assistant", usage: { input: 20, output: 7, cacheRead: 3, cacheWrite: 0, cost: { total: 0.25 } } } },
		] as unknown as Entries);
		expect(acc.totals).toMatchObject({ input: 30, output: 12, cacheRead: 5, cacheWrite: 1, cost: 0.75 });
		// Only the assistant message feeds the recent-prompt window.
		expect(acc.totals.recentPromptTokens).toBe(23);
		expect(acc.totals.recentCacheRead).toBe(3);
	});

	it("folds assistant messages and tracks the cache-hit window", () => {
		const msg = (usage: Record<string, unknown>) => ({ type: "message", message: { role: "assistant", usage } });
		const entries = Array.from({ length: 7 }, () =>
			msg({ input: 10, cacheRead: 4, cacheWrite: 1, output: 0 }),
		) as unknown as Entries;
		const acc = computeTotals(entries);
		// 7 messages, window capped at 5: prompt = 10 + 4 + 1 = 15 each, cacheRead 4 each.
		expect(acc.totals.recentPromptTokens).toBe(5 * 15);
		expect(acc.totals.recentCacheRead).toBe(5 * 4);
		expect(acc.totals.input).toBe(7 * 10);
	});

	it("skips assistant messages without usage", () => {
		const acc = computeTotals([{ type: "message", message: { role: "assistant" } }] as unknown as Entries);
		expect(acc.totals.input).toBe(0);
		expect(acc.totals.recentPromptTokens).toBe(0);
	});

	it("only times generation when duration and output are positive", () => {
		const acc = computeTotals([
			{ type: "message", message: { role: "assistant", usage: { input: 1, output: 100 }, durationMs: 1000 } },
			{ type: "message", message: { role: "assistant", usage: { input: 1, output: 50 }, durationMs: 0 } },
			{ type: "message", message: { role: "assistant", usage: { input: 1, output: 0 }, durationMs: 2000 } },
		] as unknown as Entries);
		expect(acc.totals.generationOutput).toBe(100);
		expect(acc.totals.generationMs).toBe(1000);
	});

	it("folds toolResult and compaction entries", () => {
		const acc = computeTotals([
			{ type: "message", message: { role: "toolResult", usage: { input: 3, output: 1 } } },
			{ type: "compaction", usage: { input: 2, output: 0, cost: { total: 0.1 } } },
		] as unknown as Entries);
		expect(acc.totals).toMatchObject({ input: 5, output: 1, cost: 0.1 });
	});
});

describe("emptyAccumulator", () => {
	it("starts at zero and is independent per call", () => {
		const a = emptyAccumulator();
		const b = emptyAccumulator();
		a.totals.input = 5;
		expect(b.totals.input).toBe(0);
	});
});

describe("renderBar", () => {
	const plainTheme = {
		fg: (_color: unknown, text: string) => text,
		style: (text: string) => text,
	} as never;

	it("renders exact halves and empties", () => {
		expect(renderBar(plainTheme, 0, "accent", undefined)).toBe(" ".repeat(10));
		expect(renderBar(plainTheme, 50, "accent", undefined)).toBe("█████     ");
		expect(renderBar(plainTheme, 100, "accent", undefined)).toBe("█".repeat(10));
	});

	it("uses sub-cell partials", () => {
		// 45% -> 4 full cells + 4/8 partial (▌), 5 empty.
		expect(renderBar(plainTheme, 45, "accent", undefined)).toBe("████▌     ");
	});

	it("clamps out-of-range percentages", () => {
		expect(renderBar(plainTheme, -20, "accent", undefined)).toBe(" ".repeat(10));
		expect(renderBar(plainTheme, 150, "accent", undefined)).toBe("█".repeat(10));
	});
});