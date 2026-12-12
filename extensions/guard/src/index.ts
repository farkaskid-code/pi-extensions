/**
 * guard extension — bash safety enforcement
 *
 * Intercepts `bash` tool calls and screens the command before execution.
 * Registers zero tools, adds nothing to the system prompt, touches no TUI
 * surface: pure `tool_call` interception, zero token cost.
 *
 * Two tiers:
 * - Tier 1 (hard block, never prompts): commands with no legitimate agent
 *   use — rm --no-preserve-root, recursive deletes of critical paths (/ , /home,
 *   $HOME, /usr, /etc, ...), mkfs, dd to block devices, shutdown/reboot,
 *   fork bombs, and curl/wget piped into a shell.
 * - Tier 2 (interactive confirm): risky-but-plausible commands — sudo,
 *   recursive rm of non-critical paths outside /tmp, truncate, git reset --hard / clean -f /
 *   checkout -- / restore / branch -D / push --force, chmod/chown -R, chmod
 *   777, kill -9 / pkill / killall, package removals. Denied in headless
 *   sessions (fail closed).
 *
 * Recursive deletes whose targets are all concrete paths inside /tmp — no
 * globs, no trailing slash, no "." or ".." components — are allowed without a
 * prompt (routine temp cleanup) and reported with a notification instead.
 *
 * Matching is positional, not substring: commands are split on shell
 * separators (; && || | |& & newline) while respecting quotes, each segment is
 * unwrapped (VAR=..., sudo/doas, command/exec/nohup/time/timeout/nice/xargs/env,
 * bash -c payloads, absolute paths reduced to their basename), and rules match
 * the command's leading tokens. `rg "rm -rf"` passes; `bash -c "rm -rf x"` and
 * `bash -lc "rm -rf x"` are caught.
 *
 * Escape hatch: `!` user commands (user_bash) are never guarded — they are
 * the user's own keystrokes.
 *
 * Limitations (safety net, not sandbox): no detection inside scripts run
 * wholesale (`./deploy.sh`), `find -delete`, command substitution, or
 * `git checkout <file>` without `--`. Block reasons steer the model toward
 * safer alternatives instead of dead-ending it.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const WRAPPERS = new Set([
	"command", "exec", "nohup", "time", "timeout", "nice", "ionice", "stdbuf",
	"setsid", "chronic", "builtin", "xargs", "env",
]);
const WRAPPER_ARG_FLAGS: Record<string, Set<string>> = {
	timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
	nice: new Set(["-n", "--adjustment"]),
	ionice: new Set(["-c", "--class", "-n", "--classdata", "-p", "-P", "-u"]),
	stdbuf: new Set(["-i", "--input", "-o", "--output", "-e", "--error"]),
	env: new Set(["-u", "--unset", "-C", "--chdir"]),
	xargs: new Set([
		"-a", "--arg-file", "-d", "--delimiter", "-E", "-I",
		"-L", "--max-lines", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars",
	]),
};
const PRIV = new Set(["sudo", "doas"]);
const PRIV_ARG_FLAGS = new Set([
	"-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U", "-T",
	"--user", "--group", "--prompt", "--host", "--role", "--type", "--other-user", "--command-timeout",
]);
const SHELL_ARG_FLAGS = new Set(["-o", "+o", "-O", "+O"]);
const GIT_GLOBAL_ARG_FLAGS = new Set([
	"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--exec-path",
]);
const SYSTEMCTL_ARG_FLAGS = new Set(["-H", "--host", "-M", "--machine", "-t", "--type", "-p", "--property"]);
const PKG_ARG_FLAGS = new Set(["-o", "-t", "-c", "-C", "--target-release", "--option", "--prefix", "--cwd", "--dir"]);
const DURATION_RE = /^\d+(?:\.\d+)?[smhd]?$/;
const MAX_UNWRAP_DEPTH = 4;

/** `/bin/rm` -> `rm`, `./rm` -> `rm`. */
const base = (w: string) => w.slice(w.lastIndexOf("/") + 1) || w;

/** `-c`, `-lc`, `-ec`, ... (a short-flag cluster containing c). */
const isDashC = (w: string | undefined) => !!w && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w);

