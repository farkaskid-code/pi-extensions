/**
 * Lightweight bash safety rules and tiered command screening.
 *
 * This is a best-effort obvious-mistake guard, not a security boundary.
 * Unusual shell syntax may bypass it; that is an accepted tradeoff for keeping
 * the rules small and low-false-positive.
 *
 * - Tier 1 (block): unrecoverable / destructive classes — never prompted.
 * - Tier 2 (confirm): risky-but-plausible classes — confirm interactively,
 *   fail closed in headless sessions.
 * - Concrete `/tmp/...` recursive deletes (no globs, no `..`) are auto-allowed
 *   with a notification flag.
 */

import { SNIPPET_MAX_CHARS } from "./limits.ts";
import {
	GIT_GLOBAL_ARG_FLAGS,
	PKG_ARG_FLAGS,
	SHELLS,
	SYSTEMCTL_ARG_FLAGS,
	allSegments,
	base,
	effectiveCommands,
	tokenize,
	unwrapHead,
} from "./shell.ts";

/** Absolute paths (and glob expansions of them) whose recursive deletion is unrecoverable. */
export const CRITICAL_TARGET =
	/^(\/|\/\*|~|~\/?|~\/\*|\$HOME\/?|\$HOME\/\*|\$\{HOME\}\/?|\$\{HOME\}\/\*|\/(home|root|usr|etc|var|boot|bin|sbin|lib|lib64|opt|srv|dev|proc|sys|mnt|media)(\/\*?)?)$/;

export const TMP_ROOT = "/tmp/";

const FORK_BOMB = /:\(\)\s*\{[^}]*\|:&\s*\}/;

export interface Rule {
	label: string;
	tier: 1 | 2;
	match: (cmd: string) => boolean;
}

export type ScreenResult =
	| { action: "allow"; tempCleanup: boolean }
	| { action: "block"; tier: 1; label: string; snippet: string }
	| { action: "confirm"; tier: 2; labels: string[]; label: string; snippet: string };

export const snippet = (s: string): string =>
	s.length > SNIPPET_MAX_CHARS ? s.slice(0, SNIPPET_MAX_CHARS) + "…" : s;

