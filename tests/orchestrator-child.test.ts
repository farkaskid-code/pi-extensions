import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  mergeOrchestratorConfig,
} from "../extensions/orchestrator/src/lib/config.ts";
import { ENV_BIN } from "../extensions/orchestrator/src/lib/limits.ts";
import { SubagentManager } from "../extensions/orchestrator/src/lib/manager.ts";

const FAKE_CHILD = `#!/usr/bin/env node
import { createConnection } from "node:net";

const address = process.env.PI_ORCHESTRATOR_IPC;
const token = process.env.PI_ORCHESTRATOR_TOKEN;
const [host, portText] = address.split(":");
const port = Number(portText);

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

const socket = createConnection({ host, port });
let buffer = "";
let asked = false;

socket.setEncoding("utf8");
socket.on("connect", () => {
  socket.write(JSON.stringify({ type: "hello", token }) + "\\n");
  socket.write(JSON.stringify({ type: "question", id: "q1", question: "Which option?", context: "test context", options: ["A", "B"] }) + "\\n");
  asked = true;
});
socket.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.type === "answer" && msg.id === "q1") {
      emit({ type: "tool_execution_start", toolName: "edit", args: { path: "src/a.ts" } });
      emit({
        type: "message_end",
        message: {
          role: "assistant",
          usage: { input: 10, output: 5 },
          content: [{ type: "text", text: "Answer was: " + msg.answer }],
        },
      });
      socket.end();
      setTimeout(() => process.exit(0), 10);
    }
  }
});
socket.on("error", (err) => {
  process.stderr.write(String(err));
  process.exit(1);
});
setTimeout(() => {
  if (!asked) process.exit(2);
}, 5000).unref();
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

async function installFakeChild(): Promise<void> {
  tempDir = await mkdtemp(join(tmpdir(), "orchestrator-test-"));
  const script = join(tempDir, "fake-pi.mjs");
  await writeFile(script, FAKE_CHILD, "utf8");
  await chmod(script, 0o755);
  previousBin = process.env[ENV_BIN];
  process.env[ENV_BIN] = script;
}

function makeManager(serial: boolean): SubagentManager {
  const config = mergeOrchestratorConfig(DEFAULT_CONFIG, {
    timeoutMs: 10_000,
    serial,
  });
  return new SubagentManager({
    cwd: tempDir ?? process.cwd(),
    projectTrusted: false,
    extensionPath: "/tmp/orchestrator.ts",
    getConfig: async () => config,
    isSerial: () => (serial ? true : undefined),
  });
}

describe("ChildAgent end-to-end with a fake child process", () => {
  it("spawns, receives a question over IPC, answers it, and collects the result", async () => {
    await installFakeChild();
    const manager = makeManager(false);
    try {
      const spawned = await manager.spawn({ task: "do work", depth: 1, title: "work" });
      expect(spawned.childId).toBe("s1");

      const question = await manager.waitForEvent();
      expect(question.type).toBe("question");
      if (question.type === "question") {
        expect(question.question.question).toBe("Which option?");
        expect(question.question.context).toBe("test context");
        expect(question.question.options).toEqual(["A", "B"]);
      }

      await manager.answer("s1", "A");
      const completed = await manager.waitForEvent();
      expect(completed.type).toBe("completed");
      if (completed.type === "completed") {
        expect(completed.result.text).toContain("Answer was: A");
        expect(completed.result.touchedFiles).toEqual(["src/a.ts"]);
        expect(completed.result.turns).toBe(1);
        expect(completed.result.toolCalls).toBe(1);
      }
    } finally {
      await manager.disposeAll();
    }
  });

  it("serial spawn returns the first question and serial answer waits for completion", async () => {
    await installFakeChild();
    const manager = makeManager(true);
    try {
      const spawned = await manager.spawn({ task: "do work", depth: 1 });
      expect(spawned.event?.type).toBe("question");
      const answered = await manager.answer("s1", "B", { wait: true });
      expect(answered.event?.type).toBe("completed");
      if (answered.event?.type === "completed") {
        expect(answered.event.result.text).toContain("Answer was: B");
      }
    } finally {
      await manager.disposeAll();
    }
  });
});
