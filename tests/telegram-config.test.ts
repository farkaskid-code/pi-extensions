import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  isPollingConfigured,
  parseTelegramConfig,
} from "../extensions/telegram/src/lib/config.ts";

describe("telegram config parsing", () => {
  it("returns defaults for non-objects", () => {
    expect(parseTelegramConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(parseTelegramConfig("x")).toEqual(DEFAULT_CONFIG);
  });

  it("trims surrounding whitespace from the bot token", () => {
    expect(parseTelegramConfig({ botToken: "  tok  " }).botToken).toBe("tok");
    expect(parseTelegramConfig({ botToken: "   " }).botToken).toBe("");
  });

  it("keeps valid fields and falls back on invalid ones", () => {
    expect(
      parseTelegramConfig({ botToken: "tok", ownerId: 123, enabled: false, lastUpdateId: 5 }),
    ).toEqual({ botToken: "tok", ownerId: 123, enabled: false, lastUpdateId: 5 });
    // Non-boolean `enabled` present in the file fails closed (false), not the default.
    expect(parseTelegramConfig({ enabled: "yes" }).enabled).toBe(false);
    expect(parseTelegramConfig({ botToken: "", ownerId: -1, enabled: "yes", lastUpdateId: -1 })).toEqual({
      ...DEFAULT_CONFIG,
      enabled: false,
    });
    expect(parseTelegramConfig({ botToken: "tok" }).enabled).toBe(DEFAULT_CONFIG.enabled);
    expect(parseTelegramConfig({ ownerId: 1.5 }).ownerId).toBeNull();
  });


  it("polling needs enabled plus a token (owner may still be pairing)", () => {
    expect(isPollingConfigured({ ...DEFAULT_CONFIG, botToken: "tok" })).toBe(true);
    expect(isPollingConfigured({ ...DEFAULT_CONFIG, botToken: "tok", enabled: false })).toBe(false);
    expect(isPollingConfigured(DEFAULT_CONFIG)).toBe(false);
  });
});
