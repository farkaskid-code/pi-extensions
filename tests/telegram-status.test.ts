import { describe, expect, it } from "vitest";
import {
  formatContextLine,
  formatCompactionLine,
  formatStatus,
} from "../extensions/telegram/src/lib/status.ts";

describe("telegram status formatting", () => {
  it("formats context with tokens, window and percent", () => {
    expect(formatContextLine({ tokens: 12400, contextWindow: 200000, percent: 6 })).toBe(
      "context: 12,400 / 200,000 (6%)",
    );
  });

  it("rounds the percentage to a whole number", () => {
    expect(formatContextLine({ tokens: 12400, contextWindow: 200000, percent: 6.234 })).toBe(
      "context: 12,400 / 200,000 (6%)",
    );
    expect(formatContextLine({ tokens: 12400, contextWindow: 200000, percent: 6.5 })).toBe(
      "context: 12,400 / 200,000 (7%)",
    );
  });

  it("handles unknown tokens and missing usage", () => {
    expect(formatContextLine({ tokens: null, contextWindow: 200000, percent: null })).toBe(
      "context: unknown / 200,000",
    );
    expect(formatContextLine(undefined)).toBe("context: unknown");
    expect(formatContextLine({ tokens: 500, contextWindow: 2000, percent: null })).toBe(
      "context: 500 / 2,000",
    );
  });

  it("formats compaction history", () => {
    expect(formatCompactionLine({ count: 0 }, 1000)).toBe("compactions: 0");
    expect(
      formatCompactionLine(
        { count: 2, last: { reason: "threshold", tokensBefore: 180000, at: 0, failed: false } },
        120_000,
      ),
    ).toBe("compactions: 2 · last: threshold · 180,000 tokens before · 2m ago");
    expect(
      formatCompactionLine(
        { count: 1, last: { reason: "overflow", at: 0, failed: true, errorMessage: "aborted" } },
        30_000,
      ),
    ).toBe("compactions: 1 · last failed: overflow · aborted · just now");
  });

  it("builds the full /status body", () => {
    expect(
      formatStatus({
        idle: true,
        queued: 1,
        model: "provider/model",
        enabled: true,
        usage: { tokens: 100, contextWindow: 1000, percent: 10 },
        compaction: { count: 0 },
        now: 0,
      }),
    ).toBe(
      "status: idle | queued 1 | model provider/model | enabled true\n" +
        "context: 100 / 1,000 (10%)\ncompactions: 0",
    );
  });
});
