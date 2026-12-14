/**
 * Pure shell lexing, segment splitting, and wrapper / `shell -c` unwrapping.
 *
 * Positional (not substring) command extraction: splits shell pipelines and
 * compound statements while respecting quotes, unwraps env/sudo/wrappers and
 * nested `bash -c` payloads, and reduces executable paths to basenames.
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

export const WRAPPER_ARG_FLAGS: Record<string, Set<string>> = {
	timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
	nice: new Set(["-n", "--adjustment"]),
	ionice: new Set(["-c", "--class", "-n", "--classdata", "-p", "-P", "-u"]),
	stdbuf: new Set(["-i", "--input", "-o", "--output", "-e", "--error"]),
	env: new Set(["-u", "--unset", "-C", "--chdir"]),
	xargs: new Set([
		"-a",
		"--arg-file",
		"-d",
		"--delimiter",
		"-E",
		"-I",
		"-L",
		"--max-lines",
		"-n",
		"--max-args",
		"-P",
		"--max-procs",
		"-s",
		"--max-chars",
	]),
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

/** Redirect operator forms, longest first (bash: `&>>`, `&>`, `>>`, `<>`, `>&`, `>`, `<`). */
const REDIR_OP_RE = /^(?:&>>|&>|>>|<>|>&|[><])/;

/** True when `cur` holds only an fd prefix (or is empty) and a redirect starts at `i`. */
const redirStartsAt = (cur: string, quoted: boolean, s: string, i: number): boolean =>
	!quoted &&
	(cur === "" || /^\d+$/.test(cur)) &&
	((s[i] === ">" || s[i] === "<") || (s[i] === "&" && s[i + 1] === ">"));

/**
 * Quote-aware tokenizer: splits on whitespace, keeps quoted spans as one token, strips quotes.
 * Redirect-aware: an unquoted redirect (`2>&1`, `>&2`, `&>out`, `2>file`) is consumed as a
 * single token — fd digits, operator, and the adjacent target word (including dup `>&N`).
 */
export function tokenize(s: string): string[] {
	const tokens: string[] = [];
	let cur = "";
	let quoted = false;
	let quote: string | null = null;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quote) {
			if (quote === '"' && c === "\\" && i + 1 < s.length) {
				cur += s[++i];
			} else if (c === quote) {
				quote = null;
			} else {
				cur += c;
			}
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			quoted = true;
			continue;
		}
		if (c === "\\" && i + 1 < s.length) {
			cur += s[++i];
			quoted = true;
			continue;
		}
		if (redirStartsAt(cur, quoted, s, i)) {
			const op = REDIR_OP_RE.exec(s.slice(i))?.[0];
			if (op) {
				let end = i + op.length;
				if (op === ">") {
					// `>&N` / `>&-` duplicate redirect: the `&` belongs to the operator.
					if (s[end] === "&") {
						const fd = /^\d+|-/.exec(s.slice(end + 1));
						end += 1 + (fd ? fd[0].length : 0);
					}
				} else {
					// Consume the adjacent target word (stops at whitespace/quotes/escapes).
					while (
						end < s.length &&
						!/\s/.test(s[end]) &&
						s[end] !== '"' &&
						s[end] !== "'" &&
						s[end] !== "\\"
					)
						end++;
				}
				tokens.push(cur + s.slice(i, end));
				cur = "";
				quoted = false;
				i = end - 1;
				continue;
			}
		}
		if (/\s/.test(c)) {
			if (quoted || cur) tokens.push(cur);
			cur = "";
			quoted = false;
			continue;
		}
		cur += c;
	}
	if (quoted || cur) tokens.push(cur);
	return tokens;
}

/**
 * Quote-aware split on ; && || | |& & and newlines; remembers the separator before
 * each segment. A standalone `&` (background job) splits, but `&` inside a redirect
 * (`2>&1`, `>&2`, `&>file`, `fd>&fd`) does not.
 */
