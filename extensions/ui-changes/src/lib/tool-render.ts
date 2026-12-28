/** Compact tool renderers: header, right-aligned status, and dim output preview per tool. */

import type {
	AppKeybinding,
	Theme,
	ToolRenderers,
	ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Container, type Component } from "@earendil-works/pi-tui";
import { CompactCommand, CompactOutput, CompactRow } from "../components/compact-row.ts";
import {
	argString,
	bashExitCode,
	countDiff,
	countLines,
	diffFromDetails,
	firstLine,
	formatDelegateBrief,
	formatDelegateProgress,
	formatDelegateStats,
	formatRunHeader,
	formatReadRange,
	formatToolTime,
	getText,
	parseDelegateDetails,
	parseRunDetails,
	replaceTabs,
	shortPath,
	stripBashStatus,
	stripDelegateMeta,
	stripRunHeader,
	summarizeArgs,
	touchedFilesFromText,
	runStatus,
	totalLines,
	type ToolArgs,
	type ToolResult,
} from "./tool-format.ts";
import { previewLines } from "./tool-preview.ts";
import { sanitizeLine, stripAnsi, truncatePlain } from "./text.ts";

export interface CompactToolContext {
	args: unknown;
	cwd: string;
	expanded: boolean;
	isPartial: boolean;
	isError: boolean;
	durationMs: number | undefined;
	outputPad: number;
	state: Record<string, unknown>;
	lastComponent: Component | undefined;
	invalidate: () => void;
	keyHint: (id: AppKeybinding, description: string) => string;
}

export interface CompactToolState {
	header?: CompactRow;
	/** Last rendered row, reused while the result, args, options, and theme are unchanged. */
	cache?: {
		content: unknown;
		details: unknown;
		args: unknown;
		expanded: boolean;
		isPartial: boolean;
		isError: boolean;
		theme: Theme;
		durationMs: number | undefined;
		outputPad: number;
		status: string;
		component: Component;
	};
}

export function buildToolHeader(toolName: string, args: ToolArgs | undefined, theme: Theme, indent: string): string {
	switch (toolName) {
		case "bash":
		case "powershell": {
			const prompt = toolName === "powershell" ? "PS>" : "$";
			const command = argString(args, "command");
			// CompactRow truncates to the width it is given, so a fixed cap here would only
			// leave a gap between the command and the right-aligned status on wide terminals.
			return (
				indent +
				theme.fg("mdCode", `${prompt} `) +
				theme.fg("mdCode", command ? sanitizeLine(command) : "…")
			);
		}
		case "read": {
			const path = shortPath(argString(args, "file_path", "path"));
			const range = formatReadRange(args?.offset, args?.limit);
			return (
				indent +
				theme.fg("mdCode", "read ") +
				theme.fg("dim", path || "…") +
				(range ? theme.fg("dim", range) : "")
			);
		}
		case "edit": {
			const path = shortPath(argString(args, "file_path", "path"));
			return indent + theme.fg("mdCode", "edit ") + theme.fg("dim", path || "…");
		}
		case "write": {
			const path = shortPath(argString(args, "file_path", "path"));
			return indent + theme.fg("mdCode", "write ") + theme.fg("dim", path || "…");
		}
		case "grep": {
			const pattern = argString(args, "pattern");
			const path = shortPath(argString(args, "path"));
			return (
				indent +
				theme.fg("mdCode", "grep ") +
				theme.fg("dim", pattern ? `"${truncatePlain(pattern, 80)}"` : "…") +
				(path ? theme.fg("dim", ` ${path}`) : "")
			);
		}
		case "find": {
			const pattern = argString(args, "pattern");
			const path = shortPath(argString(args, "path"));
			return (
				indent +
				theme.fg("mdCode", "find ") +
				theme.fg("dim", pattern ? `"${truncatePlain(pattern, 80)}"` : "…") +
				(path ? theme.fg("dim", ` ${path}`) : "")
			);
		}
		case "ls": {
			const path = shortPath(argString(args, "path"));
			return indent + theme.fg("mdCode", "ls ") + theme.fg("dim", path || ".");
		}
		case "delegate": {
			return (
				indent +
				theme.fg("mdCode", "delegate ") +
				theme.fg("dim", firstLine(argString(args, "task")) || "…")
			);
		}
		case "collect":
		case "reply":
		case "stop":
		case "ask":
		case "ask_user":
		case "list":
			return indent + theme.fg("mdCode", formatRunHeader(toolName, args));
		case "lsp": {
			const action = argString(args, "action");
			const path = shortPath(argString(args, "path"));
			const symbol = argString(args, "symbol");
			return (
				indent +
				theme.fg("mdCode", "lsp ") +
				theme.fg("dim", [action || "…", path, symbol].filter(Boolean).join(" · "))
			);
		}
		default: {
			const summary = summarizeArgs(args);
			return indent + theme.fg("mdCode", toolName) + (summary ? theme.fg("dim", ` ${summary}`) : "");
		}
	}
}

