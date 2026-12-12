import { describe, expect, it } from "vitest";
import { LspFrameParser, type FrameOutcome } from "../extensions/lsp-diag/src/lib/frame.ts";
import { MAX_HEADER_BYTES, MAX_MESSAGE_BYTES } from "../extensions/lsp-diag/src/lib/limits.ts";

function frame(msg: unknown): Buffer {
	const body = JSON.stringify(msg);
	return Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, "utf8");
}

describe("LspFrameParser", () => {
	it("parses a single framed message", () => {
		const parser = new LspFrameParser();
		const outcomes = parser.feed(frame({ jsonrpc: "2.0", id: 1, method: "initialize" }));
		expect(outcomes).toHaveLength(1);
		expect(outcomes[0]).toEqual({
			type: "message",
			msg: { jsonrpc: "2.0", id: 1, method: "initialize" },
		});
	});

	it("waits for a partial frame and completes it on the next feed", () => {
		const parser = new LspFrameParser();
		const full = frame({ method: "textDocument/publishDiagnostics" });
		const split = 10;
		expect(parser.feed(full.subarray(0, split))).toEqual([]);
		expect(parser.feed(full.subarray(split))).toHaveLength(1);
	});

	it("parses several messages delivered in one chunk", () => {
		const parser = new LspFrameParser();
		const outcomes = parser.feed(Buffer.concat([frame({ a: 1 }), frame({ b: 2 })]));
		expect(outcomes.map((outcome) => outcome.type)).toEqual(["message", "message"]);
	});

	it("skips a malformed body without desyncing the stream", () => {
		const parser = new LspFrameParser();
		const broken = Buffer.from("Content-Length: 8\r\n\r\nnot json", "utf8");
		const outcomes = parser.feed(Buffer.concat([broken, frame({ ok: true })]));
		expect(outcomes.map((outcome) => outcome.type)).toEqual(["malformed", "message"]);
		expect(outcomes[1]).toMatchObject({ type: "message", msg: { ok: true } });
	});

	it("accepts a case-insensitive header and extra headers", () => {
		const parser = new LspFrameParser();
		const raw = Buffer.from("Content-Type: x\r\ncontent-length: 2\r\n\r\n{}", "utf8");
		const outcomes = parser.feed(raw);
		expect(outcomes).toEqual([{ type: "message", msg: {} }]);
	});

	it("reports a missing Content-Length as a terminal error", () => {
		const parser = new LspFrameParser();
		const outcomes = parser.feed(Buffer.from("X-Foo: 1\r\n\r\n{}", "utf8"));
		expect(outcomes).toEqual([
			{ type: "error", reason: "LSP protocol error: missing Content-Length" },
		]);
	});

	it("reports an oversized header as a terminal error", () => {
		const parser = new LspFrameParser();
		const outcomes = parser.feed(Buffer.alloc(MAX_HEADER_BYTES + 1, 0x61));
		expect(outcomes).toEqual([
			{ type: "error", reason: "LSP protocol error: header too large" },
		]);
	});

	it("reports an invalid Content-Length as a terminal error", () => {
		const parser = new LspFrameParser();
		const outcomes = parser.feed(
			Buffer.from(`Content-Length: ${MAX_MESSAGE_BYTES + 1}\r\n\r\n`, "utf8"),
		);
		expect(outcomes).toEqual([
			{ type: "error", reason: "LSP protocol error: invalid Content-Length" },
		]);
	});

	it("reset discards partial data", () => {
		const parser = new LspFrameParser();
		const full = frame({ a: 1 });
		parser.feed(full.subarray(0, 5));
		parser.reset();
		const outcomes = parser.feed(full);
		expect(outcomes).toHaveLength(1);
		expect(outcomes[0]).toMatchObject({ type: "message", msg: { a: 1 } });
	});

	it("returns no outcomes for empty chunks", () => {
		const parser = new LspFrameParser();
		const outcomes: FrameOutcome[] = parser.feed(Buffer.alloc(0));
		expect(outcomes).toEqual([]);
	});
});