export function splitSegments(s: string): Segment[] {
	const out: Segment[] = [];
	let cur = "";
	let quote: string | null = null;
	let lastSep = "";
	const push = (sep: string) => {
		if (cur.trim()) out.push({ text: cur.trim(), sep: lastSep });
		cur = "";
		lastSep = sep;
	};
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quote) {
			cur += c;
			if (quote === '"' && c === "\\" && i + 1 < s.length) {
				cur += s[++i];
			} else if (c === quote) {
				quote = null;
			}
			continue;
		}
		if (c === "\\" && i + 1 < s.length) {
			cur += c + s[++i];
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
			// `&>` is a redirect operator (bash: redirect stdout+stderr to a file),
			// never a job separator. A `&` directly after `>` is part of a dup
			// redirect (`>&N`, `fd>&fd`). Anything else is a real separator.
			if (s[i + 1] === ">") {
				cur += "&>";
				i++;
				continue;
			}
			if (s[i - 1] === ">") {
				cur += "&";
				continue;
			}
			let sep = "&";
			if (s[i + 1] === "&") {
				sep += "&";
				i++;
			}
			push(sep);
			continue;
		}
		if (c === ";" || c === "|") {
			let sep = c;
			if (c === "|" && s[i + 1] === c) {
				sep += c;
				i++;
			} else if (c === "|" && s[i + 1] === "&") {
				sep = "|&";
				i++;
			}
			push(sep);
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
		if (!endOfFlags && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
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

/** Unwrap one wrapper command (including `env -S "..."` split-string payloads). */
export function unwrapWrapper(head: string, rest: string[]): string[] {
	if (head === "env") {
		let i = 0;
		while (i < rest.length) {
			const w = rest[i];
			if (w === "-S" || w === "--split-string") {
				const expanded = i + 1 < rest.length ? tokenize(rest[i + 1]) : [];
				return [...expanded, ...rest.slice(i + 2)];
			}
			if (w.startsWith("--split-string=")) {
				return [...tokenize(w.slice("--split-string=".length)), ...rest.slice(i + 1)];
			}
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
				i++;
				continue;
			}
			if (w === "--") {
				i++;
				break;
			}
			if (w.startsWith("-")) {
				i += WRAPPER_ARG_FLAGS.env.has(w) ? 2 : 1;
				continue;
			}
			break;
		}
		return rest.slice(i);
	}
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

/** Strip env assignments, redirect tokens, privilege escalators and wrappers down to the command words. */
export function unwrapPrefix(words: string[]): string[] {
	let w = stripRedirects(words);
	for (let i = 0; i <= MAX_UNWRAP_DEPTH; i++) {
		while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1);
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

/** A token that is (or starts with) an unquoted redirect: fd digits + `>`/`<` operator. */
const REDIR_TOKEN_RE = /^\d*(?:&>>|&>|>>|<>|>&|[><])/;

/** A redirect token with no target glued to it (its target is the next token, if any). */
const BARE_REDIR_OP_RE = /^(?:&>>|&>|>>|<>|>&|>|<)$/;

/**
 * Drop redirect tokens so they never occupy the command-head position (e.g.
 * `2>&1 sudo reboot` must still screen `sudo reboot`). The tokenizer consumes
 * adjacent targets (`2>file`, `2>&1`); a bare operator whose target is the next
 * token (`2>` + `/dev/null`) drops both. Over-stripping is acceptable; false
 * negatives are not.
 */
function stripRedirects(words: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < words.length; i++) {
		// A token containing whitespace is a quoted span (e.g. a `shell -c` payload),
		// never a redirect — keep it so `extractShellCPayload` can re-parse it.
		if (!REDIR_TOKEN_RE.test(words[i]) || /\s/.test(words[i])) {
			out.push(words[i]);
			continue;
		}
		// Strip the token's target too when it is the following word (bare operator);
		// glued targets (`2>file`, `2>&1`) are already part of this token.
		const afterFd = words[i].replace(/^\d*/, "");
		if (BARE_REDIR_OP_RE.test(afterFd) && i + 1 < words.length) i++;
	}
	return out;
}

/** Unwrap wrappers and `shell -c` payloads down to effective command strings. */
export function effectiveCommandsFromWords(words: string[], depth = 0): string[] {
	if (depth > MAX_UNWRAP_DEPTH) return words.length ? [joinWords(stripRedirects(words))] : [];
	words = stripRedirects(words);
	let i = 0;
	while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
	const w = words.slice(i);
	if (!w.length) return [];
	const head = base(w[0]);
	const normalized = [head, ...w.slice(1)];
	if (PRIV.has(head)) {
		// Keep the privileged form (for the sudo rule) and screen the inner command too.
		const rest = skipFlags(w.slice(1), PRIV_ARG_FLAGS);
		const inner = rest.length ? effectiveCommandsFromWords(rest, depth + 1) : [];
		return [joinWords(normalized), ...inner];
	}
	if (WRAPPERS.has(head)) {
		return effectiveCommandsFromWords(unwrapWrapper(head, w.slice(1)), depth + 1);
	}
	const payload = extractShellCPayload(normalized);
	if (payload !== null) {
		if (!payload.trim()) return [joinWords(normalized)];
		return splitSegments(payload).flatMap((seg) =>
			effectiveCommandsFromWords(tokenize(seg.text), depth + 1),
		);
	}
	return [joinWords(normalized)];
}

export function effectiveCommands(segment: string): string[] {
	return effectiveCommandsFromWords(tokenize(segment));
}

/** Collect segments at all nesting levels, for cross-segment checks (pipes to shells). */
export function allSegments(raw: string, depth = 0): Segment[] {
	const out: Segment[] = [];
	for (const seg of splitSegments(raw)) {
		out.push(seg);
		if (depth < MAX_UNWRAP_DEPTH) {
			const words = unwrapPrefix(tokenize(seg.text));
			const payload = extractShellCPayload(words);
			if (payload) out.push(...allSegments(payload, depth + 1));
		}
	}
	return out;
}
