import { describe, expect, it } from "vitest";
import {
  JsonLineDecoder,
  askParent,
  serializeJsonLine,
  startQuestionServer,
  type QuestionPayload,
  type QuestionServer,
} from "../extensions/orchestrator/src/lib/ipc.ts";

describe("JsonLineDecoder", () => {
  it("decodes chunked JSONL and skips malformed lines", () => {
    const decoder = new JsonLineDecoder();
    expect(decoder.push("not json\n")).toEqual([]);
    expect(decoder.push('{"a":1}\n{"b":')).toEqual([{ a: 1 }]);
    expect(decoder.push('2}\n')).toEqual([{ b: 2 }]);
    expect(decoder.flush()).toEqual([]);
  });

  it("drops oversized partial and complete lines", () => {
    const decoder = new JsonLineDecoder(10);
    expect(decoder.push("x".repeat(20))).toEqual([]);
    expect(decoder.push('{"a":1}\n')).toEqual([{ a: 1 }]);
    expect(decoder.push('{"long":"' + "x".repeat(20) + '"}\n')).toEqual([]);
  });

  it("flushes a trailing line without newline", () => {
    const decoder = new JsonLineDecoder();
    expect(decoder.push('{"a":1}')).toEqual([]);
    expect(decoder.flush()).toEqual([{ a: 1 }]);
  });
});

describe("question IPC", () => {
  async function withServer(
    token: string,
    onQuestion: (question: QuestionPayload, server: QuestionServer) => void,
    fn: (server: QuestionServer) => Promise<void>,
  ): Promise<void> {
    let server: QuestionServer | undefined;
    server = await startQuestionServer({
      token,
      onQuestion: (question) => onQuestion(question, server!),
    });
    try {
      await fn(server);
    } finally {
      await server.close();
    }
  }

  it("delivers a question and returns the parent's answer", async () => {
    let received: QuestionPayload | undefined;
    await withServer(
      "secret",
      (question, server) => {
        received = question;
        server.sendAnswer(question.id, "use postgres");
      },
      async (server) => {
        const answer = await askParent({
          address: server.address,
          token: "secret",
          question: "Which database?",
          context: "Need a decision",
          options: ["postgres", "sqlite"],
        });
        expect(answer).toBe("use postgres");
      },
    );
    expect(received?.question).toBe("Which database?");
    expect(received?.context).toBe("Need a decision");
    expect(received?.options).toEqual(["postgres", "sqlite"]);
  });

  it("rejects a connection with the wrong token", async () => {
    await withServer(
      "secret",
      () => {
        throw new Error("should not receive a question");
      },
      async (server) => {
        await expect(
          askParent({
            address: server.address,
            token: "wrong",
            question: "Hello?",
          }),
        ).rejects.toThrow();
      },
    );
  });

  it("surfaces cancellation from the parent", async () => {
    await withServer(
      "secret",
      (question, server) => {
        server.sendCancel("parent cancelled");
      },
      async (server) => {
        await expect(
          askParent({
            address: server.address,
            token: "secret",
            question: "Hello?",
          }),
        ).rejects.toThrow(/parent cancelled/);
      },
    );
  });

  it("serializes JSONL records", () => {
    expect(serializeJsonLine({ a: 1 })).toBe('{"a":1}\n');
  });
});
