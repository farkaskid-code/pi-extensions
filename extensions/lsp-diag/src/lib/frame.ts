import { BufferQueue } from "./buffer-queue.ts";
import { MAX_HEADER_BYTES, MAX_MESSAGE_BYTES } from "./limits.ts";

/** One outcome per framed message produced by a `feed` call. */
export type FrameOutcome =
  | { type: "message"; msg: unknown }
  | { type: "malformed" }
  | { type: "error"; reason: string };

/**
 * Incremental LSP base-protocol framing: `Content-Length` headers plus JSON
 * bodies, fed in arbitrary chunk boundaries. A protocol error (oversized or
 * missing `Content-Length`) is terminal and reported as an `error` outcome;
 * the caller evicts the client. An unparseable body is reported as
 * `malformed` and parsing continues with the next frame, so the stream never
 * desyncs.
 */
export class LspFrameParser {
  private readonly buffer = new BufferQueue();

  feed(chunk: Buffer): FrameOutcome[] {
    const outcomes: FrameOutcome[] = [];
    this.buffer.push(chunk);
    for (;;) {
      const searchLimit = Math.min(this.buffer.length, MAX_HEADER_BYTES);
      const head = this.buffer.peek(searchLimit);
      if (!head) return outcomes;
      const headerEnd = head.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (this.buffer.length > MAX_HEADER_BYTES) {
          outcomes.push({ type: "error", reason: "LSP protocol error: header too large" });
        }
        return outcomes;
      }

      const header = head.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        outcomes.push({ type: "error", reason: "LSP protocol error: missing Content-Length" });
        return outcomes;
      }

      const len = Number.parseInt(match[1], 10);
      if (!Number.isFinite(len) || len < 0 || len > MAX_MESSAGE_BYTES) {
        outcomes.push({ type: "error", reason: "LSP protocol error: invalid Content-Length" });
        return outcomes;
      }

      const bodyStart = headerEnd + 4;
      const total = bodyStart + len;
      if (this.buffer.length < total) return outcomes;
      const frame = this.buffer.peek(total);
      if (!frame) return outcomes;
      const body = frame.subarray(bodyStart, total).toString("utf8");
      this.buffer.consume(total);

      let msg: unknown;
      try {
        msg = JSON.parse(body);
      } catch {
        // Ignore a malformed message and keep parsing the rest.
        outcomes.push({ type: "malformed" });
        continue;
      }
      outcomes.push({ type: "message", msg });
    }
    return outcomes;
  }

  reset(): void {
    this.buffer.clear();
  }
}