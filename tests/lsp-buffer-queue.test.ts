import { describe, expect, it } from "vitest";
import { BufferQueue } from "../extensions/lsp-diag/src/lib/buffer-queue.ts";

describe("BufferQueue", () => {
	it("tracks length across pushes", () => {
		const queue = new BufferQueue();
		expect(queue.length).toBe(0);
		queue.push(Buffer.from("abc"));
		queue.push(Buffer.from("de"));
		expect(queue.length).toBe(5);
	});

	it("ignores empty chunks", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.alloc(0));
		expect(queue.length).toBe(0);
	});

	it("peeks within a single chunk", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("abcdef"));
		expect(queue.peek(3)?.toString()).toBe("abc");
	});

	it("peeks across chunk boundaries", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("ab"));
		queue.push(Buffer.from("cd"));
		queue.push(Buffer.from("ef"));
		expect(queue.peek(6)?.toString()).toBe("abcdef");
		expect(queue.peek(3)?.toString()).toBe("abc");
	});

	it("returns undefined when fewer than n bytes are queued", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("ab"));
		expect(queue.peek(3)).toBeUndefined();
	});

	it("returns an empty buffer for peek(0)", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("ab"));
		expect(queue.peek(0)).toEqual(Buffer.alloc(0));
	});

	it("consumes partially and fully", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("abcdef"));
		queue.consume(2);
		expect(queue.length).toBe(4);
		expect(queue.peek(4)?.toString()).toBe("cdef");
		queue.consume(4);
		expect(queue.length).toBe(0);
	});

	it("clamps consume to the queued size", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("ab"));
		queue.consume(10);
		expect(queue.length).toBe(0);
		queue.push(Buffer.from("cd"));
		expect(queue.peek(2)?.toString()).toBe("cd");
	});

	it("stays correct through many push/consume cycles (compaction)", () => {
		const queue = new BufferQueue();
		let expected = "";
		for (let i = 0; i < 200; i++) {
			const chunk = Buffer.from(`chunk${i};`);
			queue.push(chunk);
			expected += chunk.toString();
			const take = Math.min(3, queue.length);
			queue.consume(take);
			expected = expected.slice(take);
			const n = Math.min(queue.length, 32);
			expect(queue.peek(n)?.toString()).toBe(expected.slice(0, n));
		}
	});

	it("clear empties the queue", () => {
		const queue = new BufferQueue();
		queue.push(Buffer.from("abc"));
		queue.clear();
		expect(queue.length).toBe(0);
		expect(queue.peek(1)).toBeUndefined();
	});
});