const ORCHESTRATOR_TOOL_NAMES = new Set(["collect", "reply", "list", "stop", "ask", "ask_user"]);

function runStatusText(toolName: string, result: ToolResult, options: ToolRenderResultOptions, theme: Theme, context: CompactToolContext): string | undefined {
	const run = parseRunDetails(result.details);
	if (!run) return undefined;
	const status = runStatus(toolName, run, context.durationMs, options.isPartial);
	switch (status.kind) {
		case "error": return theme.fg("error", status.label);
		case "warning": return theme.fg("warning", status.label);
		case "dim": return theme.fg("dim", status.label);
		case "success": return theme.fg("success", status.label);
	}
}

export function buildToolStatus(
	toolName: string,
	result: ToolResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: CompactToolContext,
	text = getText(result),
): string {
	// Orchestrator `delegate` carries {runId, status}, unlike the delegate extension's stats;
	// render it with the orchestrator status mapping, not the delegate one.
	if (toolName === "delegate" && parseRunDetails(result.details)?.runId !== undefined) {
		return runStatusText(toolName, result, options, theme, context) ?? theme.fg("dim", "…");
	}
	if (ORCHESTRATOR_TOOL_NAMES.has(toolName)) {
		const orchestrator = runStatusText(toolName, result, options, theme, context);
		if (orchestrator) return orchestrator;
	}
	if (toolName === "delegate") {
		const details = parseDelegateDetails(result.details);
		const tools =
			details?.toolCalls && details.toolCalls > 0
				? `${details.toolCalls} ${details.toolCalls === 1 ? "tool" : "tools"}`
				: "";
		const elapsed = formatToolTime(context.durationMs ?? details?.elapsedMs);
		const durationText = elapsed ? theme.fg("dim", elapsed) : "";
		if (options.isPartial) {
			if (details?.status === "queued") return theme.fg("dim", "queued");
			const live = [tools, elapsed].filter(Boolean).join(" · ");
			return theme.fg("dim", live || "…");
		}
		const status = details?.status;
		if (status === "error" || status === "timeout") {
			return theme.fg("error", status) + (durationText ? " " + durationText : "");
		}
		if (status === "offline" || status === "aborted" || status === "depth_limit") {
			return theme.fg("warning", status) + (durationText ? " " + durationText : "");
		}
		const parts = [tools, elapsed].filter(Boolean).join(" · ");
		return theme.fg("success", "✓") + (parts ? " " + theme.fg("dim", parts) : "");
	}
	if (options.isPartial) return theme.fg("dim", "…");
	const duration = formatToolTime(context.durationMs);
	const durationText = duration ? theme.fg("dim", duration) : "";

	if (context.isError) {
		const exit = toolName === "bash" || toolName === "powershell" ? bashExitCode(text) : null;
		const label = exit != null ? `exit ${exit}` : "error";
		return theme.fg("error", label) + (durationText ? theme.fg("dim", " · ") + durationText : "");
	}

	switch (toolName) {
		case "bash":
		case "powershell":
			return theme.fg("success", "✓") + (durationText ? " " + durationText : "");
		case "read": {
			if (Array.isArray(result.content) && result.content.some((item) => item.type === "image")) {
				return theme.fg("dim", "image");
			}
			const lines = totalLines(text);
			return theme.fg("dim", lines > 0 ? `${lines} lines` : "read");
		}
		case "edit": {
			const { added, removed } = countDiff(diffFromDetails(result.details));
			if (added === 0 && removed === 0) return theme.fg("dim", "applied");
			const parts: string[] = [];
			if (added > 0) parts.push(theme.fg("toolDiffAdded", `+${added}`));
			if (removed > 0) parts.push(theme.fg("toolDiffRemoved", `−${removed}`));
			return parts.join(" ");
		}
		case "write": {
			const lines = totalLines(argString(context.args, "content"));
			return theme.fg("dim", lines > 0 ? `${lines} lines` : "written");
		}
		case "grep": {
			if (/^No matches found/i.test(text.trim())) return theme.fg("dim", "no matches");
			const matches = countLines(text);
			return theme.fg("dim", matches > 0 ? `${matches} matches` : "no matches");
		}
		case "find": {
			if (/^No files found/i.test(text.trim())) return theme.fg("dim", "no files");
			const files = countLines(text);
			return theme.fg("dim", files > 0 ? `${files} files` : "no files");
		}
		case "ls": {
			if (/^\(empty directory\)/i.test(text.trim())) return theme.fg("dim", "empty");
			const entries = countLines(text);
			return theme.fg("dim", entries > 0 ? `${entries} entries` : "empty");
		}
		default:
			return theme.fg("success", "✓") + (durationText ? " " + durationText : "");
	}
}