/** Re-quote tokens containing whitespace or quotes so `tokenize()` round-trips cleanly. */
const joinWords = (words: string[]) =>
	words.map((w) => (/[\s"'\\]/.test(w) ? JSON.stringify(w) : w)).join(" ");

/** Drop leading option flags (and their args), env assignments, and optional timeout duration. */
function skipFlags(words: string[], argFlags?: Set<string>, allowDuration = false): string[] {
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
function unwrapWrapper(head: string, rest: string[]): string[] {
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
function extractShellCPayload(words: string[]): string | null {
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

/** Absolute paths (and glob expansions of them) whose recursive deletion is unrecoverable. */
const CRITICAL_TARGET =
	/^(\/|\/\*|~|~\/?|~\/\*|\$HOME\/?|\$\{HOME\}\/?|\$HOME\/\*|\/(home|root|usr|etc|var|boot|bin|sbin|lib|lib64|opt|srv|dev|proc|sys|mnt|media)(\/\*?)?)$/;

interface Rule {
	label: string;
	tier: 1 | 2;
	match: (cmd: string) => boolean;
}

/** Extract the first non-flag subcommand token and its trailing args. */
function subcommand(c: string, argFlags?: Set<string>): { cmd: string; sub: string; args: string[] } | null {
	const t = tokenize(c);
	if (!t.length) return null;
	let i = 1;
	while (i < t.length) {
		const w = t[i];
		if (w === "--") return null;
		if (w.startsWith("-")) {
			i += argFlags?.has(w) ? 2 : 1;
			continue;
		}
		return { cmd: t[0], sub: w, args: t.slice(i + 1) };
	}
	return null;
}

/** Return the non-flag positional arguments of a command (respecting `--`). */
function positionalArgs(c: string): string[] {
	const out: string[] = [];
	let endOfFlags = false;
	for (const a of tokenize(c).slice(1)) {
		if (!endOfFlags && a === "--") {
			endOfFlags = true;
			continue;
		}
		if (!endOfFlags && a.startsWith("-")) continue;
		out.push(a);
	}
	return out;
}

/** Return the flag tokens of a command before `--`. */
function flagArgs(c: string): string[] {
	const out: string[] = [];
	for (const a of tokenize(c).slice(1)) {
		if (a === "--") break;
		if (a.startsWith("-")) out.push(a);
	}
	return out;
}

function isRecursiveRm(c: string): boolean {
	return flagArgs(c).some((a) => a === "--recursive" || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a));
}

const TMP_ROOT = "/tmp/";

/**
 * A concrete path strictly inside /tmp. Globs are rejected because the shell
 * expands them through symlinks; a trailing slash or a "."/".." component is
 * rejected because the kernel resolves those through symlinks too, so
 * `rm -rf /tmp/x/` with `x -> ~` would delete the home directory.
 */
const isPlainTmpPath = (a: string) =>
	a.startsWith(TMP_ROOT) &&
	a.length > TMP_ROOT.length &&
	!a.endsWith("/") &&
	!/[*?[\]{}]/.test(a) &&
	!a.split("/").some((p) => p === "." || p === "..");

/** Every target is a concrete /tmp path (not /tmp itself, no globs, no symlink tricks). */
function onlyTempTargets(c: string): boolean {
	const args = positionalArgs(c);
	return args.length > 0 && args.every(isPlainTmpPath);
}

/** `rm -r[f] <only concrete /tmp paths>` — routine temp cleanup, no prompt. */
const isTempCleanup = (c: string) =>
	/^rm\b/.test(c) && isRecursiveRm(c) && onlyTempTargets(c);

// Effective commands only — each string is one command at a command position
// (wrappers unwrapped, env assignments stripped), so /^token/ is safe.
const RULES: Rule[] = [
	// Tier 1 — hard block
	{
		label: "rm --no-preserve-root or recursive delete of a critical path",
		tier: 1,
		match: (c) => {
			if (!/^rm\b/.test(c)) return false;
			if (flagArgs(c).includes("--no-preserve-root")) return true;
			return isRecursiveRm(c) && positionalArgs(c).some((a) => CRITICAL_TARGET.test(a));
		},
	},
	{ label: "mkfs (filesystem creation)", tier: 1, match: (c) => /^mkfs(\.\w+)?\b/.test(c) },
	{
		label: "dd writing to a block device",
		tier: 1,
		match: (c) => /^dd\b/.test(c) && tokenize(c).slice(1).some((a) => /^of=\/dev\/(?!null)/.test(a)),
	},
	{ label: "power control (shutdown/reboot/halt)", tier: 1, match: (c) => /^(shutdown|reboot|poweroff|halt)\b/.test(c) },
	{
		label: "power control via systemctl",
		tier: 1,
		match: (c) => {
			const sc = subcommand(c, SYSTEMCTL_ARG_FLAGS);
			return sc?.cmd === "systemctl" && (sc.sub === "poweroff" || sc.sub === "reboot" || sc.sub === "halt");
		},
	},

	// Tier 2 — confirm
	{ label: "sudo/doas", tier: 2, match: (c) => /^(sudo|doas)\b/.test(c) },
	{
		label: "recursive delete",
		tier: 2,
		match: (c) => /^rm\b/.test(c) && isRecursiveRm(c) && !onlyTempTargets(c),
	},
	{ label: "truncate", tier: 2, match: (c) => /^truncate\b/.test(c) },
	{
		label: "git reset --hard",
		tier: 2,
		match: (c) => {
			const sc = subcommand(c, GIT_GLOBAL_ARG_FLAGS);
			return sc?.cmd === "git" && sc.sub === "reset" && sc.args.includes("--hard");
		},
	},
	{
		label: "git clean with force",
		tier: 2,
		match: (c) => {
			const sc = subcommand(c, GIT_GLOBAL_ARG_FLAGS);
			return (
				sc?.cmd === "git" &&
				sc.sub === "clean" &&
				sc.args.some((a) => a === "--force" || /^-[a-zA-Z]*f/.test(a))
			);
		},
	},
	{
		label: "git checkout discarding worktree changes",
		tier: 2,
		match: (c) => {
			const sc = subcommand(c, GIT_GLOBAL_ARG_FLAGS);
			return (
				sc?.cmd === "git" &&
				sc.sub === "checkout" &&
				(sc.args.includes("--") || sc.args[sc.args.length - 1] === ".")
			);
		},
	},
	{
		label: "git restore (discards changes)",
		tier: 2,
		match: (c) => {
			const sc = subcommand(c, GIT_GLOBAL_ARG_FLAGS);
			return sc?.cmd === "git" && sc.sub === "restore";
		},
	},
	{
		label: "git branch -D",
		tier: 2,
		match: (c) => {
			const sc = subcommand(c, GIT_GLOBAL_ARG_FLAGS);
			return sc?.cmd === "git" && sc.sub === "branch" && sc.args.some((a) => /^-\w*D/.test(a));
		},
	},
	{
		label: "git push force",
		tier: 2,
		match: (c) => {
			const sc = subcommand(c, GIT_GLOBAL_ARG_FLAGS);
			return (
				sc?.cmd === "git" &&
				sc.sub === "push" &&
				sc.args.some((a) => a === "--force" || /^-[a-zA-Z]*f$/.test(a))
			);
		},
	},
	{
		label: "chmod/chown -R",
		tier: 2,
		match: (c) => /^(chmod|chown)\b/.test(c) && flagArgs(c).some((a) => /^-\w*R/.test(a) || a === "--recursive"),
	},
	{ label: "chmod/chown 777", tier: 2, match: (c) => /^(chmod|chown)\b/.test(c) && /\b0?777\b/.test(c) },
	{
		label: "kill -9 / SIGKILL",
		tier: 2,
		match: (c) => /^kill\b/.test(c) && (/\s-(9|KILL|SIGKILL)\b/.test(c) || /\s-s\s*(9|KILL|SIGKILL)\b/.test(c)),
	},
	{ label: "pkill/killall", tier: 2, match: (c) => /^(pkill|killall)\b/.test(c) },
	{
		label: "package removal",
		tier: 2,
		match: (c) => {
			const t = tokenize(c);
			if (!t.length) return false;
			if (t[0] === "pacman") return flagArgs(c).some((a) => /^-[a-zA-Z]*R/.test(a));
			if (t[0] === "rpm") return flagArgs(c).some((a) => a === "-e" || a === "--erase");
			const sc = subcommand(c, PKG_ARG_FLAGS);
			if (!sc) return false;
			if (/^(dnf|yum|apt|apt-get|zypper)$/.test(sc.cmd)) {
				return ["remove", "erase", "autoremove", "purge", "rm"].includes(sc.sub);
			}
			if (/^(npm|pnpm|yarn|bun)$/.test(sc.cmd)) {
				return ["uninstall", "remove", "rm"].includes(sc.sub);
			}
			return /^pip3?$/.test(sc.cmd) && sc.sub === "uninstall";
		},
	},
];

/** Quote-aware tokenizer: splits on whitespace, keeps quoted spans as one token, strips quotes. */
function tokenize(s: string): string[] {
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

interface Segment {
	text: string;
	/** Separator that ended the previous segment ("" for the first). */
	sep: string;
}

/** Quote-aware split on ; && || | & and newlines; remembers the separator before each segment. */
function splitSegments(s: string): Segment[] {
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
		if (c === ";" || c === "|" || c === "&") {
			let sep = c;
			if ((c === "|" || c === "&") && s[i + 1] === c) {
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

/** Strip env assignments, privilege escalators and wrappers down to the command words. */
function unwrapPrefix(words: string[]): string[] {
	let w = words;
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

/** Unwrap wrappers and `shell -c` payloads down to effective command strings. */
function effectiveCommandsFromWords(words: string[], depth = 0): string[] {
	if (depth > MAX_UNWRAP_DEPTH) return words.length ? [joinWords(words)] : [];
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

function effectiveCommands(segment: string): string[] {
	return effectiveCommandsFromWords(tokenize(segment));
}

/** Collect segments at all nesting levels, for cross-segment checks (pipes to shells). */
function allSegments(raw: string, depth = 0): Segment[] {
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

const FORK_BOMB = /:\(\)\s*\{[^}]*\|:&\s*\}/;
const FETCHER = /\b(curl|wget)\b/;

/** Tier 1 checks that span segments or the raw command. Returns a label or null. */
function structuralChecks(raw: string): string | null {
	if (FORK_BOMB.test(raw)) return "fork bomb";
	const segs = allSegments(raw);
	for (let i = 0; i < segs.length; i++) {
		// Only a real pipe feeds a shell: `curl ... | bash`. `curl -o f && bash f` is a
		// legitimate download-then-run pattern and must pass.
		if (segs[i].sep !== "|" && segs[i].sep !== "|&") continue;
		const words = unwrapPrefix(tokenize(segs[i].text));
		if (!words.length || !SHELLS.has(words[0])) continue;
		// Walk backwards only through the pipeline feeding this shell.
		for (let j = i; j > 0 && (segs[j].sep === "|" || segs[j].sep === "|&"); j--) {
			if (FETCHER.test(segs[j - 1].text)) return "remote script piped into a shell";
		}
	}
	return null;
}

const snippet = (s: string) => (s.length > 300 ? s.slice(0, 300) + "…" : s);

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;
		const raw = String((event.input as { command?: unknown }).command ?? "");
		if (!raw.trim()) return undefined;

		const hardLabel = structuralChecks(raw);
		if (hardLabel) {
			return {
				block: true,
				reason: `Blocked by guard (${hardLabel}). This command class is hard-blocked by policy. If it is genuinely required, the user must run it directly with "! ${snippet(raw)}", or choose a safer alternative.`,
			};
		}

		const commands: string[] = [];
		for (const { text } of allSegments(raw)) commands.push(...effectiveCommands(text));

		for (const rule of RULES) {
			if (rule.tier !== 1) continue;
			if (commands.some((c) => rule.match(c))) {
				return {
					block: true,
					reason: `Blocked by guard (${rule.label}). This command class is hard-blocked by policy. If it is genuinely required, the user must run it directly with "! ${snippet(raw)}", or choose a safer alternative.`,
				};
			}
		}
		const softLabels: string[] = [];
		for (const rule of RULES) {
			if (rule.tier !== 2) continue;
			if (commands.some((c) => rule.match(c))) softLabels.push(rule.label);
		}
		if (softLabels.length === 0) {
			// Nothing to confirm — but say so when a /tmp cleanup was auto-allowed.
			if (ctx.hasUI && commands.some(isTempCleanup)) {
				ctx.ui.notify(`guard: auto-allowed ${snippet(raw)}`, "info");
			}
			return undefined;
		}
		const softLabel = softLabels.join(", ");

		if (!ctx.hasUI) {
			return {
				block: true,
				reason: `Blocked by guard (${softLabel}): non-interactive session, confirmation unavailable. If needed, the user can run it directly with "! ${snippet(raw)}".`,
			};
		}

		const choice = await ctx.ui.select(
			`⚠️ guard: ${softLabel}\n\n  ${snippet(raw)}\n\nAllow?`,
			["Allow", "Block"],
		);
		if (choice === "Allow") return undefined;
		return {
			block: true,
			reason: `Blocked by guard (${softLabel}): the user declined. Do not retry this command or close variants; find a safer approach or ask the user.`,
		};
	});
}