/** Text sanitizing and truncation shared by the metrics, tool, and chip renderers. */

import { truncateToWidth } from "@earendil-works/pi-tui";

/** Collapse arbitrary text to a single safe line. */
export function sanitizeLine(text: string): string {
	if (typeof text !== "string") return "";
	return text
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
		.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Truncate plain text without leaving ANSI resets inside styled strings. */
export function truncatePlain(text: string, maxWidth: number, ellipsis = "…"): string {
	return truncateToWidth(sanitizeLine(text), maxWidth, ellipsis).replace(/\x1b\[[0-9;]*m/g, "");
}

/** Remove ANSI escapes, control characters, and bidi overrides while keeping newlines and tabs. */
export function stripAnsi(text: string): string {
	return text
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
		.replace(/\r/g, "")
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}