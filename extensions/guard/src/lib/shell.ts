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

/** A token with parse provenance: quote origin and redirect identity. */
export interface RichToken {
	/** Token text with quotes stripped (same as `tokenize()` output). */
	text: string;
	/** True when the token contained a quoted span — it is an argument, never a redirect. */
	quoted: boolean;
	/** True when the token is an unquoted redirect operator (+ consumed target). */
	redirect: boolean;
	/** True when the redirect's target is the NEXT token (bare operator, no glued target). */
	bare: boolean;
}

/** Redirect operator forms, longest first (bash: `<<-`, `<<<`, `<<`, `<>`, `>>|`, `>>`, `>&`, `<&`, `&>>`, `&>`, `>`, `<`). */
const REDIR_OP_RE = /^(?:<<-|<<<|<<|<>|>>\||>>|>&|<&|&>>|&>|[<>])/;

/**
 * Quote-aware tokenizer with redirect provenance. Splits on whitespace, keeps quoted
 * spans as one token, strips quotes. An UNQUOTED redirect (`2>&1`, `>&2`, `0<&0`,
 * `&>out`, `2>file`, `<<<word`, `>|out`) is consumed as a single token marked
 * `redirect: true` — fd digits, operator, and the adjacent target (including dup
 * `>&N`/`<&N-` and quoted targets like `2>"my file"`). Quoted redirect-like words
 * (`"<"`, `">y"`) are plain arguments. If an unquoted redirect operator appears
 * when `cur` is non-empty and not fd digits, `cur` is flushed as its own token first
 * (so `sudo>/dev/null` yields `sudo` + `>/dev/null`).
 */
export function tokenizeRich(s: string): RichToken[] {
	const tokens: RichToken[] = [];
	let cur = "";
	let quoted = false;
	let quote: string | null = null;

	const flush = () => {
		if (quoted || cur) tokens.push({ text: cur, quoted, redirect: false, bare: false });
		cur = "";
		quoted = false;
	};

	/** Consume the word adjacent to a redirect operator: interleaved unquoted chars, quoted
	 *  spans (`"..."` with `\"` escapes, `'...'`), and unquoted `\x` escapes; stops only at
	 *  unquoted whitespace or another unquoted redirect start (`>`, `<`, `&>`). Null if none. */
	const consumeAdjacentWord = (start: number): { end: number; text: string } | null => {
		let j = start;
		if (
			j >= s.length ||
			/\s/.test(s[j]) ||
			s[j] === ">" ||
			s[j] === "<" ||
			(s[j] === "&" && s[j + 1] === ">")
		)
			return null;
		let text = "";
		while (j < s.length) {
			const c = s[j];
			if (/\s/.test(c) || c === ">" || c === "<" || (c === "&" && s[j + 1] === ">")) break;
			if (c === '"' || c === "'") {
				const q = c;
				j++;
				while (j < s.length) {
					if (q === '"' && s[j] === "\\" && j + 1 < s.length) {
						text += s[j + 1];
						j += 2;
						continue;
					}
					if (s[j] === q) {
						j++;
						break;
					}
					text += s[j];
					j++;
				}
				continue;
			}
			if (c === "\\" && j + 1 < s.length) {
				text += s[j + 1];
				j += 2;
				continue;
			}
			text += c;
			j++;
		}
		return { end: j, text };
	};

	/** Consume the redirect starting at `i` (cur is "" or fd digits); returns last index. */
	const consumeRedirect = (i: number): number => {
		const fd = cur;
		const op = REDIR_OP_RE.exec(s.slice(i))?.[0];
		if (!op) return i;
		let opEnd = i + op.length;
		if (op === ">" && s[opEnd] === "|") {
			// `>|` noclobber redirect.
			opEnd++;
		}
		const opConsumedEnd = opEnd;
		let rest = "";
		let bare = false;
		if (op === ">&" || op === "<&") {
			// Dup redirect: target is an fd number or `-`.
			const m = /^\d+|-/.exec(s.slice(opEnd));
			if (m) {
				rest = m[0];
				opEnd += m[0].length;
			} else {
				bare = true;
			}
		} else {
			// Heredoc/herestring delimiter or file target: adjacent word if present.
			const w = consumeAdjacentWord(opEnd);
			if (!w) bare = true;
			else {
				rest = w.text;
				opEnd = w.end;
			}
		}
		tokens.push({ text: fd + s.slice(i, opConsumedEnd) + rest, quoted: false, redirect: true, bare });
		cur = "";
		quoted = false;
		return opEnd - 1;
	};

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
		if (c === ">" || c === "<" || (c === "&" && s[i + 1] === ">")) {
			if (cur !== "" && !/^\d+$/.test(cur)) flush();
			i = consumeRedirect(i);
			continue;
		}
		if (/\s/.test(c)) {
			flush();
			continue;
		}
		cur += c;
	}
	flush();
	return tokens;
}

/** Quote-aware tokenizer: splits on whitespace, keeps quoted spans as one token, strips quotes. */
export function tokenize(s: string): string[] {
	return tokenizeRich(s).map((t) => t.text);
}

/**
 * Quote-aware split on ; && || | |& & and newlines; remembers the separator before
 * each segment. A standalone `&` (background job) splits, but `&` inside a dup
 * redirect (`2>&1`, `0<&0`, `>&2`) and `|` inside a noclobber redirect (`>|out`)
 * do not split.
 */
