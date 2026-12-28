/** Pure formatting helpers for tool labels, headers, statuses, and output previews. */

import { basename } from "node:path";
import type { AgentToolResult, ToolExecutionStartEvent } from "@earendil-works/pi-coding-agent";
import { formatDuration, formatTokens } from "./metrics.ts";
import { sanitizeLine, stripAnsi, truncatePlain } from "./text.ts";

export type ToolArgs = Record<string, unknown>;

export type ToolResult = AgentToolResult<unknown>;

/** Short label for the current tool call. */
export function formatTool(event: ToolExecutionStartEvent): string {
	const args = event.args ?? {};
	const name = typeof event.toolName === "string" && event.toolName ? event.toolName : "tool";
	const path = typeof args.path === "string" ? args.path : undefined;
	const command = typeof args.command === "string" ? args.command : undefined;
	const pattern = typeof args.pattern === "string" ? args.pattern : undefined;
	const task = typeof args.task === "string" ? args.task : undefined;
	const action = typeof args.action === "string" ? args.action : undefined;
	let detail = "";
	if ((name === "bash" || name === "powershell") && command) detail = command;
	else if (name === "delegate" && task) detail = firstLine(task);
	else if ((name === "collect" || name === "reply" || name === "stop") && typeof args.runId === "string" && args.runId) detail = args.runId;
	else if ((name === "ask" || name === "ask_user") && typeof args.question === "string" && args.question) detail = firstLine(args.question);
	else if (name === "lsp" && action) detail = path ? `${action} ${basename(path)}` : action;
	else if (path) detail = basename(path);
	else if (pattern) detail = pattern;
	const text = detail ? `${name} ${detail}` : name;
	return truncatePlain(text, 32);
}

/** Join the text blocks of a tool result, with ANSI stripped. */
export function getText(result: ToolResult): string {
	const content = Array.isArray(result.content) ? result.content : [];
	const parts: string[] = [];
	for (const item of content) {
		if (item.type === "text" && typeof item.text === "string") parts.push(stripAnsi(item.text));
	}
	return parts.join("\n");
}

/** First non-empty string among `args[key1]`, `args[key2]`, … */
export function argString(args: unknown, ...keys: string[]): string {
	if (!args || typeof args !== "object") return "";
	const record = args as ToolArgs;
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value) return value;
	}
	return "";
}

/** Replace the home directory with `~`. */
export function shortPath(path: string): string {
	if (!path) return "";
	const clean = sanitizeLine(path);
	const home = process.env.HOME || process.env.USERPROFILE;
	if (home) {
		const normalizedHome = home.replace(/[\\/]+$/, "");
		if (clean === normalizedHome) return "~";
		if (clean.startsWith(normalizedHome + "/") || clean.startsWith(normalizedHome + "\\")) {
			return "~" + clean.slice(normalizedHome.length);
		}
	}
	return clean;
}

