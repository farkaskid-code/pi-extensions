/**
 * guard extension — bash safety and stuck-loop detection
 *
 * Registers zero LLM tools, adds nothing to the system prompt, and touches no
 * TUI surface beyond lightweight notifications and confirmation prompts:
 *
 * 1. `tool_call` (bash safety):
 *    - Tier 1 (hard block, never prompts): destructive deletes of critical
 *      paths, mkfs, dd to block devices, shutdown/reboot, fork bombs, and
 *      curl/wget piped into a shell.
 *    - Threat model: lightweight obvious-mistake guard, not a security
 *      boundary. Unusual shell syntax (grouping, command substitution, exotic
 *      wrappers) may slip through; that is an accepted tradeoff for keeping
 *      the rules small and low-false-positive.
 *    - Tier 2 (interactive confirm, fail-closed headless): sudo/doas,
 *      recursive rm outside concrete /tmp paths, truncate, destructive git
 *      ops, chmod/chown -R or 777, kill -9 / pkill / killall, package removal.
 *    - Escape hatch: `!` user commands (`user_bash`) are never guarded.
 *
 * 2. `tool_result` (stuck-loop detection):
 *    - Tracks repeated failing bash commands, repeated identical bash error
 *      fingerprints, repeated failed edits to the same file, and repeated
 *      identical file reads within an agent run, appending a concise steering
 *      nudge (never a hard block) when a loop is detected.
 *
 * Module layout: this file is wiring only. Pure logic lives in `src/lib/`.
 */

import {
	isToolCallEventType,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { LoopTracker } from "./lib/loop.ts";
import {
	formatDeclinedBlockReason,
	formatHardBlockReason,
	formatHeadlessBlockReason,
	screenCommand,
	snippet,
} from "./lib/rules.ts";

export default function (pi: ExtensionAPI) {
	const loopTracker = new LoopTracker();

	pi.on("tool_call", async (event, ctx) => {
		if (!isToolCallEventType("bash", event)) return undefined;
		const raw = String(event.input.command ?? "");
		const verdict = screenCommand(raw);

		if (verdict.action === "allow") {
			if (ctx.hasUI && verdict.tempCleanup) {
				try {
					ctx.ui.notify(`guard: auto-allowed ${snippet(raw)}`, "info");
				} catch {
					// Ignore stale UI context.
				}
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
		const rawText = event.content
			.flatMap((block) => (block.type === "text" ? [block.text] : []))
			.join("\n");

		const alert = loopTracker.record({
			toolName: event.toolName,
			input: (event.input ?? {}) as Record<string, unknown>,
			text: rawText,
			isError: event.isError,
		});

		if (!alert) return undefined;

		if (ctx.hasUI) {
			try {
				ctx.ui.notify(`guard: ${alert.reason}`, "warning");
			} catch {
				// Ignore stale UI context.
			}
		}

		return {
			content: [...event.content, { type: "text", text: alert.nudge }],
			...(event.structuredContent !== undefined
				? { structuredContent: event.structuredContent }
				: {}),
		};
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
