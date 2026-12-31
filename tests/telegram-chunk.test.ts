import { describe, expect, it } from "vitest";
import { chunkText } from "../extensions/telegram/src/lib/chunk.ts";

describe("telegram chunking", () => {
  it("returns a single chunk below the limit", () => {
    expect(chunkText("hello")).toEqual(["hello"]);
  });

  it("returns no chunks for empty text", () => {
    expect(chunkText("")).toEqual([]);
  });

  it("splits at a newline within the window", () => {
    const text = "a".repeat(4090) + "\n" + "b".repeat(10);
    expect(chunkText(text)).toEqual(["a".repeat(4090) + "\n", "b".repeat(10)]);
  });

  it("splits at a space when no newline is available", () => {
    const text = "a".repeat(4090) + " " + "b".repeat(10);
    expect(chunkText(text)).toEqual(["a".repeat(4090) + " ", "b".repeat(10)]);
  });

  it("cuts hard at the limit when no separator exists", () => {
    const text = "x".repeat(5000);
    expect(chunkText(text)).toEqual(["x".repeat(4096), "x".repeat(904)]);
  });

  it("respects a custom limit", () => {
    expect(chunkText("abcdef", 3)).toEqual(["abc", "def"]);
  });

  it("makes progress when the separator is at offset 0 and keeps exact-limit text whole", () => {
    expect(chunkText("\nabc", 2)).toEqual(["\n", "ab", "c"]);
    expect(chunkText("abc", 3)).toEqual(["abc"]);
  });

  it("rejects a non-positive limit", () => {
    expect(() => chunkText("abc", 0)).toThrow(RangeError);
  });
});
