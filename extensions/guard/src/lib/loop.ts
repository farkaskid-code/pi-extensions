/**
 * Pure stuck-loop detector for tool results.
 *
 * Tracks repeated tool failure patterns within a single agent run and emits a
 * concise steering nudge (never a hard block) when the model gets caught in a
 * retry loop:
 *
 * 1. `bash_repeat_fail`: the same normalized bash command fails N times without
 *    succeeding in between (catches both consecutive retries and `edit -> same
 *    failing test` cycles).
 * 2. `same_error_repeat`: different bash commands fail with the same normalized
 *    error fingerprint N times within the recent sliding window.
 * 3. `edit_repeat_fail`: `edit` or `write` fails N times on the same file path
 *    (e.g., repeated `oldText` mismatch).
 * 4. `read_repeat`: the exact same `(path, offset, limit)` range is read N
 *    times in a row with no other tool result in between.
 */

import {
	LOOP_ERROR_WINDOW,
	LOOP_FAIL_THRESHOLD,
	LOOP_FINGERPRINT_CHARS,
	LOOP_MAX_TRACKED_KEYS,
	LOOP_MIN_FINGERPRINT_CHARS,
	LOOP_READ_THRESHOLD,
	LOOP_REPEAT_EVERY,
} from "./limits.ts";

// CSI and OSC ANSI escape sequences.
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

const SIGNAL_RE =
	/(?:^|\b)(?:error|err!|fail(?:ed|ure)?|exception|fatal|panic|traceback|assertionerror|typeerror|referenceerror|syntaxerror|rangeerror|segfault|enoent|eacces|eaddrinuse|oom|killed|non-zero)(?:\b|$)|^\s*[✗×✘]|error\s+TS\d+|exit(?:ed\s+with)?\s+code\s+[1-9]\d*/i;

// Exclude benign zero-count summaries like "0 errors", "0 failed", "0 failures".
const ZERO_SUMMARY_RE = /\b0\s+(?:errors?|failed|failures?)\b/i;

function stripAnsi(s: string): string {
	return s.replace(ANSI_RE, "");
}

function isSignalLine(line: string): boolean {
	const plain = stripAnsi(line).trim();
	if (!plain) return false;
	if (!SIGNAL_RE.test(plain)) return false;
	// Ignore lines whose only match is a zero-count summary ("0 errors, 0 failed").
	if (ZERO_SUMMARY_RE.test(plain) && !SIGNAL_RE.test(plain.replace(ZERO_SUMMARY_RE, ""))) {
		return false;
	}
	return true;
}

export interface ToolOutcome {
	toolName: string;
	input: Record<string, unknown>;
	text: string;
	isError: boolean;
}

export type LoopAlertKind =
	| "bash_repeat_fail"
	| "same_error_repeat"
	| "edit_repeat_fail"
	| "read_repeat";

export interface LoopAlert {
	kind: LoopAlertKind;
	count: number;
	reason: string;
	nudge: string;
}

export interface LoopOptions {
	failThreshold?: number;
	readThreshold?: number;
	repeatEvery?: number;
	errorWindow?: number;
}

const GENERIC_EXIT_RE = /^(?:command\s+)?exited\s+with\s+(?:exit\s+)?code\s+\d+\.?$/i;
const GUARD_LINE_RE = /^\[guard:.*\]$/;
const TEMP_PATH_RE = /\/tmp\/[A-Za-z0-9._/-]+/g;
const TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g;
const DURATION_MS_RE = /\b\d+(?:\.\d+)?\s*(?:ms|s)\b/g;
const LINE_COL_RE = /\b\d+:\d+(?::\d+)?\b/g;
const PAREN_LOC_RE = /\(\d+,\s*\d+\)/g;
const LINE_REF_RE = /\bline\s+\d+(?:,\s*column\s+\d+)?\b/gi;
const HEX_ADDR_RE = /\b0x[0-9a-fA-F]+\b/g;
const PID_RE = /\bpid[:\s]+\d+\b/gi;
const PORT_RE = /\bport[:\s]+\d+\b/gi;

/** Collapse whitespace so minor formatting changes map to the same command key. */
export function normalizeCommand(cmd: string): string {
	return cmd.trim().replace(/\s+/g, " ");
}

/** Normalize a file path key lightly (trim + strip leading `./`). */
export function normalizePath(path: unknown): string {
	return String(path ?? "")
		.trim()
		.replace(/^\.\//, "");
}

/**
 * Derive a stable, noise-tolerant error fingerprint from bash output, or null
 * when the output has no distinctive error text (e.g. bare exit-code notice).
 */
export function errorFingerprint(text: string): string | null {
	const lines = stripAnsi(text)
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !GUARD_LINE_RE.test(l) && !GENERIC_EXIT_RE.test(l));

	if (lines.length === 0) return null;

	// Prefer distinctive error/signal lines; fall back to the last 2 non-empty lines.
	const signalLines = lines.filter(isSignalLine);
	const chosen = (signalLines.length > 0 ? signalLines.slice(0, 2) : lines.slice(-2)).join(" | ");

	const normalized = chosen
		.replace(TEMP_PATH_RE, "<tmp>")
		.replace(TIMESTAMP_RE, "<ts>")
		.replace(DURATION_MS_RE, "<dur>")
		.replace(LINE_COL_RE, "<loc>")
		.replace(PAREN_LOC_RE, "<loc>")
		.replace(LINE_REF_RE, "<loc>")
		.replace(HEX_ADDR_RE, "<hex>")
		.replace(PID_RE, "<pid>")
		.replace(PORT_RE, "<port>")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, LOOP_FINGERPRINT_CHARS);

	if (normalized.length < LOOP_MIN_FINGERPRINT_CHARS) return null;
	return normalized;
}

