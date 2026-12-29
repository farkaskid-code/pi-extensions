import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkerAgent } from "../extensions/orchestrator/src/lib/worker.ts";
import { ENV_BIN } from "../extensions/orchestrator/src/lib/limits.ts";

const FAKE_HANG_WORKER = `#!/usr/bin/env node
import { createConnection } from "node:net";

const prompt = process.argv.join(" ");
if (prompt.includes("ASK_THEN_HANG")) {
  const address = process.env.PI_ORCHESTRATOR_IPC;
  const token = process.env.PI_ORCHESTRATOR_TOKEN;
  const [host, portText] = address.split(":");
  const socket = createConnection({ host, port: Number(portText) });
  socket.setEncoding("utf8");
  socket.on("connect", () => {
    socket.write(JSON.stringify({ type: "hello", token }) + "\\n");
    socket.write(JSON.stringify({ type: "question", id: "q1", question: "Hang?" }) + "\\n");
  });
  socket.on("error", () => {});
}
setInterval(() => {}, 1000);
`;

let tempDir: string | undefined;
let previousBin: string | undefined;

afterEach(async () => {
  if (previousBin === undefined) delete process.env[ENV_BIN];
  else process.env[ENV_BIN] = previousBin;
  previousBin = undefined;
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

async function installHangWorker(): Promise<void> {
  tempDir = await mkdtemp(join(tmpdir(), "orchestrator-lifecycle-"));
  const script = join(tempDir, "fake-hang.mjs");
  await writeFile(script, FAKE_HANG_WORKER, "utf8");
  await chmod(script, 0o755);
  previousBin = process.env[ENV_BIN];
  process.env[ENV_BIN] = script;
}

function makeWorker(
  task: string,
  timeoutMs: number,
  onEvent: (event: any) => void = () => {},
): WorkerAgent {
  return new WorkerAgent({
    workerId: "s1",
    serial: false,
    task,
    cwd: tempDir ?? process.cwd(),
    projectTrusted: false,
    timeoutMs,
    extensionPath: "/tmp/orchestrator.ts",
    onEvent,
  });
}

describe("WorkerAgent lifecycle", () => {
  it("times out a hung worker process", async () => {
    await installHangWorker();
    const worker = makeWorker("HANG", 150);
    await worker.start();
    const result = await worker.terminal;
    expect(result.status).toBe("timeout");
  });

  it("cancels a hung worker process gracefully", async () => {
    await installHangWorker();
    const worker = makeWorker("HANG", 5000);
    await worker.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await worker.cancel("stop");
    expect(result.status).toBe("cancelled");
  });

  it("does not spawn after cancel during startup", async () => {
    await installHangWorker();
    const worker = makeWorker("HANG", 5000);
    const startPromise = worker.start();
    const result = await worker.cancel("stop");
    await startPromise;
    expect(result.status).toBe("cancelled");
  });

  it("resolves terminal when the worker binary cannot spawn", async () => {
    previousBin = process.env[ENV_BIN];
    process.env[ENV_BIN] = "/nonexistent/orchestrator-pi";
    const worker = makeWorker("HANG", 5000);
    await expect(worker.start()).rejects.toThrow();
    const result = await worker.terminal;
    expect(result.status).toBe("failed");
  });

  it("pauses the timeout while waiting for a parent answer and resumes after", async () => {
    await installHangWorker();
    let resolveQuestion: (() => void) | undefined;
    const questionSeen = new Promise<void>((resolve) => {
      resolveQuestion = resolve;
    });
    const worker = makeWorker("ASK_THEN_HANG", 800, (event) => {
      if (event.type === "question") resolveQuestion?.();
    });
    await worker.start();
    await questionSeen;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(worker.getStatus()).toBe("waiting_for_answer");
    expect(worker.getPendingQuestions()).toHaveLength(1);
    expect(worker.answer(undefined, "ok")).toBe(true);
    const result = await worker.terminal;
    expect(result.status).toBe("timeout");
  });
});
