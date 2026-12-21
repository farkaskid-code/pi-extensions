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
import type { ChildSummary } from "./types.ts";

export interface QuestionPayload {
  id: string;
  question: string;
  context?: string;
  options?: string[];
}

export interface QuestionServerOptions {
  token: string;
  onQuestion: (question: QuestionPayload) => void;
  onSummary?: (children: ChildSummary[]) => void;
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

/** Incremental strict JSONL decoder; malformed lines are skipped. */
function tokensEqual(actual: unknown, expected: string): boolean {
  if (typeof actual !== "string") return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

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

      if (raw.type === "summary" && Array.isArray(raw.children)) {
        options.onSummary?.(raw.children as ChildSummary[]);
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

export interface SendParentSummaryOptions {
  address: string;
  token: string;
  children: ChildSummary[];
}

/** Child-side fire-and-forget delegation summary sent before exit. */
export function sendParentSummary(options: SendParentSummaryOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const parsed = parseAddress(options.address);
    if (!parsed) {
      reject(new Error(`Invalid orchestrator IPC address: ${options.address}`));
      return;
    }
    const socket = createConnection({ host: parsed.host, port: parsed.port });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.on("connect", () => {
      socket.write(serializeJsonLine({ type: "hello", token: options.token }));
      socket.end(serializeJsonLine({ type: "summary", children: options.children }), () => finish());
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Parent connection closed")));
  });
}

export interface BudgetServerOptions {
  token: string;
  maxAgents: number;
  maxContextTokens?: number;
}

export interface BudgetServer {
  address: string;
  port: number;
  readonly maxAgents: number;
  readonly maxContextTokens: number;
  remaining(): number;
  reserve(): string | undefined;
  release(leaseId: string): void;
  remainingContext(): number;
  reserveContext(tokens: number): string | undefined;
  releaseContext(leaseId: string): void;
  close(): Promise<void>;
}

/** Root-side shared budget server limiting total spawned agents across the tree. */
export async function startBudgetServer(options: BudgetServerOptions): Promise<BudgetServer> {
  const connections = new Set<Socket>();
  const maxAgents = Math.max(0, Math.trunc(options.maxAgents));
  const maxContextTokens = Math.max(0, Math.trunc(options.maxContextTokens ?? 0));
  const leases = new Set<string>();
  const contextLeases = new Map<string, number>();
  let leaseCounter = 0;
  let contextLeaseCounter = 0;
  const contextUsed = () => {
    let total = 0;
    for (const tokens of contextLeases.values()) total += tokens;
    return total;
  };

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
        } else {
          socket.destroy();
        }
        return;
      }
      if (raw.type === "reserve" && typeof raw.id === "string") {
        const granted = leases.size < maxAgents;
        let leaseId: string | undefined;
        if (granted) {
          leaseId = `lease_${++leaseCounter}_${Math.random().toString(36).slice(2)}`;
          leases.add(leaseId);
        }
        socket.write(
          serializeJsonLine({
            type: "reserved",
            id: raw.id,
            granted,
            leaseId,
            remaining: maxAgents - leases.size,
          }),
        );
      } else if (raw.type === "release") {
        const released =
          typeof raw.leaseId === "string" && leases.delete(raw.leaseId);
        socket.write(serializeJsonLine({ type: "released", id: raw.id, released }));
      } else if (
        raw.type === "reserve_context" &&
        typeof raw.id === "string" &&
        typeof raw.tokens === "number"
      ) {
        const tokens = Math.max(0, Math.trunc(raw.tokens));
        const granted =
          tokens > 0 && contextUsed() + tokens <= maxContextTokens;
        let leaseId: string | undefined;
        if (granted) {
          leaseId = `ctx_${++contextLeaseCounter}_${Math.random().toString(36).slice(2)}`;
          contextLeases.set(leaseId, tokens);
        }
        socket.write(
          serializeJsonLine({
            type: "reserved_context",
            id: raw.id,
            granted,
            leaseId,
            remaining: maxContextTokens - contextUsed(),
          }),
        );
      } else if (raw.type === "release_context") {
        if (typeof raw.leaseId === "string") contextLeases.delete(raw.leaseId);
        socket.write(serializeJsonLine({ type: "released_context", id: raw.id }));
      }
    };

