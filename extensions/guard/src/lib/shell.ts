/**
 * Lightweight shell lexing and command extraction.
 *
 * This is a best-effort helper for an obvious-mistake guard, not a shell
 * parser. It splits on common separators, respects quotes, strips simple
 * redirects/env assignments, and unwraps a few common wrappers and `shell -c`
 * payloads. Unusual shell syntax may slip through; that is intentional.
 */

import { MAX_UNWRAP_DEPTH } from "./limits.ts";

export const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);

export const WRAPPERS = new Set([
	"command",
	"exec",
	"nohup",
	"time",
	"timeout",
	"nice",
	"ionice",
	"stdbuf",
	"setsid",
	"chronic",
	"builtin",
	"xargs",
	"env",
]);

/** Common wrapper flags that take a separate argument. */
export const WRAPPER_ARG_FLAGS: Record<string, Set<string>> = {
	timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
	nice: new Set(["-n", "--adjustment"]),
	ionice: new Set(["-c", "--class", "-n", "--classdata"]),
	stdbuf: new Set(["-i", "--input", "-o", "--output", "-e", "--error"]),
	env: new Set(["-u", "--unset", "-C", "--chdir"]),
	xargs: new Set(["-I", "-n", "-P", "-s", "-L", "-a", "-d", "-E"]),
};

export const PRIV = new Set(["sudo", "doas"]);

export const PRIV_ARG_FLAGS = new Set([
	"-u",
	"-g",
	"-p",
	"-C",
	"-h",
	"-r",
	"-t",
	"-U",
	"-T",
	"--user",
	"--group",
	"--prompt",
	"--host",
	"--role",
	"--type",
	"--other-user",
	"--command-timeout",
]);

export const SHELL_ARG_FLAGS = new Set(["-o", "+o", "-O", "+O"]);

export const GIT_GLOBAL_ARG_FLAGS = new Set([
	"-C",
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--config-env",
	"--exec-path",
]);

export const SYSTEMCTL_ARG_FLAGS = new Set([
	"-H",
	"--host",
	"-M",
	"--machine",
	"-t",
	"--type",
	"-p",
	"--property",
]);

export const PKG_ARG_FLAGS = new Set([
	"-o",
	"-t",
	"-c",
	"-C",
	"--target-release",
	"--option",
	"--prefix",
	"--cwd",
	"--dir",
]);

const DURATION_RE = /^\d+(?:\.\d+)?[smhd]?$/;
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

export interface Segment {
	text: string;
	/** Separator that ended the previous segment ("" for the first). */
	sep: string;
}

/** `/bin/rm` -> `rm`, `./rm` -> `rm`. */
export const base = (w: string): string => w.slice(w.lastIndexOf("/") + 1) || w;

/** `-c`, `-lc`, `-ec`, ... (a short-flag cluster containing c). */
export const isDashC = (w: string | undefined): boolean =>
	!!w && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w);

/** Re-quote tokens containing whitespace or quotes so `tokenize()` round-trips cleanly. */
export const joinWords = (words: string[]): string =>
	words.map((w) => (/[\s"'\\]/.test(w) ? JSON.stringify(w) : w)).join(" ");

/** Quote-aware tokenizer: splits on whitespace, keeps quoted spans as one token, strips quotes. */
export function tokenize(s: string): string[] {
	const out: string[] = [];
	let cur = "";
	let has = false;
	let quote: string | null = null;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quote) {
			if (quote === '"' && c === "\\" && i + 1 < s.length) {
				cur += s[++i];
				has = true;
			} else if (c === quote) {
				quote = null;
			} else {
				cur += c;
				has = true;
			}
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			has = true;
			continue;
		}
		if (c === "\\" && i + 1 < s.length) {
			cur += s[++i];
			has = true;
			continue;
		}
		if (/\s/.test(c)) {
			if (has) {
				out.push(cur);
				cur = "";
				has = false;
			}
			continue;
		}
		cur += c;
		has = true;
	}
	if (has) out.push(cur);
	return out;
}

function findHeredocDelimiter(line: string): { stripTabs: boolean; delim: string } | null {
	let quote: string | null = null;
	let arithDepth = 0;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote) {
			if (quote === '"' && c === "\\" && i + 1 < line.length) i++;
			else if (c === quote) quote = null;
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			continue;
		}
		if (c === "\\" && i + 1 < line.length) {
			i++;
			continue;
		}
		if (c === "#" && (i === 0 || /[\s;&|()<>]/.test(line[i - 1]))) break;
		if (c === "(" && line[i + 1] === "(") {
			arithDepth++;
			i++;
			continue;
		}
		if (arithDepth > 0) {
			if (c === ")" && line[i + 1] === ")") {
				arithDepth--;
				i++;
			}
			continue;
		}
		if (c === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
			let j = i + 2;
			const stripTabs = line[j] === "-";
			if (stripTabs) j++;
			while (j < line.length && /\s/.test(line[j])) j++;
			if (j >= line.length) return null;
			const q = line[j];
			if (q === '"' || q === "'") {
				const end = line.indexOf(q, j + 1);
				return end === -1 ? null : { stripTabs, delim: line.slice(j + 1, end) };
			}
			if (q === "\\") j++;
			let delim = "";
			let k = j;
			while (k < line.length) {
				const ch = line[k];
				if (/\s/.test(ch) || /[;&|<>()]/.test(ch)) break;
				if (ch === "\\" && k + 1 < line.length) {
					delim += line[k + 1];
					k += 2;
					continue;
				}
				delim += ch;
				k++;
			}
			return delim ? { stripTabs, delim } : null;
		}
	}
	return null;
}

