/**
 * Opt-in diagnostics. Set `PI_UI_CHANGES_DEBUG` to a file path, or to `1` for a
 * file in the temp directory, to record errors this extension swallows. Off by
 * default so a healthy session writes nothing.
 */

import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEBUG_TARGET = process.env.PI_UI_CHANGES_DEBUG;

/** Minimum gap between identical diagnostics, so a failing render cannot flood the log. */
const DEBUG_REPEAT_MS = 5000;
const debugLastLogged = new Map<string, number>();

export function debugLog(scope: string, error: unknown): void {
	if (!DEBUG_TARGET) return;
	try {
		const now = Date.now();
		const last = debugLastLogged.get(scope);
		if (last !== undefined && now - last < DEBUG_REPEAT_MS) return;
		debugLastLogged.set(scope, now);
		const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		const target = DEBUG_TARGET === "1" ? join(tmpdir(), "pi-ui-changes.log") : DEBUG_TARGET;
		appendFileSync(target, `${new Date().toISOString()} ${scope}: ${detail}\n`);
	} catch {
		// Diagnostics must never break rendering.
	}
}