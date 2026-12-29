import { describe, expect, it } from "vitest";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { buildToolStatus, type CompactToolContext } from "../extensions/ui-changes/src/lib/tool-render.ts";
import type { ToolResult } from "../extensions/ui-changes/src/lib/tool-format.ts";

const theme = {
	fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
} as unknown as Theme;

function context(isPartial: boolean): CompactToolContext {
	return {
		args: { task: "do the thing" },
		cwd: "/tmp",
		expanded: false,
		isPartial,
		isError: false,
		durationMs: undefined,
		outputPad: 0,
		state: {},
		lastComponent: undefined,
		invalidate: () => {},
		keyHint: () => "",
	};
}

function result(details: unknown): ToolResult {
	return {
		content: [{ type: "text", text: "worker (Qwen 4 · quick): edit src/a.ts" }],
		details,
	} as ToolResult;
}

describe("buildToolStatus delegate live status", () => {
	it("uses accent for a running partial delegate", () => {
		expect(
			buildToolStatus(
				"delegate",
				result({ status: "running", toolCalls: 3, elapsedMs: 12_000 }),
				{ expanded: false, isPartial: true },
				theme,
				context(true),
			),
		).toBe("<accent>3 tools · 12.0s</accent>");
	});

	it("keeps queued partial delegate dim", () => {
		expect(
			buildToolStatus(
				"delegate",
				result({ status: "queued", toolCalls: 3, elapsedMs: 12_000 }),
				{ expanded: false, isPartial: true },
				theme,
				context(true),
			),
		).toBe("<dim>queued</dim>");
	});

	it("keeps non-running partial delegate dim", () => {
		expect(
			buildToolStatus(
				"delegate",
				result({ toolCalls: 2, elapsedMs: 12_000 }),
				{ expanded: false, isPartial: true },
				theme,
				context(true),
			),
		).toBe("<dim>2 tools · 12.0s</dim>");
	});

	it("keeps completed delegate success styling unchanged", () => {
		expect(
			buildToolStatus(
				"delegate",
				result({ status: "ok", toolCalls: 3, elapsedMs: 12_000 }),
				{ expanded: false, isPartial: false },
				theme,
				context(false),
			),
		).toBe("<success>✓</success> <dim>3 tools · 12.0s</dim>");
	});
});
