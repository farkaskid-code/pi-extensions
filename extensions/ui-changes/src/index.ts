/**
 * UI Changes Extension
 *
 * Replaces the built-in editor and footer with a compact OpenCode-style panel:
 * a top activity divider, the prompt, and a status row with model › project on
 * the left and session stats on the right.
 *
 * Also renders built-in tool calls as compact, muted rows: one header line with
 * a right-aligned status, followed by a short dim output preview. Clicking a row
 * still expands the full output.
 *
 * Folds in the session metrics from the old session-metrics extension.
 *
 * This module is wiring only: pure logic lives in `lib/`, TUI components in
 * `components/`, and prototype patches in `patches/`.
 */

import { execFile } from "node:child_process";
import { AssistantMessageComponent, Theme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { UiEditor } from "./components/ui-editor.ts";
import { debugLog } from "./lib/debug.ts";
import { countCompactions } from "./lib/metrics.ts";
import { createCompactRenderers } from "./lib/tool-render.ts";
import { formatTool } from "./lib/tool-format.ts";
import { sanitizeLine } from "./lib/text.ts";
import { applyBackgroundOverrides, patchLiveThemeClass } from "./patches/theme-bg.ts";
import { applyThinkingLabel, clearLiveThinking, endThinking, resetThinking, startThinking } from "./patches/thinking-label.ts";
import { type UiState } from "./ui-state.ts";

const COMPACT_TOOL_NAMES = new Set([
	"bash",
	"powershell",
	"read",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
]);

// Patch at load so the override is in place before the first frame renders. A
// pi upgrade that renames `bg` or `updateContent` must not take the whole extension down.
try {
	applyBackgroundOverrides(Theme);
} catch (error) {
	debugLog("theme.patch.load", error);
}

try {
	applyThinkingLabel(AssistantMessageComponent);
} catch (error) {
	debugLog("thinking.patch.load", error);
}

export default function (pi: ExtensionAPI) {
	const state: UiState = {
		busyMs: 0,
		busyStart: null,
		activeTools: new Map(),
		promptTitle: null,
		lastError: null,
		compactionCount: 0,
		gitDirty: false,
		footerData: undefined,
		requestRender: () => {},
	};

	// Compact, muted tool rows for the built-in tools. Tools that declare their own
	// renderers keep them; tools without one get the same compact fallback.
	pi.registerToolRenderer((toolName, next) => {
		if (COMPACT_TOOL_NAMES.has(toolName)) return createCompactRenderers(toolName);
		// `next()` hands back the tool definition even when it declares no renderers,
		// so test for the renderers themselves rather than for a truthy object.
		const inherited = next();
		if (inherited && (inherited.renderCall || inherited.renderResult || inherited.renderShell)) {
			return inherited;
		}
		return createCompactRenderers(toolName);
	});

	let timer: ReturnType<typeof setInterval> | undefined;
	let tuiActive = false;

	const GIT_MUTATING_TOOLS = new Set(["write", "edit", "bash", "powershell"]);
	let gitCheckInFlight = false;
	let gitCheckPending = false;
	let gitCheckCwd: string | undefined;
	let gitGeneration = 0;

	const safeRender = () => {
		try {
			state.requestRender();
		} catch (error) {
			// TUI may already be torn down.
			debugLog("safeRender", error);
		}
	};

	const refreshGitDirty = (cwd: string | undefined) => {
		if (!tuiActive || !cwd) return;
		if (state.footerData && !state.footerData.getGitBranch()) {
			if (state.gitDirty) {
				state.gitDirty = false;
				safeRender();
			}
			return;
		}
		gitCheckCwd = cwd;
		if (gitCheckInFlight) {
			gitCheckPending = true;
			return;
		}
		gitCheckInFlight = true;
		const gen = gitGeneration;
		execFile(
			"git",
			["status", "--porcelain", "--untracked-files=normal"],
			{ cwd, encoding: "utf8", timeout: 2000, windowsHide: true },
			(err, stdout) => {
				gitCheckInFlight = false;
				if (gen === gitGeneration && tuiActive) {
					const nextDirty = !err && stdout.trim().length > 0;
					if (nextDirty !== state.gitDirty) {
						state.gitDirty = nextDirty;
						safeRender();
					}
				}
				if (gitCheckPending) {
					gitCheckPending = false;
					if (gen === gitGeneration && tuiActive) refreshGitDirty(gitCheckCwd);
				}
			},
		);
	};

	const startTimer = () => {
		if (!tuiActive || timer) return;
		timer = setInterval(() => {
			if (state.busyStart !== null) safeRender();
		}, 100);
	};

	const stopTimer = () => {
		if (timer) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	const stopTimerIfIdle = () => {
		if (state.busyStart === null) stopTimer();
	};

	pi.on("session_start", async (_event, ctx) => {
		tuiActive = false;
		gitGeneration++;
		gitCheckPending = false;
		stopTimer();
		// Reset before the mode check so a non-TUI session cannot leak state into a later one.
		state.busyMs = 0;
		state.busyStart = null;
		state.activeTools.clear();
		state.promptTitle = null;
		state.lastError = null;
		state.gitDirty = false;
		state.footerData = undefined;
		state.requestRender = () => {};
		state.compactionCount = countCompactions(ctx);
		resetThinking();
		if (ctx.mode !== "tui") return;
		tuiActive = true;
		patchLiveThemeClass(ctx);

		try {
			ctx.ui.setFooter((tui, _theme, footerData) => {
				state.footerData = footerData;
				state.requestRender = () => tui.requestRender();
				const unsub = footerData.onBranchChange(() => {
					safeRender();
					refreshGitDirty(ctx.sessionManager.getCwd());
				});
				return {
					render: () => [],
					invalidate() {},
					dispose: unsub,
				};
			});
		} catch (error) {
			// Footer is optional; keep the editor working.
			debugLog("ui.setFooter", error);
		}

		try {
			ctx.ui.setEditorComponent((tui, theme, keybindings) => {
				state.requestRender = () => tui.requestRender();
				return new UiEditor(tui, theme, keybindings, state, ctx, () => ctx.ui.theme);
			});
		} catch (error) {
			// If the editor cannot be installed, restore the built-in footer.
			debugLog("ui.setEditorComponent", error);
			try {
				ctx.ui.setFooter(undefined);
			} catch (inner) {
				// UI may already be disposed.
				debugLog("ui.setFooter(restore)", inner);
			}
		}

		try {
			ctx.ui.setWorkingVisible(false);
		} catch (error) {
			// Older pi versions may not support this.
			debugLog("ui.setWorkingVisible", error);
		}

		refreshGitDirty(ctx.sessionManager.getCwd());
		safeRender();
	});

	pi.on("message_start", async (event) => {
		if ((event.message as { role?: string }).role === "assistant") clearLiveThinking();
	});

	pi.on("message_update", async (event) => {
		const inner = event.assistantMessageEvent;
		if (inner.type === "thinking_start") {
			startThinking();
			return;
		}
		if (inner.type !== "thinking_end") return;
		endThinking((event.message as { timestamp?: number }).timestamp);
	});

	pi.on("message_end", async (event) => {
		const message = event.message as { role?: string; stopReason?: string; errorMessage?: string };
		// Model-level failures, the one error source tool events cannot cover.
		// Aborts are user decisions, not failures worth surfacing.
		if (message?.role !== "assistant" || message.stopReason !== "error") return;
		const detail = message.errorMessage ? sanitizeLine(message.errorMessage) : "";
		state.lastError = detail ? `error: ${detail}` : "error";
		safeRender();
	});

	pi.on("turn_start", async (_event, ctx) => {
		if (state.busyStart === null) state.busyStart = performance.now();
		state.lastError = null;
		refreshGitDirty(ctx.sessionManager.getCwd());
		startTimer();
	});

	pi.on("turn_end", async () => {
		if (state.busyStart !== null) {
			state.busyMs += performance.now() - state.busyStart;
			state.busyStart = null;
		}
		state.activeTools.clear();
		stopTimerIfIdle();
		safeRender();
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (state.busyStart !== null) {
			state.busyMs += performance.now() - state.busyStart;
			state.busyStart = null;
		}
		state.activeTools.clear();
		stopTimerIfIdle();
		refreshGitDirty(ctx.sessionManager.getCwd());
		safeRender();
	});

	pi.on("tool_execution_start", async (event) => {
		let label: string;
		try {
			label = formatTool(event);
		} catch (error) {
			debugLog("tool_execution_start", error);
			label = typeof event.toolName === "string" ? event.toolName : "tool";
		}
		state.activeTools.set(event.toolCallId, label);
		safeRender();
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		// Look the label up by call id: parallel calls finish out of order.
		const label = state.activeTools.get(event.toolCallId);
		state.activeTools.delete(event.toolCallId);
		state.lastError = event.isError ? (label ?? event.toolName) : null;
		if (GIT_MUTATING_TOOLS.has(event.toolName)) refreshGitDirty(ctx.sessionManager.getCwd());
		safeRender();
	});

	pi.on("session_compact", async (_event, ctx) => {
		state.compactionCount = countCompactions(ctx);
		state.lastError = null;
		stopTimerIfIdle();
		safeRender();
	});

	pi.on("session_compact_failed", async (event) => {
		// An aborted compaction is a user decision, not a failure worth surfacing.
		if (!event.aborted) {
			const detail = event.errorMessage ? sanitizeLine(event.errorMessage) : "";
			state.lastError = detail ? `compaction failed: ${detail}` : "compaction failed";
		}
		stopTimerIfIdle();
		safeRender();
	});

	pi.on("session_tree", async (_event, ctx) => {
		state.compactionCount = countCompactions(ctx);
		// Navigating away from a failed turn should not leave its error line hanging.
		state.lastError = null;
		safeRender();
	});

	pi.on("model_select", async () => {
		safeRender();
	});

	pi.on("thinking_level_select", async () => {
		safeRender();
	});

	pi.on("ui_prompt_start", async (event) => {
		state.promptTitle = event.title ?? event.kind;
		safeRender();
	});

	pi.on("ui_prompt_end", async () => {
		state.promptTitle = null;
		safeRender();
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		tuiActive = false;
		gitGeneration++;
		gitCheckPending = false;
		stopTimer();
		if (state.busyStart !== null) {
			state.busyMs += performance.now() - state.busyStart;
			state.busyStart = null;
		}
		state.activeTools.clear();
		state.promptTitle = null;
		state.lastError = null;
		state.gitDirty = false;
		state.footerData = undefined;
		state.requestRender = () => {};
		try {
			ctx.ui.setEditorComponent(undefined);
		} catch (error) {
			// UI may already be disposed during teardown.
			debugLog("shutdown.setEditorComponent", error);
		}
		try {
			ctx.ui.setFooter(undefined);
		} catch (error) {
			// UI may already be disposed during teardown.
			debugLog("shutdown.setFooter", error);
		}
		try {
			ctx.ui.setWorkingVisible(true);
		} catch (error) {
			// UI may already be disposed during teardown.
			debugLog("shutdown.setWorkingVisible", error);
		}
	});
}