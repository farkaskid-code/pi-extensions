/**
 * Pure bash tool-result output compaction.
 *
 * Keeps head + tail + high-signal error/failure lines from the omitted middle
 * so noisy test logs, search dumps, and minified blobs do not bloat LLM
 * context or stall local prefill. Full output is saved to a temp file by the
 * wiring layer and linked in the compaction footer.
 */

import {
	OUTPUT_CHAR_HEAD,
	OUTPUT_CHAR_TAIL,
	OUTPUT_HEAD_LINES,
	OUTPUT_MAX_CHARS,
	OUTPUT_MAX_LINE_CHARS,
	OUTPUT_MAX_LINES,
	OUTPUT_MAX_SIGNAL_LINES,
	OUTPUT_TAIL_LINES,
} from "./limits.ts";

export interface CompactOptions {
	maxChars?: number;
	maxLines?: number;
	headLines?: number;
	tailLines?: number;
	maxSignalLines?: number;
	maxLineChars?: number;
	charHead?: number;
	charTail?: number;
}

export interface CompactResult {
	compacted: boolean;
	text: string;
	omittedLines: number;
	omittedChars: number;
	signalLines: number;
}

// CSI and OSC ANSI escape sequences.
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

const SIGNAL_RE =
	/(?:^|\b)(?:error|err!|fail(?:ed|ure)?|exception|fatal|panic|traceback|assertionerror|typeerror|referenceerror|syntaxerror|rangeerror|segfault|enoent|eacces|eaddrinuse|oom|killed|non-zero)(?:\b|$)|^\s*[✗×✘]|error\s+TS\d+|exit(?:ed\s+with)?\s+code\s+[1-9]\d*/i;

// Exclude benign zero-count summaries like "0 errors", "0 failed", "0 failures".
const ZERO_SUMMARY_RE = /\b0\s+(?:errors?|failed|failures?)\b/i;

export function stripAnsi(s: string): string {
	return s.replace(ANSI_RE, "");
}

export function isSignalLine(line: string): boolean {
	const plain = stripAnsi(line).trim();
	if (!plain) return false;
	if (!SIGNAL_RE.test(plain)) return false;
	// Ignore lines whose only match is a zero-count summary ("0 errors, 0 failed").
	if (ZERO_SUMMARY_RE.test(plain) && !SIGNAL_RE.test(plain.replace(ZERO_SUMMARY_RE, ""))) {
		return false;
	}
	return true;
}

export function clipLine(line: string, maxChars: number): string {
	if (line.length <= maxChars) return line;
	const omitted = line.length - maxChars;
	return `${line.slice(0, maxChars)}… [clipped ${omitted} chars]`;
}

export function formatBytes(chars: number): string {
	if (chars < 1024) return `${chars} B`;
	return `${(chars / 1024).toFixed(1)} KB`;
}

function resolveOpts(opts?: CompactOptions) {
	return {
		maxChars: opts?.maxChars ?? OUTPUT_MAX_CHARS,
		maxLines: opts?.maxLines ?? OUTPUT_MAX_LINES,
		headLines: opts?.headLines ?? OUTPUT_HEAD_LINES,
		tailLines: opts?.tailLines ?? OUTPUT_TAIL_LINES,
		maxSignalLines: opts?.maxSignalLines ?? OUTPUT_MAX_SIGNAL_LINES,
		maxLineChars: opts?.maxLineChars ?? OUTPUT_MAX_LINE_CHARS,
		charHead: opts?.charHead ?? OUTPUT_CHAR_HEAD,
		charTail: opts?.charTail ?? OUTPUT_CHAR_TAIL,
	};
}

/** Fast check before doing any disk I/O to persist full output. */
export function needsCompaction(text: string, opts?: CompactOptions): boolean {
	const cfg = resolveOpts(opts);
	if (text.length > cfg.maxChars) return true;
	let lineCount = 1;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			lineCount++;
			if (lineCount > cfg.maxLines) return true;
		}
	}
	return false;
}

function footerLine(
	origLines: number,
	origChars: number,
	newLines: number,
	newChars: number,
	savedPath?: string,
): string {
	const where = savedPath ? ` Full output: ${savedPath}` : "";
	return `[guard: compacted bash output (${origLines} lines, ${formatBytes(origChars)} -> ${newLines} lines, ${formatBytes(newChars)}).${where}]`;
}

