/**
 * Replace the static "Thinking..." label with a computed one, per message.
 *
 * `ctx.ui.setHiddenThinkingLabel()` cannot do this: it is a global setter that stamps the
 * same string onto every assistant message in the chat. `updateContent` runs per component
 * with that component's own message, so each block keeps its own numbers.
 *
 * This module is side-effect free on import; {@link applyThinkingLabel} is applied from
 * index.ts at load so a pi upgrade that renames `updateContent` cannot take the
 * extension down.
 */

import { formatDuration, formatTokens } from "../lib/metrics.ts";
import { PATCH_OWNER } from "./owner.ts";

/** How long each dot phase of the active thinking label lasts. */
const THINKING_DOT_MS = 300;

/** Measured thinking time per assistant message, keyed by the message's start timestamp. */
const thinkingDurations = new Map<number, number>();

/** Start of the thinking run currently streaming, if one is open. */
let liveThinkingStart: number | null = null;

/** The parts of an assistant message this extension reads. */
interface ThinkingMessage {
	content: Array<{ type: string }>;
	timestamp: number;
	usage?: { reasoning?: number };
}

function asThinkingMessage(message: unknown): ThinkingMessage | undefined {
	if (!message || typeof message !== "object") return undefined;
	const record = message as { content?: unknown; timestamp?: unknown };
	if (!Array.isArray(record.content) || typeof record.timestamp !== "number") return undefined;
	return record as ThinkingMessage;
}

/**
 * The label for a collapsed thinking block. While a run is streaming the dots are the
 * spinner; once it ends the measured duration and the provider's reasoning tokens take
 * over. Tokens only arrive with the final stream chunk, so they appear at `message_end`.
 */
function thinkingLabel(message: ThinkingMessage, streaming: boolean): string | undefined {
	const last = message.content[message.content.length - 1];
	if (streaming && last?.type === "thinking") {
		return `Thinking${".".repeat((Math.floor(Date.now() / THINKING_DOT_MS) % 3) + 1)}`;
	}
	if (!message.content.some((block) => block.type === "thinking")) return undefined;
	const parts = ["Thought"];
	const duration = thinkingDurations.get(message.timestamp);
	if (duration !== undefined && duration > 0) parts.push(formatDuration(duration));
	const tokens = message.usage?.reasoning;
	if (typeof tokens === "number" && tokens > 0) parts.push(`${formatTokens(tokens)} tok`);
	return parts.join(" · ");
}

type UpdateContentMethod = (this: unknown, message: unknown, isStreaming?: boolean) => void;
type PatchedUpdateContent = UpdateContentMethod & { __owner?: object; __original?: UpdateContentMethod };

export function applyThinkingLabel(componentClass: { prototype: object }): boolean {
	const proto = componentClass.prototype as { updateContent: PatchedUpdateContent };
	const current = proto.updateContent;
	if (current.__owner === PATCH_OWNER) return false;
	const original = current.__original ?? current;
	const patched: PatchedUpdateContent = function (this: unknown, message: unknown, isStreaming?: boolean) {
		const parsed = asThinkingMessage(message);
		if (parsed) {
			const streaming = isStreaming ?? (this as { isStreaming?: boolean }).isStreaming ?? false;
			const label = thinkingLabel(parsed, streaming);
			if (label !== undefined) (this as { hiddenThinkingLabel?: string }).hiddenThinkingLabel = label;
		}
		return original.call(this, message, isStreaming);
	};
	patched.__owner = PATCH_OWNER;
	patched.__original = original;
	proto.updateContent = patched;
	return true;
}

// Event-handler hooks used by index.ts; the state stays private to this module.

/** Drop all measured thinking durations (session start). */
export function resetThinking(): void {
	thinkingDurations.clear();
	liveThinkingStart = null;
}

/** A new assistant message begins; any stale streaming start is dropped. */
export function clearLiveThinking(): void {
	liveThinkingStart = null;
}

/** A thinking run begins streaming. */
export function startThinking(): void {
	liveThinkingStart = performance.now();
}

/** A thinking run ends; record the measured duration against the message timestamp. */
export function endThinking(timestamp: unknown): void {
	if (liveThinkingStart === null) return;
	const elapsed = performance.now() - liveThinkingStart;
	liveThinkingStart = null;
	if (typeof timestamp !== "number") return;
	thinkingDurations.set(timestamp, (thinkingDurations.get(timestamp) ?? 0) + elapsed);
}