/** Split a single line into command segments for shell-head detection. */
function lineSegments(line: string): string[] {
	const out: string[] = [];
	let cur = "";
	let quote: string | null = null;
	const push = () => {
		if (cur.trim()) out.push(cur);
		cur = "";
	};
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote) {
			cur += c;
			if (quote === '"' && c === "\\" && i + 1 < line.length) cur += line[++i];
			else if (c === quote) quote = null;
			continue;
		}
		if (c === "\\" && i + 1 < line.length) {
			cur += c + line[++i];
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			cur += c;
			continue;
		}
		if (c === "&") {
			if (line[i - 1] === ">" || line[i - 1] === "<" || line[i + 1] === ">") {
				cur += "&";
				continue;
			}
			push();
			continue;
		}
		if (c === "|") {
			if (line[i - 1] === ">") {
				cur += "|";
				continue;
			}
			push();
			continue;
		}
		if (c === ";") {
			push();
			continue;
		}
		cur += c;
	}
	push();
	return out;
}

/** True when any command on this line is a shell (so its heredoc body may execute). */
function lineFeedsShell(line: string): boolean {
	for (const seg of lineSegments(line)) {
		const words = unwrapHead(tokenize(seg));
		if (words.length && SHELLS.has(base(words[0]))) return true;
	}
	return false;
}

/**
 * Drop heredoc bodies so their contents are not screened as commands.
 * Handles the common `<<EOF`, `<<-EOF`, `<<'EOF'`, `<<"EOF"` forms. Bodies
 * fed to a shell (directly or through a pipe) are kept so they get screened.
 */
export function stripHeredocBodies(s: string): string {
	if (!s.includes("<<")) return s;
	const lines = s.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		out.push(line);
		const heredoc = findHeredocDelimiter(line);
		if (!heredoc || lineFeedsShell(line)) continue;
		for (i++; i < lines.length; i++) {
			const candidate = heredoc.stripTabs ? lines[i].replace(/^\t+/, "") : lines[i];
			if (candidate.trimEnd() === heredoc.delim) break;
		}
	}
	return out.join("\n");
}

/**
 * Quote-aware split on `; && || | |& &` and newlines; remembers the separator
 * before each segment. Redirect internals are not special-cased.
 */
export function splitSegments(s: string): Segment[] {
	const src = stripHeredocBodies(s);
	const out: Segment[] = [];
	let cur = "";
	let quote: string | null = null;
	let lastSep = "";
	const push = (sep: string) => {
		if (cur.trim()) out.push({ text: cur.trim(), sep: lastSep });
		cur = "";
		lastSep = sep;
	};
	for (let i = 0; i < src.length; i++) {
		const c = src[i];
		if (quote) {
			cur += c;
			if (quote === '"' && c === "\\" && i + 1 < src.length) {
				cur += src[++i];
			} else if (c === quote) {
				quote = null;
			}
			continue;
		}
		if (c === "\\" && i + 1 < src.length) {
			cur += c + src[++i];
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			cur += c;
			continue;
		}
		if (c === "\n") {
			push("\n");
			continue;
		}
		if (c === "&") {
			// Keep redirect `&` (`2>&1`, `&>out`) inside the segment.
			if (src[i - 1] === ">" || src[i - 1] === "<" || src[i + 1] === ">") {
				cur += "&";
				continue;
			}
			if (src[i + 1] === "&") {
				push("&&");
				i++;
			} else {
				push("&");
			}
			continue;
		}
		if (c === "|") {
			// Keep noclobber `>|` inside the segment.
			if (src[i - 1] === ">") {
				cur += "|";
				continue;
			}
			if (src[i + 1] === "|") {
				push("||");
				i++;
			} else if (src[i + 1] === "&") {
				push("|&");
				i++;
			} else {
				push("|");
			}
			continue;
		}
		if (c === ";") {
			push(";");
			continue;
		}
		cur += c;
	}
	push("");
	return out;
}

