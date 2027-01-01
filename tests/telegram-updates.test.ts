import { describe, expect, it } from "vitest";
import {
  isFromOwner,
  parseTelegramCommand,
  parseTelegramUpdate,
  parseTelegramUpdates,
} from "../extensions/telegram/src/lib/updates.ts";

describe("telegram update parsing", () => {
  it("parses a plain text message", () => {
    expect(
      parseTelegramUpdate({
        update_id: 42,
        message: { chat: { type: "private", id: 7 }, from: { id: 99 }, text: "hello" },
      }),
    ).toEqual({
      updateId: 42,
      chatType: "private",
      chatId: 7,
      fromId: 99,
      kind: "text",
      text: "hello",
      command: null,
    });
  });

  it("parses a command message", () => {
    expect(
      parseTelegramUpdate({
        update_id: 1,
        message: { chat: { type: "private", id: 7 }, from: { id: 99 }, text: "/status extra" },
      })?.command,
    ).toEqual({ name: "status", args: "extra" });
  });

  it("marks photo updates", () => {
    expect(
      parseTelegramUpdate({
        update_id: 2,
        message: { chat: { type: "private", id: 7 }, from: { id: 99 }, photo: [{ file_id: "x" }] },
      })?.kind,
    ).toBe("photo");
  });

  it("marks textless messages as other", () => {
    expect(
      parseTelegramUpdate({
        update_id: 3,
        message: { chat: { type: "private", id: 7 }, from: { id: 99 } },
      })?.kind,
    ).toBe("other");
  });

  it("rejects malformed updates", () => {
    expect(parseTelegramUpdate(null)).toBeNull();
    expect(parseTelegramUpdate({ update_id: "x" })).toBeNull();
    expect(parseTelegramUpdate({ update_id: 1 })).toBeNull();
    expect(parseTelegramUpdate({ update_id: 1, message: { chat: { id: 1 } } })).toBeNull();
  });

  it("rejects non-private chats and non-positive ids", () => {
    for (const type of ["group", "supergroup", "channel"]) {
      expect(
        parseTelegramUpdate({
          update_id: 1,
          message: { chat: { type, id: 7 }, from: { id: 99 }, text: "hi" },
        }),
      ).toBeNull();
    }
    expect(
      parseTelegramUpdate({
        update_id: 1,
        message: { chat: { type: "private", id: 0 }, from: { id: 99 }, text: "hi" },
      }),
    ).toBeNull();
    expect(
      parseTelegramUpdate({
        update_id: 1,
        message: { chat: { type: "private", id: -7 }, from: { id: 99 }, text: "hi" },
      }),
    ).toBeNull();
    expect(
      parseTelegramUpdate({
        update_id: 1,
        message: { chat: { type: "private", id: 7 }, from: { id: 0 }, text: "hi" },
      }),
    ).toBeNull();
    expect(
      parseTelegramUpdate({
        update_id: 1,
        message: { chat: { type: "private", id: 7 }, from: { id: -99 }, text: "hi" },
      }),
    ).toBeNull();
  });

  it("rejects non-positive or fractional update_ids", () => {
    for (const update_id of [0, -1, 1.5]) {
      expect(
        parseTelegramUpdate({
          update_id,
          message: { chat: { type: "private", id: 7 }, from: { id: 99 }, text: "hi" },
        }),
      ).toBeNull();
    }
  });

  it("parses a batch, skipping bad entries", () => {
    expect(
      parseTelegramUpdates({
        ok: true,
        result: [
          { update_id: 1, message: { chat: { type: "private", id: 7 }, from: { id: 99 }, text: "hi" } },
          { bad: true },
        ],
      }).map((u) => u.updateId),
    ).toEqual([1]);
    expect(parseTelegramUpdates({ result: "nope" })).toEqual([]);
  });
});

describe("telegram commands", () => {
  it("parses commands, including @bot suffixes", () => {
    expect(parseTelegramCommand("/ping")).toEqual({ name: "ping", args: "" });
    expect(parseTelegramCommand("/Status@MyBot arg1 arg2")).toEqual({ name: "status", args: "arg1 arg2" });
    expect(parseTelegramCommand("hello")).toBeNull();
    expect(parseTelegramCommand("/")).toBeNull();
  });
});

describe("owner check", () => {
  it("only matches the configured owner", () => {
    expect(isFromOwner(99, 99)).toBe(true);
    expect(isFromOwner(99, 42)).toBe(false);
    expect(isFromOwner(99, null)).toBe(false);
  });
});