function parseLineNumber(value: unknown): number | undefined {
	if (typeof value === "string" && value.trim() !== "") value = Number(value);
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Compact `:start-end`, `:start+`, or `:count lines` suffix for read rows. */
export function formatReadRange(offset: unknown, limit: unknown): string {
	const start = parseLineNumber(offset);
	const count = parseLineNumber(limit);
	if (start == null && count == null) return "";
	if (start != null && count != null) return `:${start}-${start + count - 1}`;
	if (start != null) return `:${start}+`;
	return `:${count} lines`;
}

export function formatToolTime(ms: number | undefined): string {
	if (ms == null || !Number.isFinite(ms)) return "";
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
	return formatDuration(ms);
}

export function totalLines(text: string): number {
	if (!text) return 0;
	const lines = text.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

export function countLines(text: string): number {
	if (!text) return 0;
	return text.split("\n").filter((line) => line.trim().length > 0).length;
}

export function firstLine(text: string): string {
	const line = text.split("\n").find((value) => value.trim().length > 0) ?? "";
	return sanitizeLine(line);
}

export function replaceTabs(text: string): string {
	return text.replace(/\t/g, "    ");
}

export function countDiff(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed };
}

/** Read the unified diff a tool attached to its result details, if any. */
export function diffFromDetails(details: unknown): string {
	if (!details || typeof details !== "object") return "";
	const diff = (details as { diff?: unknown }).diff;
	return typeof diff === "string" ? diff : "";
}

export function bashExitCode(text: string): number | null {
	const match = text.match(/Command exited with code (\d+)/);
	return match ? Number(match[1]) : null;
}

export function stripBashStatus(text: string): string {
	return text.replace(/\n?Command exited with code \d+\s*$/, "").trimEnd();
}

/** One-line summary of tool args for unknown tools: path, command, pattern, brief, or key list. */
export function summarizeArgs(args: ToolArgs | undefined): string {
	if (!args || typeof args !== "object") return "";
	const path = argString(args, "path", "file_path");
	if (path) return shortPath(path);
	const command = argString(args, "command");
	if (command) return truncatePlain(command, 80);
	const pattern = argString(args, "pattern");
	if (pattern) return truncatePlain(pattern, 80);
	const brief = argString(args, "task", "query", "prompt");
	if (brief) return truncatePlain(firstLine(brief), 80);
	const keys = Object.keys(args).filter((key) => args[key] != null);
	return keys.length > 0 ? truncatePlain(keys.slice(0, 3).join(", "), 80) : "";
}

/** The stats the `delegate` tool attaches to each result, plus its streamed updates. */
export interface DelegateToolDetails {
	model?: string;
	modelDisplayName?: string;
	profile?: string;
	thinking?: string;
	depth?: number;
	status?: string;
	turns?: number;
	toolCalls?: number;
	touchedFiles: string[];
	elapsedMs?: number;
	inputTokens?: number;
	outputTokens?: number;
	reasoningTokens?: number;
	contextTokens?: number;
	contextWindow?: number;
	compactions?: number;
	compactionTokensBefore?: number;
	compactionTokensAfter?: number;
}

/** Compaction counts and last-compaction token sizes from a details record. */
function parseCompaction(record: Record<string, unknown>): {
	compactions?: number;
	compactionTokensBefore?: number;
	compactionTokensAfter?: number;
} {
	const compactions = asNumber(record.compactions);
	const last = record.lastCompaction;
	const tokensBefore =
		last && typeof last === "object"
			? asNumber((last as Record<string, unknown>).tokensBefore)
			: undefined;
	const tokensAfter =
		last && typeof last === "object"
			? asNumber((last as Record<string, unknown>).tokensAfter)
			: undefined;
	return { compactions, compactionTokensBefore: tokensBefore, compactionTokensAfter: tokensAfter };
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Read the delegate result details, or undefined when they carry no usable stats. */
export function parseDelegateDetails(details: unknown): DelegateToolDetails | undefined {
	if (!details || typeof details !== "object") return undefined;
	const record = details as Record<string, unknown>;
	const status = typeof record.status === "string" ? record.status : undefined;
	const model = typeof record.model === "string" ? record.model : undefined;
	const modelDisplayName = typeof record.modelDisplayName === "string" ? record.modelDisplayName : undefined;
	const profile = typeof record.profile === "string" ? record.profile : undefined;
	const turns = asNumber(record.turns);
	const toolCalls = asNumber(record.toolCalls);
	const inputTokens = asNumber(record.inputTokens);
	const outputTokens = asNumber(record.outputTokens);
	const reasoningTokens = asNumber(record.reasoningTokens);
	const contextTokens = asNumber(record.contextTokens);
	const contextWindow = asNumber(record.contextWindow);
	const compaction = parseCompaction(record);
	const touchedFiles = Array.isArray(record.touchedFiles)
		? record.touchedFiles.filter((file): file is string => typeof file === "string" && file.trim() !== "")
		: [];
	if (
		status === undefined &&
		model === undefined &&
		turns === undefined &&
		toolCalls === undefined &&
		inputTokens === undefined &&
		outputTokens === undefined &&
		reasoningTokens === undefined &&
		contextTokens === undefined &&
		contextWindow === undefined &&
		compaction.compactions === undefined &&
		touchedFiles.length === 0
	) {
		return undefined;
	}
	const thinking = typeof record.thinking === "string" ? record.thinking : undefined;
	const depth = asNumber(record.depth);
	const elapsedMs = asNumber(record.elapsedMs);
	return {
		model,
		modelDisplayName,
		profile,
		thinking,
		depth,
		status,
		turns,
		toolCalls,
		touchedFiles,
		elapsedMs,
		inputTokens,
		outputTokens,
		reasoningTokens,
		contextTokens,
		contextWindow,
		compactions: compaction.compactions,
		compactionTokensBefore: compaction.compactionTokensBefore,
		compactionTokensAfter: compaction.compactionTokensAfter,
	};
}

export interface DelegateStats {
	turns?: number;
	inputTokens?: number;
	outputTokens?: number;
	reasoningTokens?: number;
	contextTokens?: number;
	contextWindow?: number;
	compactions?: number;
	compactionTokensBefore?: number;
	compactionTokensAfter?: number;
}

/** Expanded-only stats line: turns and token counts not already shown in the status row. */
export function formatDelegateStats(details: DelegateStats | undefined): string | undefined {
	if (!details) return undefined;
	const parts: string[] = [];
	if (details.turns) parts.push(`${details.turns} turn${details.turns === 1 ? "" : "s"}`);
	if (details.inputTokens) parts.push(`${formatTokens(details.inputTokens)} in`);
	if (details.outputTokens) parts.push(`${formatTokens(details.outputTokens)} out`);
	if (details.reasoningTokens) parts.push(`${formatTokens(details.reasoningTokens)} reasoning`);
	if (details.contextTokens) {
		const window = details.contextWindow;
		parts.push(
			typeof window === "number" && Number.isFinite(window) && window > 0
				? `${Math.round((100 * details.contextTokens) / window)}% ctx`
				: `${formatTokens(details.contextTokens)} ctx`,
		);
	}
	if (details.compactions) parts.push(`compacted ×${details.compactions}`);
	if (details.compactionTokensBefore && details.compactionTokensAfter) {
		parts.push(`${formatTokens(details.compactionTokensBefore)} → ${formatTokens(details.compactionTokensAfter)}`);
	}
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** Model id without its `provider/` prefix, capped for the compact status row. */
export function shortModelId(model: string | undefined): string {
	if (!model) return "";
	const slash = model.lastIndexOf("/");
	return truncatePlain(slash >= 0 ? model.slice(slash + 1) : model, 24);
}

/** What was delegated, as readable lines for the expanded row. */
export function formatDelegateBrief(
	args: ToolArgs | undefined,
	details?: DelegateToolDetails,
): string[] {
	const lines: string[] = [];
	if (details?.model) {
		const display = details.modelDisplayName || shortModelId(details.model);
		const calibration = details.profile && details.profile !== "off"
			? details.profile
			: details.profile === "off" && details.thinking
				? `off · ${details.thinking}`
			: details.thinking ?? "";
		lines.push(`worker: ${display}${calibration ? ` · ${calibration}` : ""}`);
	}
	if (!args || typeof args !== "object") return lines;
	const task = argString(args, "task");
	const taskLines = task
		.split("\n")
		.map((line) => line.trimEnd())
		.filter((line) => line.trim() !== "");
	if (taskLines.length > 0) {
		lines.push(`task: ${taskLines[0]}`);
		for (const line of taskLines.slice(1)) lines.push(`  ${line.trim()}`);
	}
	const files = Array.isArray(args.files)
		? args.files.filter((file): file is string => typeof file === "string" && file.trim() !== "")
		: [];
	if (files.length > 0) lines.push(`files: ${files.join(", ")}`);
	const verify = argString(args, "verify");
	if (verify) lines.push(`verify: ${verify}`);
	if (!details?.model) {
		const thinking = argString(args, "thinking");
		if (thinking) lines.push(`thinking: ${thinking}`);
	}
	return lines;
}

/** Drop the machine header (`[delegate: …]` / `[run: …]`, `Touched files: …`) and leading blanks. */
export function stripDelegateMeta(text: string): string[] {
	const lines = text.split("\n");
	let start = 0;
	if (/^\s*\[(?:delegate:|run:)/.test(lines[0] ?? "")) {
		start = 1;
		if (/^\s*Touched files:/.test(lines[1] ?? "")) start = 2;
	}
	while (start < lines.length && lines[start].trim() === "") start++;
	return lines.slice(start);
}

/** Touched files announced by a run/delegate result (`Touched files: a.ts, b.ts`), if present. */
export function touchedFilesFromText(text: string): string[] {
	for (const line of text.split("\n")) {
		const match = /^\s*Touched files:\s*(.+)$/.exec(line);
		if (match) return match[1].split(",").map((file) => file.trim()).filter(Boolean);
	}
	return [];
}

/** Drop a leading `[run … · status=…]` / `[run: …]` header so the preview shows the question/result itself. */
export function stripRunHeader(lines: string[]): string[] {
	if (lines.length > 0 && /^\s*\[run[\s:]/.test(lines[0] ?? "")) return lines.slice(1);
	return lines;
}

/** Status/runId details attached by the orchestrator tools (`delegate`, `collect`, `reply`, `list`, `stop`, `ask`, `ask_user`). */
export interface RunDetails {
	runId?: string;
	status?: string;
	active?: number;
	count?: number;
	turns?: number;
	toolCalls?: number;
	touchedFiles?: string[];
	inputTokens?: number;
	outputTokens?: number;
	reasoningTokens?: number;
	contextTokens?: number;
	contextWindow?: number;
	compactions?: number;
	compactionTokensBefore?: number;
	compactionTokensAfter?: number;
	elapsedMs?: number;
}

export function parseRunDetails(details: unknown): RunDetails | undefined {
	if (!details || typeof details !== "object") return undefined;
	const record = details as Record<string, unknown>;
	const runId = typeof record.runId === "string" && record.runId ? record.runId : undefined;
	const status = typeof record.status === "string" && record.status ? record.status : undefined;
	const active = asNumber(record.active);
	const count = asNumber(record.count);
	const turns = asNumber(record.turns);
	const toolCalls = asNumber(record.toolCalls);
	const touchedFiles = Array.isArray(record.touchedFiles)
		? record.touchedFiles.filter((file): file is string => typeof file === "string" && file.trim() !== "")
		: undefined;
	const inputTokens = asNumber(record.inputTokens);
	const outputTokens = asNumber(record.outputTokens);
	const reasoningTokens = asNumber(record.reasoningTokens);
	const contextTokens = asNumber(record.contextTokens);
	const contextWindow = asNumber(record.contextWindow);
	const compaction = parseCompaction(record);
	const elapsedMs = asNumber(record.elapsedMs);
	if (
		runId === undefined &&
		status === undefined &&
		active === undefined &&
		count === undefined &&
		turns === undefined &&
		toolCalls === undefined &&
		inputTokens === undefined &&
		outputTokens === undefined &&
		reasoningTokens === undefined &&
		contextTokens === undefined &&
		contextWindow === undefined &&
		compaction.compactions === undefined &&
		elapsedMs === undefined &&
		(touchedFiles === undefined || touchedFiles.length === 0)
	) {
		return undefined;
	}
	return {
		runId,
		status,
		active,
		count,
		turns,
		toolCalls,
		touchedFiles,
		inputTokens,
		outputTokens,
		reasoningTokens,
		contextTokens,
		contextWindow,
		compactions: compaction.compactions,
		compactionTokensBefore: compaction.compactionTokensBefore,
		compactionTokensAfter: compaction.compactionTokensAfter,
		elapsedMs,
	};
}

/** One-line header for an orchestrator tool call: tool name plus its identifying arg. */
export function formatRunHeader(toolName: string, args: ToolArgs | undefined): string {
	if (!args || typeof args !== "object") return toolName;
	switch (toolName) {
		case "collect": {
			const runId = argString(args, "runId");
			return runId ? `collect ${runId}` : "collect";
		}
		case "reply":
		case "stop": {
			const runId = argString(args, "runId");
			return `${toolName} ${runId || "…"}`;
		}
		case "ask":
		case "ask_user": {
			const question = firstLine(argString(args, "question"));
			return question ? `${toolName} ${truncatePlain(question, 80)}` : `${toolName} …`;
		}
		case "list":
			return "list";
		default:
			return toolName;
	}
}

export interface RunStatus {
	label: string;
	kind: "error" | "warning" | "dim" | "success";
}

/** Status label for an orchestrator tool result, with the color kind the renderer applies. */
export function runStatus(toolName: string, details: RunDetails | undefined, durationMs: number | undefined, isPartial: boolean): RunStatus {
	const elapsed = formatToolTime(durationMs ?? details?.elapsedMs);
	const tools =
		details?.toolCalls && details.toolCalls > 0
			? `${details.toolCalls} ${details.toolCalls === 1 ? "tool" : "tools"}`
			: "";
	const parts = [tools, elapsed].filter(Boolean).join(" · ");
	if (isPartial) return { label: parts || "…", kind: "dim" };
	if (toolName === "list" && details?.count !== undefined) {
		return { label: `${details.count} run${details.count === 1 ? "" : "s"}`, kind: "dim" };
	}
	const status = details?.status;
	if (status === "error" || status === "timeout" || status === "failed") {
		return { label: status + (parts ? ` · ${parts}` : ""), kind: "error" };
	}
	if (status === "question" || status === "needs_answer" || status === "waiting_for_answer") {
		return { label: status + (parts ? ` · ${parts}` : ""), kind: "warning" };
	}
	if (status === "completed" || status === "answered") {
		return { label: `✓${parts ? ` ${parts}` : ""}`, kind: "success" };
	}
	if (status) return { label: status + (parts ? ` · ${parts}` : ""), kind: "dim" };
	return { label: `✓${parts ? ` ${parts}` : ""}`, kind: "success" };
}

/** The live activity a streamed progress line carries after its `(model, 12s)` prefix. */
export function formatDelegateActivity(text: string): string {
	const line = sanitizeLine(text);
	const marker = line.indexOf("): ");
	if (marker >= 0) {
		const activity = line.slice(marker + 3).trim();
		if (activity) return activity;
	}
	return firstLine(text);
}

export function formatDelegateProgress(text: string): string {
	const line = sanitizeLine(text);
	const marker = line.indexOf("): ");
	if (marker >= 0) {
		const activity = line.slice(marker + 3).trim();
		const open = line.indexOf("(");
		if (activity && open >= 0) return `${line.slice(open + 1, marker)}: ${activity}`;
		if (activity) return activity;
	}
	return firstLine(text);
}