/** Drop leading option flags (and their args), env assignments, and optional timeout duration. */
export function skipFlags(
	words: string[],
	argFlags?: Set<string>,
	allowDuration = false,
): string[] {
	let i = 0;
	let endOfFlags = false;
	let skippedDuration = false;
	while (i < words.length) {
		const w = words[i];
		if (!endOfFlags && ASSIGN_RE.test(w)) {
			i++;
			continue;
		}
		if (!endOfFlags && w === "--") {
			endOfFlags = true;
			i++;
			continue;
		}
		if (!endOfFlags && w.startsWith("-")) {
			i += argFlags?.has(w) ? 2 : 1;
			continue;
		}
		if (allowDuration && !skippedDuration && DURATION_RE.test(w)) {
			skippedDuration = true;
			i++;
			continue;
		}
		break;
	}
	return words.slice(i);
}

/** Unwrap one wrapper command. */
export function unwrapWrapper(head: string, rest: string[]): string[] {
	return skipFlags(rest, WRAPPER_ARG_FLAGS[head], head === "timeout");
}

/** Extract the script payload from `shell [flags...] -c <payload>`, or null. */
export function extractShellCPayload(words: string[]): string | null {
	if (!words.length || !SHELLS.has(words[0])) return null;
	let i = 1;
	while (i < words.length) {
		const w = words[i];
		if (w === "--") return null;
		if (isDashC(w)) return words[i + 1] ?? null;
		if (SHELL_ARG_FLAGS.has(w)) {
			i += 2;
			continue;
		}
		if (w.startsWith("-") || w.startsWith("+")) {
			i++;
			continue;
		}
		return null;
	}
	return null;
}

const REDIRECT_OP = /^\d*(?:&>>|&>|>>|>\||>&|<>|<<<|<<-|<<|<&|>|<)/;
const REDIRECT_ONLY = /^\d*(?:&>>|&>|>>|>\||>&|<>|<<<|<<-|<<|<&|>|<)$/;

/** Drop simple redirect tokens (and bare-operator targets) from a token list. */
export function stripRedirects(tokens: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (!REDIRECT_OP.test(t)) {
			out.push(t);
			continue;
		}
		if (REDIRECT_ONLY.test(t)) i++;
	}
	return out;
}

/** Strip env assignments, redirects, privilege escalators and wrappers down to the command tokens. */
export function unwrapHead(tokens: string[]): string[] {
	let w = stripRedirects(tokens);
	for (let i = 0; i <= MAX_UNWRAP_DEPTH; i++) {
		while (w.length && ASSIGN_RE.test(w[0])) w = w.slice(1);
		if (!w.length) return w;
		const head = base(w[0]);
		if (PRIV.has(head)) {
			w = skipFlags(w.slice(1), PRIV_ARG_FLAGS);
			continue;
		}
		if (WRAPPERS.has(head)) {
			w = unwrapWrapper(head, w.slice(1));
			continue;
		}
		return [head, ...w.slice(1)];
	}
	return w;
}

/** Unwrap redirects, wrappers and `shell -c` payloads down to effective command strings. */
export function effectiveCommandsFromTokens(tokens: string[], depth = 0): string[] {
	if (depth > MAX_UNWRAP_DEPTH) {
		return tokens.length ? [joinWords(tokens)] : [];
	}
	const stripped = stripRedirects(tokens);
	let i = 0;
	while (i < stripped.length && ASSIGN_RE.test(stripped[i])) i++;
	const w = stripped.slice(i);
	if (!w.length) return [];
	const head = base(w[0]);
	const rest = w.slice(1);
	const normalized = [head, ...rest];
	if (PRIV.has(head)) {
		// Keep the privileged form (for the sudo rule) and screen the inner command too.
		const inner = skipFlags(rest, PRIV_ARG_FLAGS);
		return [
			joinWords(normalized),
			...effectiveCommandsFromTokens(inner, depth + 1),
		];
	}
	if (WRAPPERS.has(head)) {
		return effectiveCommandsFromTokens(unwrapWrapper(head, rest), depth + 1);
	}
	const payload = extractShellCPayload(normalized);
	if (payload !== null) {
		if (!payload.trim()) return [joinWords(normalized)];
		return splitSegments(payload).flatMap((seg) =>
			effectiveCommandsFromTokens(tokenize(seg.text), depth + 1),
		);
	}
	return [joinWords(normalized)];
}

export function effectiveCommands(segment: string): string[] {
	return effectiveCommandsFromTokens(tokenize(segment));
}

/** Collect segments at all nesting levels, for cross-segment checks (pipes to shells). */
export function allSegments(raw: string, depth = 0): Segment[] {
	const out: Segment[] = [];
	for (const seg of splitSegments(raw)) {
		out.push(seg);
		if (depth < MAX_UNWRAP_DEPTH) {
			const words = unwrapHead(tokenize(seg.text));
			const payload = extractShellCPayload(words);
			if (payload) out.push(...allSegments(payload, depth + 1));
		}
	}
	return out;
}
