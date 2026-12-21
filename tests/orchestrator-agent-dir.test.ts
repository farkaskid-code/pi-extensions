import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareChildAgentDir } from "../extensions/orchestrator/src/lib/agent-dir.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("prepareChildAgentDir", () => {
  it("writes a compaction override and links parent resources", async () => {
    const parent = await mkdtemp(join(tmpdir(), "orch-parent-"));
    tempDirs.push(parent);
    await writeFile(
      join(parent, "settings.json"),
      JSON.stringify({
        other: true,
        compaction: {
          keepRecentTokens: 20000,
          modelOverrides: {
            "strata/qwen4": { keepRecentTokens: 18000 },
          },
        },
      }),
    );
    await writeFile(join(parent, "models.json"), "{}");

    const prepared = await prepareChildAgentDir({
      childId: "s1",
      contextBudget: 56000,
      modelContextWindow: 128000,
      modelKey: "strata/qwen4",
      parentAgentDir: parent,
    });
    expect(prepared).toBeTruthy();
    tempDirs.push(prepared!.dir);

    const settings = JSON.parse(
      await readFile(join(prepared!.dir, "settings.json"), "utf8"),
    );
    expect(settings.other).toBe(true);
    expect(settings.compaction.enabled).toBe(true);
    expect(settings.compaction.modelOverrides["strata/qwen4"].reserveTokens).toBe(72000);
    expect(settings.compaction.modelOverrides["strata/qwen4"].keepRecentTokens).toBe(14000);

    const entries = await readdir(prepared!.dir);
    expect(entries).toContain("models.json");

    await prepared!.cleanup();
    await expect(readFile(join(prepared!.dir, "settings.json"), "utf8")).rejects.toThrow();
  });

  it("returns undefined when the budget is not smaller than the model window", async () => {
    const prepared = await prepareChildAgentDir({
      childId: "s1",
      contextBudget: 128000,
      modelContextWindow: 128000,
      modelKey: "strata/qwen4",
      parentAgentDir: "/tmp/does-not-matter",
    });
    expect(prepared).toBeUndefined();
  });
});
