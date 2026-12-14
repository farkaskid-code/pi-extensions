/**
 * guard extension — bash safety, output compaction, and stuck-loop detection
 *
 * Registers zero LLM tools, adds nothing to the system prompt, and touches no
 * TUI surface beyond lightweight notifications and confirmation prompts:
 *
 * 1. `tool_call` (bash safety):
 *    - Tier 1 (hard block, never prompts): destructive deletes of critical
 *      paths, mkfs, dd to block devices, shutdown/reboot, fork bombs, and
 *      curl/wget piped into a shell.
 *    - Threat model: best-effort screening of positional command heads, not a
 *      sandbox. Known-uncovered classes (e.g. `find / -delete`, brace-expanded
 *      deletes like `rm -rf /{etc,var}`, `: > file` truncation) may slip
 *      through; Tier 2 confirmation and user vigilance remain the backstop.
 *    - Tier 2 (interactive confirm, fail-closed headless): sudo/doas,
 *      recursive rm outside concrete /tmp paths, truncate, destructive git
 *      ops, chmod/chown -R or 777, kill -9 / pkill / killall, package removal.
 *    - Escape hatch: `!` user commands (`user_bash`) are never guarded.
 *
 * 2. `tool_result` (bash output compaction):
 *    - Oversized bash stdout/stderr is compacted to head + extracted error/
 *      signal lines + tail before entering LLM context, while saving the full
 *      output to a private temp file (reusing Pi's `fullOutputPath` when set).
 *
 * 3. `tool_result` (stuck-loop detection):
 *    - Tracks repeated failing bash commands, repeated identical bash error
 *      fingerprints, repeated failed edits to the same file, and repeated
 *      identical file reads within an agent run, appending a concise steering
 *      nudge (never a hard block) when a loop is detected.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	isBashToolResult,
	isToolCallEventType,
	type BashToolDetails,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { LoopTracker } from "./lib/loop.ts";
import { compactOutput, needsCompaction } from "./lib/output.ts";
import {
	formatDeclinedBlockReason,
	formatHardBlockReason,
	formatHeadlessBlockReason,
	screenCommand,
	snippet,
} from "./lib/rules.ts";

const OUTPUT_DIR = join(tmpdir(), "pi-guard");

async function persistFullOutput(text: string): Promise<string | undefined> {
	try {
		await mkdir(OUTPUT_DIR, { recursive: true, mode: 0o700 });
		const name = `bash-${Date.now()}-${randomBytes(4).toString("hex")}.log`;
		const filePath = join(OUTPUT_DIR, name);
		await writeFile(filePath, text, { encoding: "utf8", mode: 0o600 });
		return filePath;
	} catch {
		return undefined;
	}
}

export default function (pi: ExtensionAPI) {
	const loopTracker = new LoopTracker();

	pi.on("tool_call", async (event, ctx) => {
		if (!isToolCallEventType("bash", event)) return undefined;
		const raw = String(event.input.command ?? "");
		const verdict = screenCommand(raw);

		if (verdict.action === "allow") {
			if (ctx.hasUI && verdict.tempCleanup) {
				ctx.ui.notify(`guard: auto-allowed ${snippet(raw)}`, "info");
			}
			return undefined;
		}

		if (verdict.action === "block") {
			return {
				block: true,
				reason: formatHardBlockReason(verdict.label, verdict.snippet),
			};
		}

		if (!ctx.hasUI) {
			return {
				block: true,
				reason: formatHeadlessBlockReason(verdict.label, verdict.snippet),
			};
		}

		const choice = await ctx.ui.select(
			`⚠️ guard: ${verdict.label}\n\n  ${verdict.snippet}\n\nAllow?`,
			["Allow", "Block"],
		);
		if (choice === "Allow") return undefined;

		return {
			block: true,
			reason: formatDeclinedBlockReason(verdict.label),
		};
	});

	pi.on("tool_result", async (event, ctx) => {
		const textBlocks: string[] = [];
		const nonTextBlocks: typeof event.content = [];
		for (const block of event.content) {
			if (block.type === "text") textBlocks.push(block.text);
			else nonTextBlocks.push(block);
		}
		const rawText = textBlocks.join("\n");

		let nextContent = event.content;
		let nextDetails: unknown = undefined;
		let changed = false;

		// 1. Compact oversized bash output before it enters LLM context.
		if (isBashToolResult(event) && needsCompaction(rawText)) {
			const existingPath = event.details?.fullOutputPath;
			const savedPath = existingPath ?? (await persistFullOutput(rawText));
			const compacted = compactOutput(rawText, savedPath);
			if (compacted.compacted) {
				nextContent = [{ type: "text", text: compacted.text }, ...nonTextBlocks];
				if (savedPath && savedPath !== existingPath) {
					const updated: BashToolDetails = {
						...(event.details ?? {}),
						fullOutputPath: savedPath,
					};
					nextDetails = updated;
				}
				changed = true;
			}
		}

		// 2. Detect stuck tool retry loops using the pre-compaction text.
		const alert = loopTracker.record({
			toolName: event.toolName,
			input: (event.input ?? {}) as Record<string, unknown>,
			text: rawText,
			isError: event.isError,
		});

		if (alert) {
			nextContent = [...nextContent, { type: "text", text: alert.nudge }];
			changed = true;
			if (ctx.hasUI) {
				try {
					ctx.ui.notify(`guard: ${alert.reason}`, "warning");
				} catch {
					// Ignore stale UI context.
				}
			}
		}

		if (!changed) return undefined;
		return nextDetails !== undefined
			? { content: nextContent, details: nextDetails }
			: { content: nextContent };
	});

	pi.on("agent_start", () => {
		loopTracker.reset();
	});

	pi.on("session_start", () => {
		loopTracker.reset();
	});

	pi.on("session_shutdown", () => {
		loopTracker.reset();
	});
}
