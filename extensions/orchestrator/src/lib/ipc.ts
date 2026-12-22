/**
 * Authenticated localhost JSONL channel for parent/child question bubbling.
 *
 * Each parent-child pair gets its own server on 127.0.0.1:0 with a random
 * token. The child opens a connection per `ask_parent` call, sends a hello +
 * question, and waits for an answer or cancellation.
 */

import { timingSafeEqual } from "node:crypto";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import {
  IPC_AUTH_TIMEOUT_MS,
  MAX_IPC_CONNECTIONS,
  MAX_IPC_LINE_CHARS,
} from "./limits.ts";

export interface QuestionPayload {
  id: string;
  question: string;
  context?: string;
  options?: string[];
}

export interface QuestionServerOptions {
  token: string;
  onQuestion: (question: QuestionPayload) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
}

export interface QuestionServer {
  address: string;
  port: number;
  sendAnswer(id: string, answer: string): boolean;
  sendCancel(reason?: string): void;
  close(): Promise<void>;
}

export function serializeJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function tokensEqual(actual: unknown, expected: string): boolean {
  if (typeof actual !== "string") return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Incremental strict JSONL decoder; malformed lines are skipped. */
export class JsonLineDecoder {
  private buffer = "";

  constructor(private readonly maxBufferChars = MAX_IPC_LINE_CHARS) {}

  push(chunk: string): unknown[] {
    if (!chunk) return [];
    this.buffer += chunk;
    const out: unknown[] = [];
    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl).replace(/\r$/, "").trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line || line.length > this.maxBufferChars) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // Ignore malformed IPC lines.
      }
    }
    if (this.buffer.length > this.maxBufferChars) {
      this.buffer = "";
    }
    return out;
  }

  flush(): unknown[] {
    const rest = this.buffer.replace(/\r$/, "").trim();
    this.buffer = "";
    if (!rest) return [];
    try {
      return [JSON.parse(rest)];
    } catch {
      return [];
    }
  }
}

export async function startQuestionServer(
  options: QuestionServerOptions,
): Promise<QuestionServer> {
  const connections = new Set<Socket>();
  const pendingSockets = new Map<string, Socket>();

  const server: Server = createServer((socket) => {
    if (connections.size >= MAX_IPC_CONNECTIONS) {
      socket.destroy();
      return;
    }
    connections.add(socket);
    socket.setEncoding("utf8");
    let authenticated = false;
    const decoder = new JsonLineDecoder();
    const authTimer = setTimeout(() => {
      if (!authenticated) socket.destroy();
    }, IPC_AUTH_TIMEOUT_MS);
    authTimer.unref?.();

    const handleMessage = (raw: unknown) => {
      if (!isRecord(raw)) return;

      if (!authenticated) {
        if (raw.type === "hello" && tokensEqual(raw.token, options.token)) {
          authenticated = true;
          clearTimeout(authTimer);
          options.onConnect?.();
        } else {
          socket.destroy();
        }
        return;
      }

      if (
        raw.type === "question" &&
        typeof raw.id === "string" &&
        typeof raw.question === "string"
      ) {
        const payload: QuestionPayload = {
          id: raw.id,
          question: raw.question,
        };
        if (typeof raw.context === "string" && raw.context.trim()) {
          payload.context = raw.context;
        }
        if (Array.isArray(raw.options)) {
          const opts = raw.options
            .filter((entry): entry is string => typeof entry === "string")
            .map((entry) => entry.trim())
            .filter(Boolean);
          if (opts.length > 0) payload.options = opts;
        }
        pendingSockets.set(payload.id, socket);
        options.onQuestion(payload);
        return;
      }
    };

    socket.on("data", (chunk: string) => {
      for (const message of decoder.push(chunk)) handleMessage(message);
    });
    socket.on("error", () => {
      // Socket errors are surfaced through close/exit handling.
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      connections.delete(socket);
      for (const [id, pendingSocket] of pendingSockets) {
        if (pendingSocket === socket) pendingSockets.delete(id);
      }
      if (authenticated) options.onDisconnect?.();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addressInfo = server.address();
  if (!addressInfo || typeof addressInfo === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Failed to bind orchestrator IPC server");
  }

  return {
    address: `127.0.0.1:${addressInfo.port}`,
    port: addressInfo.port,
    sendAnswer(id: string, answer: string): boolean {
      const socket = pendingSockets.get(id);
      if (!socket || socket.destroyed || !socket.writable) return false;
      pendingSockets.delete(id);
      socket.write(serializeJsonLine({ type: "answer", id, answer }));
      return true;
    },
    sendCancel(reason?: string): void {
      const message = serializeJsonLine({
        type: "cancel",
        ...(reason ? { reason } : {}),
      });
      for (const socket of connections) {
        if (!socket.destroyed && socket.writable) {
          socket.end(message);
        }
      }
      pendingSockets.clear();
    },
    async close(): Promise<void> {
      for (const socket of connections) socket.destroy();
      connections.clear();
      pendingSockets.clear();
      if (!server.listening) return;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface AskParentOptions {
  address: string;
  token: string;
  question: string;
  context?: string;
  options?: string[];
  signal?: AbortSignal;
}

function parseAddress(address: string): { host: string; port: number } | undefined {
  const idx = address.lastIndexOf(":");
  if (idx <= 0 || idx === address.length - 1) return undefined;
  const host = address.slice(0, idx);
  const port = Number(address.slice(idx + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  return { host, port };
}

/** Child-side blocking question call. Resolves with the parent's answer. */
export function askParent(options: AskParentOptions): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const parsed = parseAddress(options.address);
    if (!parsed) {
      reject(new Error(`Invalid orchestrator IPC address: ${options.address}`));
      return;
    }

    const id = `q_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const socket = createConnection({ host: parsed.host, port: parsed.port });
    const decoder = new JsonLineDecoder();
    let settled = false;

    const cleanup = () => {
      options.signal?.removeEventListener("abort", onAbort);
      socket.destroy();
    };
    const finish = (error: Error | undefined, answer?: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(answer ?? "");
    };
    const onAbort = () => finish(new Error("Question aborted"));

    if (options.signal?.aborted) {
      finish(new Error("Question aborted"));
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();

    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(serializeJsonLine({ type: "hello", token: options.token }));
      const question: Record<string, unknown> = {
        type: "question",
        id,
        question: options.question,
      };
      if (options.context?.trim()) question.context = options.context;
      if (options.options && options.options.length > 0) question.options = options.options;
      socket.write(serializeJsonLine(question));
    });
    socket.on("data", (chunk: string) => {
      for (const raw of decoder.push(chunk)) {
        if (!isRecord(raw)) continue;
        if (raw.type === "answer" && raw.id === id && typeof raw.answer === "string") {
          finish(undefined, raw.answer);
        } else if (raw.type === "cancel" && (raw.id === undefined || raw.id === id)) {
          finish(
            new Error(
              typeof raw.reason === "string" && raw.reason.trim()
                ? raw.reason
                : "Question cancelled by parent",
            ),
          );
        }
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Parent connection closed")));
  });
}
