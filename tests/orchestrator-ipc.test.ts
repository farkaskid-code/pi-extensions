import { describe, expect, it } from "vitest";
import {
  JsonLineDecoder,
  askParent,
  releaseBudget,
  releaseContextBudget,
  reserveBudget,
  reserveContextBudget,
  sendParentSummary,
  serializeJsonLine,
  startBudgetServer,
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

  it("delivers a child delegation summary to the parent", async () => {
    let resolveSummary: ((children: unknown) => void) | undefined;
    const summaryPromise = new Promise<unknown>((resolve) => {
      resolveSummary = resolve;
    });
    const server = await startQuestionServer({
      token: "secret",
      onQuestion: () => {},
      onSummary: (children) => resolveSummary?.(children),
    });
    try {
      await sendParentSummary({
        address: server.address,
        token: "secret",
        children: [
          {
            childId: "s1.1",
            depth: 2,
            status: "completed",
            elapsedMs: 100,
            turns: 1,
            toolCalls: 1,
          },
        ],
      });
      const children = await summaryPromise;
      expect(children).toEqual([
        {
          childId: "s1.1",
          depth: 2,
          status: "completed",
          elapsedMs: 100,
          turns: 1,
          toolCalls: 1,
        },
      ]);
    } finally {
      await server.close();
    }
  });
});

describe("agent budget IPC", () => {
  it("grants permits up to the configured total and denies the rest", async () => {
    const server = await startBudgetServer({ token: "secret", maxAgents: 2 });
    try {
      const localLease = server.reserve();
      expect(localLease).toBeTruthy();
      expect(server.remaining()).toBe(1);
      const netLease = await reserveBudget({ address: server.address, token: "secret" });
      expect(netLease).toBeTruthy();
      expect(server.remaining()).toBe(0);
      expect(
        await reserveBudget({ address: server.address, token: "secret" }),
      ).toBeUndefined();
      server.release(localLease!);
      expect(server.remaining()).toBe(1);
      await releaseBudget({
        address: server.address,
        token: "secret",
        leaseId: netLease!,
      });
      expect(server.remaining()).toBe(2);
      // Releasing the same lease again must not inflate the budget.
      await releaseBudget({
        address: server.address,
        token: "secret",
        leaseId: netLease!,
      });
      expect(server.remaining()).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("grants and releases context-token leases idempotently", async () => {
    const server = await startBudgetServer({
      token: "secret",
      maxAgents: 2,
      maxContextTokens: 100,
    });
    try {
      const local = server.reserveContext(60);
      expect(local).toBeTruthy();
      expect(server.remainingContext()).toBe(40);
      const net = await reserveContextBudget({
        address: server.address,
        token: "secret",
        tokens: 40,
      });
      expect(net).toBeTruthy();
      expect(server.remainingContext()).toBe(0);
      expect(
        await reserveContextBudget({
          address: server.address,
          token: "secret",
          tokens: 1,
        }),
      ).toBeUndefined();
      server.releaseContext(local!);
      expect(server.remainingContext()).toBe(60);
      await releaseContextBudget({
        address: server.address,
        token: "secret",
        leaseId: net!,
      });
      expect(server.remainingContext()).toBe(100);
      await releaseContextBudget({
        address: server.address,
        token: "secret",
        leaseId: net!,
      });
      expect(server.remainingContext()).toBe(100);
    } finally {
      await server.close();
    }
  });

  it("rejects a budget request with the wrong token", async () => {
    const server = await startBudgetServer({ token: "secret", maxAgents: 1 });
    try {
      await expect(
        reserveBudget({ address: server.address, token: "wrong" }),
      ).rejects.toThrow();
    } finally {
      await server.close();
    }
  });
});