/** Extract the first non-flag subcommand token and its trailing args. */
export function subcommand(
	c: string,
	argFlags?: Set<string>,
): { cmd: string; sub: string; args: string[] } | null {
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
export function positionalArgs(c: string): string[] {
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
export function flagArgs(c: string): string[] {
	const out: string[] = [];
	for (const a of tokenize(c).slice(1)) {
		if (a === "--") break;
		if (a.startsWith("-")) out.push(a);
	}
	return out;
}

export function isRecursiveRm(c: string): boolean {
	return flagArgs(c).some(
		(a) => a === "--recursive" || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a),
	);
}

/**
 * A concrete path strictly inside /tmp. Globs and `..` components are rejected;
 * trailing slashes are fine.
 */
export const isPlainTmpPath = (a: string): boolean =>
	a.startsWith(TMP_ROOT) &&
	a.length > TMP_ROOT.length &&
	!/[*?[\]{}]/.test(a) &&
	!a.split("/").includes("..");

/** Every target is a concrete /tmp path (not /tmp itself, no globs, no symlink tricks). */
export function onlyTempTargets(c: string): boolean {
	const args = positionalArgs(c);
	return args.length > 0 && args.every(isPlainTmpPath);
}

/** `rm -r[f] <only concrete /tmp paths>` — routine temp cleanup, no prompt. */
export const isTempCleanup = (c: string): boolean =>
	/^rm\b/.test(c) && isRecursiveRm(c) && onlyTempTargets(c);

// Effective commands only — each string is one command at a command position
// (wrappers unwrapped, env assignments stripped), so /^token/ is safe.
export const RULES: Rule[] = [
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
		match: (c) =>
			/^dd\b/.test(c) && tokenize(c).slice(1).some((a) => /^of=\/dev\/(?!null)/.test(a)),
	},
	{
		label: "power control (shutdown/reboot/halt)",
		tier: 1,
		match: (c) => /^(shutdown|reboot|poweroff|halt)\b/.test(c),
	},
	{
		label: "power control via systemctl",
		tier: 1,
		match: (c) => {
			const sc = subcommand(c, SYSTEMCTL_ARG_FLAGS);
			return (
				sc?.cmd === "systemctl" &&
				(sc.sub === "poweroff" || sc.sub === "reboot" || sc.sub === "halt")
			);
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
		match: (c) =>
			/^(chmod|chown)\b/.test(c) &&
			flagArgs(c).some((a) => /^-\w*R/.test(a) || a === "--recursive"),
	},
	{
		label: "chmod/chown 777",
		tier: 2,
		match: (c) =>
			/^(chmod|chown)\b/.test(c) && /^0?777$/.test(positionalArgs(c)[0] ?? ""),
	},
	{
		label: "kill -9 / SIGKILL",
		tier: 2,
		match: (c) =>
			/^kill\b/.test(c) &&
			(/\s-(9|KILL|SIGKILL)\b/.test(c) || /\s-s\s*(9|KILL|SIGKILL)\b/.test(c)),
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

/** Tier 1 checks that span segments or the raw command. Returns a label or null. */
export function structuralChecks(raw: string): string | null {
	if (FORK_BOMB.test(raw)) return "fork bomb";
	const segs = allSegments(raw);
	for (let i = 1; i < segs.length; i++) {
		// Only a real pipe feeds a shell: `curl ... | bash`. `curl -o f && bash f` is a
		// legitimate download-then-run pattern and must pass.
		if (segs[i].sep !== "|" && segs[i].sep !== "|&") continue;
		const words = unwrapHead(tokenize(segs[i].text));
		if (!words.length || !SHELLS.has(base(words[0]))) continue;
		// Walk backwards only through the pipeline feeding this shell.
		for (let j = i; j > 0 && (segs[j].sep === "|" || segs[j].sep === "|&"); j--) {
			const prev = unwrapHead(tokenize(segs[j - 1].text));
			if (prev.length && /^(curl|wget)$/.test(base(prev[0]))) {
				return "remote script piped into a shell";
			}
		}
	}
	return null;
}

/** Screen a raw bash command string and classify it into allow / block / confirm. */
export function screenCommand(raw: string): ScreenResult {
	if (!raw.trim()) return { action: "allow", tempCleanup: false };

	const hardLabel = structuralChecks(raw);
	if (hardLabel) {
		return { action: "block", tier: 1, label: hardLabel, snippet: snippet(raw) };
	}

	const commands: string[] = [];
	for (const { text } of allSegments(raw)) commands.push(...effectiveCommands(text));

	for (const rule of RULES) {
		if (rule.tier !== 1) continue;
		if (commands.some((c) => rule.match(c))) {
			return { action: "block", tier: 1, label: rule.label, snippet: snippet(raw) };
		}
	}

	const softLabels: string[] = [];
	for (const rule of RULES) {
		if (rule.tier !== 2) continue;
		if (commands.some((c) => rule.match(c))) softLabels.push(rule.label);
	}
	if (softLabels.length === 0) {
		return { action: "allow", tempCleanup: commands.some(isTempCleanup) };
	}

	return {
		action: "confirm",
		tier: 2,
		labels: softLabels,
		label: softLabels.join(", "),
		snippet: snippet(raw),
	};
}

export function formatHardBlockReason(label: string, cmdSnippet: string): string {
	return `Blocked by guard (${label}). This command class is hard-blocked by policy. If it is genuinely required, the user must run it directly with "! ${cmdSnippet}", or choose a safer alternative.`;
}

export function formatHeadlessBlockReason(label: string, cmdSnippet: string): string {
	return `Blocked by guard (${label}): non-interactive session, confirmation unavailable. If needed, the user can run it directly with "! ${cmdSnippet}".`;
}

export function formatDeclinedBlockReason(label: string): string {
	return `Blocked by guard (${label}): the user declined. Do not retry this command or close variants; find a safer approach or ask the user.`;
}
