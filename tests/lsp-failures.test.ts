import { describe, expect, it } from "vitest";
import { FailureTracker, retryDelayMs } from "../extensions/lsp-diag/src/lib/failures.ts";
import {
	PERMANENT_RETRY_MS,
	RETRY_BASE_MS,
	RETRY_MAX_MS,
} from "../extensions/lsp-diag/src/lib/limits.ts";

describe("retryDelayMs", () => {
	it("doubles with each attempt up to the cap", () => {
		expect(retryDelayMs(1)).toBe(RETRY_BASE_MS);
		expect(retryDelayMs(2)).toBe(2 * RETRY_BASE_MS);
		expect(retryDelayMs(3)).toBe(4 * RETRY_BASE_MS);
		expect(retryDelayMs(20)).toBe(RETRY_MAX_MS);
	});

	it("uses the permanent delay for misconfigured servers", () => {
		expect(retryDelayMs(1, true)).toBe(PERMANENT_RETRY_MS);
		expect(retryDelayMs(5, true)).toBe(PERMANENT_RETRY_MS);
	});
});

describe("FailureTracker", () => {
	it("blocks until the backoff window elapses", () => {
		const tracker = new FailureTracker();
		tracker.schedule("k", false, 0);
		expect(tracker.blocked("k", RETRY_BASE_MS - 1)).toBe(true);
		expect(tracker.blocked("k", RETRY_BASE_MS)).toBe(false);
	});

	it("escalates the delay across repeated failures", () => {
		const tracker = new FailureTracker();
		tracker.schedule("k", false, 0);
		tracker.schedule("k", false, 0);
		// Two attempts -> a 2s window.
		expect(tracker.blocked("k", 2 * RETRY_BASE_MS - 1)).toBe(true);
		expect(tracker.blocked("k", 2 * RETRY_BASE_MS)).toBe(false);
	});

	it("clear forgets one key and reset forgets all", () => {
		const tracker = new FailureTracker();
		tracker.schedule("a");
		tracker.schedule("b");
		tracker.clear("a");
		expect(tracker.blocked("a")).toBe(false);
		expect(tracker.blocked("b")).toBe(true);
		tracker.reset();
		expect(tracker.blocked("b")).toBe(false);
	});
});