function shouldAlert(count: number, threshold: number, repeatEvery: number): boolean {
	if (count < threshold) return false;
	return (count - threshold) % repeatEvery === 0;
}

function shortCmd(cmd: string, max = 80): string {
	return cmd.length > max ? `${cmd.slice(0, max)}…` : cmd;
}

function buildNudge(reason: string, advice: string): string {
	return `[guard: stuck-loop detected — ${reason}. ${advice}]`;
}

function bump(map: Map<string, number>, key: string): number {
	const count = (map.get(key) ?? 0) + 1;
	map.set(key, count);
	if (map.size > LOOP_MAX_TRACKED_KEYS) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	return count;
}

export class LoopTracker {
	private readonly failThreshold: number;
	private readonly readThreshold: number;
	private readonly repeatEvery: number;
	private readonly errorWindow: number;

	private readonly bashFailCounts = new Map<string, number>();
	private readonly editFailCounts = new Map<string, number>();
	private readonly readCounts = new Map<string, number>();
	private readonly recentErrors: Array<{ cmd: string; fp: string | null }> = [];

	constructor(opts?: LoopOptions) {
		this.failThreshold = opts?.failThreshold ?? LOOP_FAIL_THRESHOLD;
		this.readThreshold = opts?.readThreshold ?? LOOP_READ_THRESHOLD;
		this.repeatEvery = opts?.repeatEvery ?? LOOP_REPEAT_EVERY;
		this.errorWindow = opts?.errorWindow ?? LOOP_ERROR_WINDOW;
	}

	reset(): void {
		this.bashFailCounts.clear();
		this.editFailCounts.clear();
		this.readCounts.clear();
		this.recentErrors.length = 0;
	}

	private countFingerprint(fp: string): number {
		let count = 0;
		for (const item of this.recentErrors) {
			if (item.fp === fp) count++;
		}
		return count;
	}

	private pushRecentError(cmd: string, fp: string | null): number {
		this.recentErrors.push({ cmd, fp });
		while (this.recentErrors.length > this.errorWindow) {
			this.recentErrors.shift();
		}
		return fp ? this.countFingerprint(fp) : 0;
	}

	private clearErrorsForCommand(cmd: string): void {
		for (let i = this.recentErrors.length - 1; i >= 0; i--) {
			if (this.recentErrors[i].cmd === cmd) this.recentErrors.splice(i, 1);
		}
	}

	record(outcome: ToolOutcome): LoopAlert | null {
		const { toolName, input, text, isError } = outcome;

		// Reads only count as a loop when they repeat without other work in between.
		if (toolName !== "read" || isError) {
			this.readCounts.clear();
		}

		if (toolName === "bash") {
			const cmd = normalizeCommand(String(input.command ?? ""));
			if (!cmd) return null;

			if (!isError) {
				this.bashFailCounts.delete(cmd);
				this.clearErrorsForCommand(cmd);
				return null;
			}

			const cmdCount = bump(this.bashFailCounts, cmd);
			const fp = errorFingerprint(text);
			const windowCount = this.pushRecentError(cmd, fp);

			// Emit at most one alert per tool result; prefer the more specific command repeat.
			if (shouldAlert(cmdCount, this.failThreshold, this.repeatEvery)) {
				const reason = `bash command "${shortCmd(cmd)}" failed ${cmdCount} times without succeeding`;
				const hint = fp ? ` Last error: "${shortCmd(fp, 120)}".` : "";
				return {
					kind: "bash_repeat_fail",
					count: cmdCount,
					reason,
					nudge: buildNudge(
						reason,
						`Stop retrying the same command: re-read the exact error and relevant source lines, verify your assumptions, and try a different hypothesis.${hint}`,
					),
				};
			}

			if (fp && shouldAlert(windowCount, this.failThreshold, this.repeatEvery)) {
				const reason = `same bash error repeated ${windowCount} times in recent calls`;
				return {
					kind: "same_error_repeat",
					count: windowCount,
					reason,
					nudge: buildNudge(
						reason,
						`Tweaking the command is hitting the same failure ("${shortCmd(fp, 120)}"). Inspect the root cause before running another attempt.`,
					),
				};
			}

			return null;
		}

		if (toolName === "edit" || toolName === "write") {
			const path = normalizePath(input.path);
			if (!path) return null;

			if (!isError) {
				this.editFailCounts.delete(path);
				return null;
			}

			const count = bump(this.editFailCounts, path);
			if (shouldAlert(count, this.failThreshold, this.repeatEvery)) {
				const reason = `${toolName} on "${path}" failed ${count} times`;
				return {
					kind: "edit_repeat_fail",
					count,
					reason,
					nudge: buildNudge(
						reason,
						`The target text is likely stale or mismatched. Re-read "${path}" with \`read\` before attempting another edit.`,
					),
				};
			}
			return null;
		}

		if (toolName === "read") {
			if (isError) return null;
			const path = normalizePath(input.path);
			if (!path) return null;
			const key = JSON.stringify([path, input.offset ?? null, input.limit ?? null]);
			const count = bump(this.readCounts, key);
			if (shouldAlert(count, this.readThreshold, this.repeatEvery)) {
				const range =
					input.offset !== undefined || input.limit !== undefined
						? ` (offset=${input.offset ?? 1}, limit=${input.limit ?? "all"})`
						: "";
				const reason = `read "${path}"${range} repeated ${count} times in a row`;
				return {
					kind: "read_repeat",
					count,
					reason,
					nudge: buildNudge(
						reason,
						`You already have "${path}"${range} in context — act on what you read or inspect a different file/range.`,
					),
				};
			}
			return null;
		}

		return null;
	}
}
