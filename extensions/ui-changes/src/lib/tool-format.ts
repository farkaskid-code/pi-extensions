/** Pure formatting helpers for tool labels, headers, statuses, and output previews. */

import { basename } from "node:path";
import type { AgentToolResult, ToolExecutionStartEvent } from "@earendil-works/pi-coding-agent";
import { formatDuration } from "./metrics.ts";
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
	let detail = "";
	if ((name === "bash" || name === "powershell") && command) detail = command;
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

/** One-line summary of tool args for unknown tools: path, command, pattern, or key list. */
export function summarizeArgs(args: ToolArgs | undefined): string {
	if (!args || typeof args !== "object") return "";
	const path = argString(args, "path", "file_path");
	if (path) return shortPath(path);
	const command = argString(args, "command");
	if (command) return truncatePlain(command, 80);
	const pattern = argString(args, "pattern");
	if (pattern) return truncatePlain(pattern, 80);
	const keys = Object.keys(args).filter((key) => args[key] != null);
	return keys.length > 0 ? truncatePlain(keys.slice(0, 3).join(", "), 80) : "";
}