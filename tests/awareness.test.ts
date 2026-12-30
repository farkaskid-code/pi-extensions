import { describe, expect, it } from "vitest";
import {
  addLineNumbers,
  formatElapsed,
  formatStatusLine,
  formatTokens,
  isReadNotice,
  type TurnMetrics,
} from "../extensions/awareness/src/lib/format.ts";

describe("awareness formatting", () => {
  it("formats token counts compactly", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1000)).toBe("1.0k");
    expect(formatTokens(12345)).toBe("12.3k");
    expect(formatTokens(1_500_000)).toBe("1.5M");
    expect(formatTokens(-5)).toBe("0");
    expect(formatTokens(999_999)).toBe("999.9k");
    expect(formatTokens(999_500)).toBe("999.5k");
    expect(formatTokens(999_949)).toBe("999.9k");
    expect(formatTokens(999_950)).toBe("999.9k");
    expect(formatTokens(999_999_999)).toBe("999.9M");
  });

  it("formats elapsed time", () => {
    expect(formatElapsed(0)).toBe("0s");
    expect(formatElapsed(45_000)).toBe("45s");
    expect(formatElapsed(90_000)).toBe("1m30s");
    expect(formatElapsed(3_600_000)).toBe("1h00m");
  });

  it("formats a status line with context, tokens, cost, and elapsed", () => {
    const metrics: TurnMetrics = {
      turn: 3,
      contextTokens: 12_400,
      contextWindow: 131_072,
      contextPercent: 9.46,
      inputTokens: 34_200,
      cacheReadTokens: 28_100,
      outputTokens: 1_800,
      costUsd: 0.12,
      elapsedMs: 24_000,
    };
    expect(formatStatusLine(metrics)).toBe(
      "[status] turn 3 | ctx 12.4k/131.1k (9%) | in 34.2k (cached 28.1k) | out 1.8k | $0.12 | 24s",
    );
  });

  it("omits cost when zero and cached when absent", () => {
    const metrics: TurnMetrics = {
      turn: 1,
      contextTokens: null,
      contextWindow: 0,
      contextPercent: null,
      inputTokens: 500,
      cacheReadTokens: 0,
      outputTokens: 20,
      costUsd: 0,
      elapsedMs: 1_000,
    };
    expect(formatStatusLine(metrics)).toBe("[status] turn 1 | in 500 | out 20 | 1s");
  });

  it("prefixes read lines with absolute line numbers", () => {
    expect(addLineNumbers("alpha\nbeta\ngamma", 1)).toBe("1│ alpha\n2│ beta\n3│ gamma");
    expect(addLineNumbers("beta\ngamma", 10)).toBe("10│ beta\n11│ gamma");
  });

  it("leaves continuation notices and their blank separator unprefixed", () => {
    const text = "alpha\nbeta\n\n[Showing lines 1-2 of 10. Use offset=3 to continue.]";
    expect(addLineNumbers(text, 1)).toBe(
      "1│ alpha\n2│ beta\n\n[Showing lines 1-2 of 10. Use offset=3 to continue.]",
    );
  });

  it("keeps blank file lines numbered", () => {
    expect(addLineNumbers("a\n\nb", 1)).toBe("1│ a\n2│ \n3│ b");
  });

  it("does not number the empty element after a trailing newline", () => {
    expect(addLineNumbers("alpha\nbeta\n", 1)).toBe("1│ alpha\n2│ beta\n");
  });

  it("numbers bracketed file lines like TOML sections and arrays", () => {
    expect(addLineNumbers("[dependencies]\nserde = \"1\"\n[dev-dependencies]", 1)).toBe(
      "1│ [dependencies]\n2│ serde = \"1\"\n3│ [dev-dependencies]",
    );
    expect(addLineNumbers("[1, 2, 3]\n[4, 5, 6]", 1)).toBe("1│ [1, 2, 3]\n2│ [4, 5, 6]");
  });

  it("recognizes only read-tool continuation notices", () => {
    expect(isReadNotice("[Showing lines 1-100 of 200. Use offset=101 to continue.]")).toBe(true);
    expect(isReadNotice("[12 more lines in file. Use offset=13 to continue.]")).toBe(true);
    expect(isReadNotice("[Line 1 is 2.0KB, exceeds 50KB limit. Use bash: sed -n '1p' a]")).toBe(true);
    expect(isReadNotice("[dependencies]")).toBe(false);
    expect(isReadNotice("[1, 2, 3]")).toBe(false);
  });
});
