/**
 * Transcript background overrides: `customMessageBg` is dropped so compaction,
 * branch summaries, and skill blocks read as plain lines, and the user-message
 * panel gets its own mixed-background treatment.
 *
 * The system theme is rebuilt whenever the terminal reports its colors, so this
 * patches the prototype rather than an instance: every current and future theme
 * inherits it, and every other token stays terminal-derived.
 *
 * Re-patching on reload is deliberate. The patched function closes over this module
 * load's overrides, so keeping the previous one would pin the panel to a stale value
 * until pi restarts. Unwrapping through `__original` keeps the chain one deep.
 *
 * The patch lives for the process lifetime: removing the extension needs a restart,
 * not just a reload.
 */

import { Theme, type ExtensionContext, type ThemeAppearance, type ThemeBg } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, mixColors, rgbColor } from "@earendil-works/pi-tui";
import { PATCH_OWNER } from "./owner.ts";

/**
 * Panel backgrounds for the transcript. `customMessageBg` is dropped so compaction,
 * branch summaries, and skill blocks read as plain lines. `null` means transparent.
 * `userMessageBg` is handled separately, in {@link userPanelAnsi}.
 */
const BACKGROUND_OVERRIDES = new Map<ThemeBg, ThemeBg | null>([["customMessageBg", null]]);

/** The escape a theme uses for "no background". */
const DEFAULT_BACKGROUND = "\x1b[49m";

/**
 * How far the user-message panel is pulled from `toolPendingBg` toward the appearance's
 * extreme. The panel is the only filled surface left in the transcript, so it stays a
 * distinct channel; this only dials its weight down.
 *
 * The lever's strength depends on how far the terminal background sits from that extreme,
 * which pi does not expose: a dark terminal at #242933 needs ~0.08, a white one ~0.60 for
 * the same reduction. Past ~0.15 on a dark terminal the panel crosses below the background
 * and reads as a hole, so tune by eye rather than by formula.
 */
const USER_PANEL_MIX: Record<ThemeAppearance, number> = { dark: 0.08, light: 0.6 };

/** Computed panel escapes, one per theme instance. `bg()` is on the render hot path. */
const userPanelCache = new WeakMap<Theme, string>();

/**
 * The user-message panel: `toolPendingBg` mixed toward black (dark themes) or white (light
 * themes), which approximates mixing toward the terminal background. pi resolves that
 * background internally but does not expose it as a token, so this is the closest stand-in.
 */
function userPanelAnsi(theme: Theme): string {
	const cached = userPanelCache.get(theme);
	if (cached !== undefined) return cached;
	const appearance = theme.appearance;
	const extreme = appearance === "light" ? rgbColor(255, 255, 255) : rgbColor(0, 0, 0);
	const mix = USER_PANEL_MIX[appearance] ?? USER_PANEL_MIX.dark;
	const ansi = backgroundAnsi(mixColors(theme.colors.toolPendingBg, extreme, mix), theme.getColorMode());
	userPanelCache.set(theme, ansi);
	return ansi;
}

type BgMethod = (this: Theme, color: ThemeBg, text: string) => string;
type PatchedBgMethod = BgMethod & { __owner?: object; __original?: BgMethod };

/**
 * Apply {@link BACKGROUND_OVERRIDES} and the {@link userPanelAnsi} panel through
 * `Theme.prototype.bg`.
 */
export function applyBackgroundOverrides(themeClass: { prototype: Theme }): boolean {
	const proto = themeClass.prototype as unknown as { bg: PatchedBgMethod };
	const current = proto.bg;
	if (current.__owner === PATCH_OWNER) return false;
	const original = current.__original ?? current;
	const patched: PatchedBgMethod = function (this: Theme, color: ThemeBg, text: string): string {
		if (color === "userMessageBg") return userPanelAnsi(this) + text + DEFAULT_BACKGROUND;
		const override = BACKGROUND_OVERRIDES.get(color);
		if (override === null) return text;
		if (override !== undefined) return original.call(this, override, text);
		return original.call(this, color, text);
	};
	patched.__owner = PATCH_OWNER;
	patched.__original = original;
	proto.bg = patched;
	return true;
}

/**
 * Patch the class pi actually renders with, in case it is a subclass of the imported
 * `Theme`. A pi upgrade that renames `bg` makes this a silent no-op; the extension then
 * renders with the stock theme rather than failing.
 */
export function patchLiveThemeClass(ctx: ExtensionContext): void {
	const liveClass = ctx.ui.theme?.constructor as { prototype: Theme } | undefined;
	if (liveClass && liveClass !== Theme) applyBackgroundOverrides(liveClass);
}