    socket.on("data", (chunk: string) => {
      for (const message of decoder.push(chunk)) handleMessage(message);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(authTimer);
      connections.delete(socket);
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
    throw new Error("Failed to bind orchestrator budget server");
  }

  return {
    address: `127.0.0.1:${addressInfo.port}`,
    port: addressInfo.port,
    maxAgents,
    maxContextTokens,
    remaining: () => maxAgents - leases.size,
    reserve: () => {
      if (leases.size >= maxAgents) return undefined;
      const leaseId = `lease_${++leaseCounter}_${Math.random().toString(36).slice(2)}`;
      leases.add(leaseId);
      return leaseId;
    },
    release: (leaseId: string) => {
      leases.delete(leaseId);
    },
    remainingContext: () => maxContextTokens - contextUsed(),
    reserveContext: (tokens: number) => {
      const normalized = Math.max(0, Math.trunc(tokens));
      if (normalized <= 0 || contextUsed() + normalized > maxContextTokens) {
        return undefined;
      }
      const leaseId = `ctx_${++contextLeaseCounter}_${Math.random().toString(36).slice(2)}`;
      contextLeases.set(leaseId, normalized);
      return leaseId;
    },
    releaseContext: (leaseId: string) => {
      contextLeases.delete(leaseId);
    },
    async close(): Promise<void> {
      for (const socket of connections) socket.destroy();
      connections.clear();
      if (!server.listening) return;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface ReserveBudgetOptions {
  address: string;
  token: string;
}

/** Child-side request for one agent permit from the root budget server. */
export function reserveBudget(options: ReserveBudgetOptions): Promise<string | undefined> {
  return new Promise<string | undefined>((resolve, reject) => {
    const parsed = parseAddress(options.address);
    if (!parsed) {
      reject(new Error(`Invalid orchestrator budget address: ${options.address}`));
      return;
    }
    const id = `b_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const socket = createConnection({ host: parsed.host, port: parsed.port });
    const decoder = new JsonLineDecoder();
    let settled = false;
    const finish = (error: Error | undefined, leaseId?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(leaseId);
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(serializeJsonLine({ type: "hello", token: options.token }));
      socket.write(serializeJsonLine({ type: "reserve", id }));
    });
    socket.on("data", (chunk: string) => {
      for (const raw of decoder.push(chunk)) {
        if (!isRecord(raw)) continue;
        if (raw.type === "reserved" && raw.id === id) {
          finish(
            undefined,
            raw.granted === true && typeof raw.leaseId === "string"
              ? raw.leaseId
              : undefined,
          );
        }
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Budget server connection closed")));
  });
}

export interface ReleaseBudgetOptions {
  address: string;
  token: string;
  leaseId: string;
}

/** Child-side refund for a reserved permit that failed before the child started. */
export function releaseBudget(options: ReleaseBudgetOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const parsed = parseAddress(options.address);
    if (!parsed) {
      reject(new Error(`Invalid orchestrator budget address: ${options.address}`));
      return;
    }
    const id = `r_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const socket = createConnection({ host: parsed.host, port: parsed.port });
    const decoder = new JsonLineDecoder();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(serializeJsonLine({ type: "hello", token: options.token }));
      socket.write(
        serializeJsonLine({ type: "release", id, leaseId: options.leaseId }),
      );
    });
    socket.on("data", (chunk: string) => {
      for (const raw of decoder.push(chunk)) {
        if (!isRecord(raw)) continue;
        if (raw.type === "released" && raw.id === id) finish();
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Budget server connection closed")));
  });
}

export interface ReserveContextBudgetOptions {
  address: string;
  token: string;
  tokens: number;
}

/** Child-side request for a context-token lease from the root budget server. */
export function reserveContextBudget(
  options: ReserveContextBudgetOptions,
): Promise<string | undefined> {
  return new Promise<string | undefined>((resolve, reject) => {
    const parsed = parseAddress(options.address);
    if (!parsed) {
      reject(new Error(`Invalid orchestrator budget address: ${options.address}`));
      return;
    }
    const id = `c_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const socket = createConnection({ host: parsed.host, port: parsed.port });
    const decoder = new JsonLineDecoder();
    let settled = false;
    const finish = (error: Error | undefined, leaseId?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(leaseId);
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(serializeJsonLine({ type: "hello", token: options.token }));
      socket.write(
        serializeJsonLine({
          type: "reserve_context",
          id,
          tokens: options.tokens,
        }),
      );
    });
    socket.on("data", (chunk: string) => {
      for (const raw of decoder.push(chunk)) {
        if (!isRecord(raw)) continue;
        if (raw.type === "reserved_context" && raw.id === id) {
          finish(
            undefined,
            raw.granted === true && typeof raw.leaseId === "string"
              ? raw.leaseId
              : undefined,
          );
        }
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Budget server connection closed")));
  });
}

export interface ReleaseContextBudgetOptions {
  address: string;
  token: string;
  leaseId: string;
}

/** Child-side release for a context-token lease. */
export function releaseContextBudget(
  options: ReleaseContextBudgetOptions,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const parsed = parseAddress(options.address);
    if (!parsed) {
      reject(new Error(`Invalid orchestrator budget address: ${options.address}`));
      return;
    }
    const id = `rc_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const socket = createConnection({ host: parsed.host, port: parsed.port });
    const decoder = new JsonLineDecoder();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(serializeJsonLine({ type: "hello", token: options.token }));
      socket.write(
        serializeJsonLine({
          type: "release_context",
          id,
          leaseId: options.leaseId,
        }),
      );
    });
    socket.on("data", (chunk: string) => {
      for (const raw of decoder.push(chunk)) {
        if (!isRecord(raw)) continue;
        if (raw.type === "released_context" && raw.id === id) finish();
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Budget server connection closed")));
  });
}