export function splitSegments(s: string): Segment[] {
	const out: Segment[] = [];
	let cur = "";
	let quote: string | null = null;
	let lastSep = "";
	// Previous raw character and whether it was outside quotes (redirect context).
	let prev = "";
	let prevUnquoted = false;
	const push = (sep: string) => {
		if (cur.trim()) out.push({ text: cur.trim(), sep: lastSep });
		cur = "";
		lastSep = sep;
		prev = "";
		prevUnquoted = false;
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
			prev = c;
			prevUnquoted = false;
			continue;
		}
		if (c === "\\" && i + 1 < s.length) {
			cur += c + s[++i];
			prev = s[i];
			prevUnquoted = false;
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			cur += c;
			prevUnquoted = false;
			continue;
		}
		if (c === "\n") {
			push("\n");
			continue;
		}
		if (c === "&") {
			// `&>` / `&>>` is a redirect operator anywhere in a segment (bash: redirect
			// stdout+stderr to a file), never a background-job split.
			if (s[i + 1] === ">") {
				cur += "&>";
				i++;
				prev = ">";
				prevUnquoted = true;
				continue;
			}
			// Dup redirect: `&` directly after an unquoted `>` or `<` (`2>&1`, `0<&0`).
			if (prevUnquoted && (prev === ">" || prev === "<")) {
				cur += "&";
				prev = "&";
				prevUnquoted = true;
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
		if (c === "|") {
			// Noclobber redirect: `|` directly after an unquoted `>` (`>|out`).
			if (prevUnquoted && prev === ">") {
				cur += "|";
				prev = "|";
				prevUnquoted = true;
				continue;
			}
			let sep = c;
			if (s[i + 1] === c) {
				sep += c;
				i++;
			} else if (s[i + 1] === "&") {
				sep = "|&";
				i++;
			}
			push(sep);
			continue;
		}
		if (c === ";") {
			push(";");
			continue;
		}
		cur += c;
		prev = c;
		prevUnquoted = true;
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

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Wrap plain strings as non-redirect rich tokens (wrapper payloads, re-lexed text). */
const toRich = (words: string[]): RichToken[] =>
	words.map((text) => ({ text, quoted: /[\s"'\\]/.test(text), redirect: false, bare: false }));

/** Strip env assignments, privilege escalators and wrappers down to the command tokens. */
export function unwrapPrefix(tokens: RichToken[]): RichToken[] {
	let w = stripRedirects(tokens);
	for (let i = 0; i <= MAX_UNWRAP_DEPTH; i++) {
		while (w.length && ASSIGN_RE.test(w[0].text)) w = w.slice(1);
		if (!w.length) return w;
		const head = base(w[0].text);
		if (PRIV.has(head)) {
			w = toRich(skipFlags(w.map((t) => t.text).slice(1), PRIV_ARG_FLAGS));
			continue;
		}
		if (WRAPPERS.has(head)) {
			w = toRich(unwrapWrapper(head, w.map((t) => t.text).slice(1)));
			continue;
		}
		return [{ ...w[0], text: head }, ...w.slice(1)];
	}
	return w;
}

/**
 * Drop redirect tokens (by provenance, never by guesswork) so they never occupy the
 * command-head position (e.g. `2>&1 sudo reboot` must still screen `sudo reboot`).
 * A bare redirect whose target is the next token (`2>` + `/dev/null`) drops both.
 * Quoted redirect-like words are arguments and are kept.
 */
function stripRedirects(tokens: RichToken[]): RichToken[] {
	const out: RichToken[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (!t.redirect) {
			out.push(t);
			continue;
		}
		if (t.bare && i + 1 < tokens.length) i++;
	}
	return out;
}

/** Unwrap redirects, wrappers and `shell -c` payloads down to effective command strings. */
export function effectiveCommandsFromTokens(tokens: RichToken[], depth = 0): string[] {
	if (depth > MAX_UNWRAP_DEPTH) {
		return tokens.length ? [joinWords(tokens.map((t) => t.text))] : [];
	}
	const stripped = stripRedirects(tokens);
	let i = 0;
	while (i < stripped.length && ASSIGN_RE.test(stripped[i].text)) i++;
	const w = stripped.slice(i);
	if (!w.length) return [];
	const head = base(w[0].text);
	const texts = w.map((t) => t.text);
	const normalized = [head, ...texts.slice(1)];
	if (PRIV.has(head)) {
		// Keep the privileged form (for the sudo rule) and screen the inner command too.
		const rest = skipFlags(texts.slice(1), PRIV_ARG_FLAGS);
		const inner = rest.length ? effectiveCommandsFromTokens(toRich(rest), depth + 1) : [];
		return [joinWords(normalized), ...inner];
	}
	if (WRAPPERS.has(head)) {
		return effectiveCommandsFromTokens(toRich(unwrapWrapper(head, texts.slice(1))), depth + 1);
	}
	const payload = extractShellCPayload(normalized);
	if (payload !== null) {
		if (!payload.trim()) return [joinWords(normalized)];
		return splitSegments(payload).flatMap((seg) =>
			effectiveCommandsFromTokens(tokenizeRich(seg.text), depth + 1),
		);
	}
	return [joinWords(normalized)];
}

export function effectiveCommands(segment: string): string[] {
	return effectiveCommandsFromTokens(tokenizeRich(segment));
}

/** Collect segments at all nesting levels, for cross-segment checks (pipes to shells). */
export function allSegments(raw: string, depth = 0): Segment[] {
	const out: Segment[] = [];
	for (const seg of splitSegments(raw)) {
		out.push(seg);
		if (depth < MAX_UNWRAP_DEPTH) {
			const words = unwrapPrefix(tokenizeRich(seg.text));
			const payload = extractShellCPayload(words.map((t) => t.text));
			if (payload) out.push(...allSegments(payload, depth + 1));
		}
	}
	return out;
}