export function buildToolOutput(
	toolName: string,
	result: ToolResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: CompactToolContext,
	indent: number,
	text: string,
	reserve: number,
): Component {
	const expandHint = context.keyHint("app.tools.expand", "to expand");
	const rawLines = text.split("\n");
	// All content stays in toolOutput; segment markers (dim) provide the visual structure.
	const styleOutput = (line: string) =>
		theme.fg("toolOutput", replaceTabs(line).replace(/\s+$/, ""));
	const segmentMarker = (name: string) => theme.fg("dim", `── ${name} ──`);
	// Output and expanded commands stop where the header's label stops, so the block reads as one column.
	const output = (lines: string[]) =>
		new CompactOutput(theme, lines, indent, reserve, options.expanded);
	const commandLine = (prompt: string, cmd: string) =>
		new CompactCommand(theme, prompt, cmd, indent, reserve);

	if (context.isError) {
		const isShell = toolName === "bash" || toolName === "powershell";
		const errorText = isShell ? stripBashStatus(text) : text;
		const errorLines = errorText.split("\n");
		if (options.expanded) {
			const preview = previewLines(
				theme,
				errorLines,
				true,
				expandHint,
				"start",
				(line) => theme.fg("error", replaceTabs(line).replace(/\s+$/, "")),
			);
			if (isShell) {
				const command = stripAnsi(argString(context.args, "command"));
				if (command) {
					const prompt = toolName === "powershell" ? "PS>" : "$";
					const container = new Container();
					container.addChild(commandLine(prompt, command));
					container.addChild(output([segmentMarker("output")]));
					container.addChild(output(preview));
					return container;
				}
			}
			return output(preview);
		}
		const first = firstLine(errorText) || firstLine(text);
		return output(first ? [theme.fg("error", first)] : []);
	}

	switch (toolName) {
		case "bash":
		case "powershell": {
			const outputLines = stripBashStatus(text).split("\n");
			const preview = previewLines(
				theme,
				outputLines,
				options.expanded,
				expandHint,
				"end",
				(line) => styleOutput(line),
			);
			if (options.expanded) {
				const command = stripAnsi(argString(context.args, "command"));
				if (command) {
					const prompt = toolName === "powershell" ? "PS>" : "$";
					const container = new Container();
					container.addChild(commandLine(prompt, command));
					container.addChild(output([segmentMarker("output")]));
					container.addChild(output(preview));
					return container;
				}
			}
			return output(preview);
		}
		case "read": {
			if (!options.expanded) return output([]);
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "edit": {
			const diff = stripAnsi(diffFromDetails(result.details));
			const diffLines = diff.split("\n");
			const visible = options.expanded
				? diffLines
				: diffLines.filter(
						(line) =>
							(line.startsWith("+") && !line.startsWith("+++")) ||
							(line.startsWith("-") && !line.startsWith("---")),
					);
			return output(
				previewLines(theme, visible, options.expanded, expandHint, "start", (line) => {
					const clean = replaceTabs(line).replace(/\s+$/, "");
					if (clean.startsWith("+") && !clean.startsWith("+++")) {
						return theme.fg("toolDiffAdded", clean);
					}
					if (clean.startsWith("-") && !clean.startsWith("---")) {
						return theme.fg("toolDiffRemoved", clean);
					}
					return theme.fg("toolDiffContext", clean);
				}),
			);
		}
		case "write": {
			const content = stripAnsi(argString(context.args, "content"));
			const contentLines = content.split("\n");
			return output(
				previewLines(theme, contentLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "grep": {
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "find":
		case "ls": {
			if (!options.expanded) return output([]);
			return output(
				previewLines(theme, rawLines, options.expanded, expandHint, "start", (line) =>
					styleOutput(line),
				),
			);
		}
		case "delegate": {
			const details = parseDelegateDetails(result.details);
			// Orchestrator delegate results carry touched files only in the text, not in details.
			const touchedFiles = details?.touchedFiles.length ? details.touchedFiles : touchedFilesFromText(text);
			const touched = touchedFiles.length ? ["touched: " + touchedFiles.join(", ")] : [];

			if (!options.expanded) {
				if (options.isPartial) {
					const progress = formatDelegateProgress(text);
					const liveLines = progress ? [theme.fg("dim", progress)] : [];
					if (touched.length > 0) liveLines.push(theme.fg("muted", touched[0]));
					return output(liveLines);
				}
				const bodyLines = stripDelegateMeta(text);
				const lines = [...touched, ...(bodyLines.length > 0 ? bodyLines : rawLines)];
				return output(
					previewLines(theme, lines, false, expandHint, "start", (line) =>
						line.startsWith("touched: ") ? theme.fg("dim", line) : styleOutput(line),
					),
				);
			}

			// Expanded (works both while running and once finished): use full width (reserve = 0)
			// so long tasks and summaries aren't squeezed into a narrow column.
			const expandedLines: string[] = [];
			for (const line of formatDelegateBrief(context.args as ToolArgs | undefined, details)) {
				const label = /^(worker|task|files|verify|thinking):/.exec(line);
				expandedLines.push(
					label
						? theme.fg("dim", label[0]) + styleOutput(line.slice(label[0].length))
						: styleOutput(line),
				);
			}
			if (options.isPartial) {
				const progress = formatDelegateProgress(text);
				const stats = formatDelegateStats(details);
				if (progress || stats || touched.length > 0) {
					if (expandedLines.length > 0) expandedLines.push(segmentMarker("now"));
					if (progress) expandedLines.push(theme.fg("dim", "now:") + " " + styleOutput(progress));
					if (stats) expandedLines.push(theme.fg("dim", stats));
					for (const line of touched) expandedLines.push(theme.fg("dim", line));
				}
				return new CompactOutput(theme, expandedLines, indent, 0, true);
			}

			const stats = formatDelegateStats(details);
			const bodyLines = stripDelegateMeta(text);
			const resultLines = [...touched, ...(bodyLines.length > 0 ? bodyLines : rawLines)];
			const styledResult = previewLines(theme, resultLines, true, expandHint, "start", (line) =>
				line.startsWith("touched: ") ? theme.fg("dim", line) : styleOutput(line),
			);
			if (expandedLines.length > 0 && styledResult.length > 0) expandedLines.push(segmentMarker("result"));
			expandedLines.push(...styledResult);
			if (stats && expandedLines.length > 0) expandedLines.push(segmentMarker("stats"));
			if (stats) expandedLines.push(theme.fg("dim", stats));
			return new CompactOutput(theme, expandedLines, indent, 0, true);
		}
		default: {
			const isOrchestrator = ORCHESTRATOR_TOOL_NAMES.has(toolName);
			const lines = isOrchestrator ? stripRunHeader(rawLines) : rawLines;
			const stats = options.expanded && isOrchestrator ? formatDelegateStats(parseRunDetails(result.details)) : undefined;
			const body = stats ? [...lines, stats] : lines;
			return output(
				previewLines(theme, body, options.expanded, expandHint, "start", (line, index) =>
					stats && index === body.length - 1 ? theme.fg("dim", line) : styleOutput(line),
				),
			);
		}
	}
}

/** Renderers for one tool: compact header row, status, and dim output preview. */
export function createCompactRenderers(toolName: string): ToolRenderers {
	return {
		renderShell: "self",
		renderCall(args, theme, context) {
			const indent = " ".repeat(Math.max(0, context.outputPad));
			const state = context.state as CompactToolState;
			const previous = context.lastComponent;
			const header = previous instanceof CompactRow ? previous : new CompactRow();
			header.setLeft(buildToolHeader(toolName, args as ToolArgs, theme, indent));
			state.header = header;
			return header;
		},
		renderResult(result, options, theme, context) {
			const indent = Math.max(0, context.outputPad);
			const state = context.state as CompactToolState;
			const setBashHeader = () => {
				// While expanded, the full command is rendered in the output body, so the header
				// falls back to the tool name to avoid showing the command twice.
				if (toolName !== "bash" && toolName !== "powershell") {
					// Same reasoning for delegate: the expanded body shows the full task brief,
					// so the header falls back to the tool name.
					if (toolName !== "delegate") return;
					const task = firstLine(argString(context.args, "task"));
					state.header?.setLeft(
						options.expanded
							? " ".repeat(indent) + theme.fg("mdCode", "delegate")
							: " ".repeat(indent) +
									theme.fg("mdCode", "delegate ") +
									theme.fg("dim", task || "…"),
					);
					return;
				}
				const command = argString(context.args, "command");
				const prompt = toolName === "powershell" ? "PS>" : "$";
				state.header?.setLeft(
					options.expanded
						? " ".repeat(indent) + theme.fg("mdCode", toolName)
						: " ".repeat(indent) +
							theme.fg("mdCode", `${prompt} `) +
							theme.fg("mdCode", command ? sanitizeLine(command) : "…"),
				);
			};

			// pi passes a fresh `{ content, details }` wrapper each call, so compare the
			// underlying references. They are stable across expand, resize, and theme changes.
			const cached = state.cache;
			if (
				cached &&
				cached.content === result.content &&
				cached.details === result.details &&
				cached.args === context.args &&
				cached.expanded === options.expanded &&
				cached.isPartial === options.isPartial &&
				cached.isError === context.isError &&
				cached.theme === theme &&
				cached.durationMs === context.durationMs &&
				cached.outputPad === context.outputPad
			) {
				state.header?.setRight(cached.status);
				setBashHeader();
				return cached.component;
			}

			const text = getText(result);
			const status = buildToolStatus(toolName, result, options, theme, context, text);
			state.header?.setRight(status);
			setBashHeader();
			// Expanded bodies use the full terminal width (reserve 0); collapsed previews align under the header's label.
			const reserve = options.expanded ? 0 : (state.header?.rightWidth() ?? 0);
			const component = buildToolOutput(toolName, result, options, theme, context, indent, text, reserve);
			state.cache = {
				content: result.content,
				details: result.details,
				args: context.args,
				expanded: options.expanded,
				isPartial: options.isPartial,
				isError: context.isError,
				theme,
				durationMs: context.durationMs,
				outputPad: context.outputPad,
				status,
				component,
			};
			return component;
		},
	};
}