function compactByChars(
	text: string,
	origLines: number,
	savedPath: string | undefined,
	charHead: number,
	charTail: number,
): CompactResult {
	const head = text.slice(0, charHead);
	const tail = text.slice(text.length - charTail);
	const omittedChars = Math.max(0, text.length - head.length - tail.length);
	const body = `${head}\n... [guard: omitted ${omittedChars} chars] ...\n${tail}`;
	const bodyLines = body.split("\n").length;
	const out = `${body}\n${footerLine(origLines, text.length, bodyLines + 1, body.length, savedPath)}`;
	if (out.length >= text.length) {
		return { compacted: false, text, omittedLines: 0, omittedChars: 0, signalLines: 0 };
	}
	return {
		compacted: true,
		text: out,
		omittedLines: Math.max(0, origLines - bodyLines),
		omittedChars,
		signalLines: 0,
	};
}

/**
 * Compact oversized bash output while preserving head, tail, and error/signal
 * lines from the omitted middle. Returns `{ compacted: false, text }` when the
 * input is already within budget or compaction would not shrink it.
 */
export function compactOutput(
	text: string,
	savedPath?: string,
	opts?: CompactOptions,
): CompactResult {
	const cfg = resolveOpts(opts);
	const lines = text.split("\n");
	const origLines = lines.length;
	const origChars = text.length;

	if (origChars <= cfg.maxChars && origLines <= cfg.maxLines) {
		return { compacted: false, text, omittedLines: 0, omittedChars: 0, signalLines: 0 };
	}

	// Few lines but massive character volume (e.g. minified JSON/JS blob).
	if (origLines <= cfg.headLines + cfg.tailLines) {
		// First try clipping wide lines; if still over budget, char-slice.
		const clipped = lines.map((l) => clipLine(l, cfg.maxLineChars));
		const clippedBody = clipped.join("\n");
		if (clippedBody.length <= cfg.maxChars) {
			const out = `${clippedBody}\n${footerLine(origLines, origChars, origLines + 1, clippedBody.length, savedPath)}`;
			if (out.length < origChars) {
				return {
					compacted: true,
					text: out,
					omittedLines: 0,
					omittedChars: Math.max(0, origChars - clippedBody.length),
					signalLines: 0,
				};
			}
		}
		return compactByChars(text, origLines, savedPath, cfg.charHead, cfg.charTail);
	}

	const head = lines.slice(0, cfg.headLines);
	const tail = lines.slice(origLines - cfg.tailLines);
	const middleStart = cfg.headLines;
	const middleEnd = origLines - cfg.tailLines;
	const omittedLines = middleEnd - middleStart;

	// Extract deduplicated high-signal lines from the omitted middle.
	const seen = new Set<string>();
	const signals: string[] = [];
	for (let i = middleStart; i < middleEnd && signals.length < cfg.maxSignalLines; i++) {
		const raw = lines[i];
		if (!isSignalLine(raw)) continue;
		const key = stripAnsi(raw).trim();
		if (seen.has(key)) continue;
		seen.add(key);
		signals.push(`L${i + 1}: ${clipLine(raw, cfg.maxLineChars)}`);
	}

	const build = (headArr: string[], tailArr: string[]) => {
		const parts: string[] = [headArr.join("\n")];
		if (signals.length > 0) {
			parts.push(
				`... [guard: omitted ${omittedLines} lines; ${signals.length} error/signal line${signals.length === 1 ? "" : "s"} kept below] ...`,
			);
			parts.push(signals.join("\n"));
			parts.push(`... [end kept signal lines; last ${tailArr.length} lines follow] ...`);
		} else {
			parts.push(`... [guard: omitted ${omittedLines} lines] ...`);
		}
		parts.push(tailArr.join("\n"));
		return parts.join("\n");
	};

	let body = build(head, tail);

	// If wide lines inside head/tail kept us over the char cap, clip them too.
	if (body.length > cfg.maxChars) {
		body = build(
			head.map((l) => clipLine(l, cfg.maxLineChars)),
			tail.map((l) => clipLine(l, cfg.maxLineChars)),
		);
	}

	// Hard char-budget backstop if still over maxChars.
	if (body.length > cfg.maxChars) {
		return compactByChars(text, origLines, savedPath, cfg.charHead, cfg.charTail);
	}

	const bodyLines = body.split("\n").length;
	const out = `${body}\n${footerLine(origLines, origChars, bodyLines + 1, body.length, savedPath)}`;

	// Never replace output if compaction didn't actually save space.
	if (out.length >= origChars && bodyLines >= origLines) {
		return { compacted: false, text, omittedLines: 0, omittedChars: 0, signalLines: 0 };
	}

	return {
		compacted: true,
		text: out,
		omittedLines,
		omittedChars: Math.max(0, origChars - body.length),
		signalLines: signals.length,
	};
}
