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
 *    times with no intervening edit/write to that file.
 */

import {
	LOOP_ERROR_WINDOW,
	LOOP_FAIL_THRESHOLD,
	LOOP_FINGERPRINT_CHARS,
	LOOP_MIN_FINGERPRINT_CHARS,
	LOOP_READ_THRESHOLD,
	LOOP_REPEAT_EVERY,
} from "./limits.ts";
import { isSignalLine, stripAnsi } from "./output.ts";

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

export class LoopTracker {
	private readonly failThreshold: number;
	private readonly readThreshold: number;
	private readonly repeatEvery: number;
	private readonly errorWindow: number;

	private readonly bashFailCounts = new Map<string, number>();
	private readonly editFailCounts = new Map<string, number>();
	private readonly readCounts = new Map<string, number>();
	private readonly readKeyToPath = new Map<string, string>();
	private readonly recentErrors: Array<{ cmd: string; fp: string | null }> = [];
	private readonly errorStreak = new Map<string, number>();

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
		this.readKeyToPath.clear();
		this.recentErrors.length = 0;
		this.errorStreak.clear();
	}

	private clearReadsForPath(path: string): void {
		for (const [key, p] of this.readKeyToPath) {
			if (p === path) {
				this.readKeyToPath.delete(key);
				this.readCounts.delete(key);
			}
		}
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
		const affected = new Set<string>();
		for (let i = this.recentErrors.length - 1; i >= 0; i--) {
			const entry = this.recentErrors[i];
			if (entry.cmd === cmd) {
				if (entry.fp) affected.add(entry.fp);
				this.recentErrors.splice(i, 1);
			}
		}
		for (const fp of affected) {
			if (this.countFingerprint(fp) < this.failThreshold) {
				this.errorStreak.delete(fp);
			}
		}
	}

	record(outcome: ToolOutcome): LoopAlert | null {
		const { toolName, input, text, isError } = outcome;

		if (toolName === "bash") {
			const cmd = normalizeCommand(String(input.command ?? ""));
			if (!cmd) return null;

			if (!isError) {
				this.bashFailCounts.delete(cmd);
				this.clearErrorsForCommand(cmd);
				return null;
			}

			const cmdCount = (this.bashFailCounts.get(cmd) ?? 0) + 1;
			this.bashFailCounts.set(cmd, cmdCount);

			const fp = errorFingerprint(text);
			const windowCount = this.pushRecentError(cmd, fp);
			let fpStreak = 0;
			if (fp && windowCount >= this.failThreshold) {
				fpStreak = (this.errorStreak.get(fp) ?? this.failThreshold - 1) + 1;
				this.errorStreak.set(fp, fpStreak);
			}

			// Emit at most one alert per tool result; prefer the more specific command repeat.
			if (shouldAlert(cmdCount, this.failThreshold, this.repeatEvery)) {
				const reason = `bash command "${shortCmd(cmd)}" failed ${cmdCount} times without succeeding`;
				return {
					kind: "bash_repeat_fail",
					count: cmdCount,
					reason,
					nudge: buildNudge(
						reason,
						"Stop retrying the same command: re-read the exact error and relevant source lines, verify your assumptions, and try a different hypothesis.",
					),
				};
			}

			if (fp && fpStreak > 0 && shouldAlert(fpStreak, this.failThreshold, this.repeatEvery)) {
				const reason = `same bash error repeated ${windowCount} times in recent calls`;
				return {
					kind: "same_error_repeat",
					count: windowCount,
					reason,
					nudge: buildNudge(
						reason,
						"Tweaking the command is hitting the same failure: inspect the root cause before running another attempt.",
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
				this.clearReadsForPath(path);
				return null;
			}

			const count = (this.editFailCounts.get(path) ?? 0) + 1;
			this.editFailCounts.set(path, count);
			if (shouldAlert(count, this.failThreshold, this.repeatEvery)) {
				const reason = `${toolName} on "${path}" failed ${count} times`;
				return {
					kind: "edit_repeat_fail",
					count,
					reason,
					nudge: buildNudge(
						reason,
						"Re-read the exact target lines with `read` before attempting another edit.",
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
			const count = (this.readCounts.get(key) ?? 0) + 1;
			this.readCounts.set(key, count);
			this.readKeyToPath.set(key, path);
			if (shouldAlert(count, this.readThreshold, this.repeatEvery)) {
				const range =
					input.offset !== undefined || input.limit !== undefined
						? ` (offset=${input.offset ?? 1}, limit=${input.limit ?? "all"})`
						: "";
				const reason = `read "${path}"${range} repeated ${count} times with no edit in between`;
				return {
					kind: "read_repeat",
					count,
					reason,
					nudge: buildNudge(
						reason,
						"You already have these lines in context — act on what you read or inspect a different file/range.",
					),
				};
			}
			return null;
		}

		return null;
	}
}
