import { describe, expect, it } from "vitest";
import { SerialQueue, waitForInit } from "../extensions/lsp-diag/src/lib/async.ts";

describe("SerialQueue", () => {
	it("runs tasks for the same key in order", async () => {
		const queue = new SerialQueue();
		const order: string[] = [];
		const task = (name: string, ms: number) => async () => {
			order.push(`start:${name}`);
			await new Promise((resolve) => setTimeout(resolve, ms));
			order.push(`end:${name}`);
		};
		await Promise.all([queue.run("k", task("a", 20)), queue.run("k", task("b", 1))]);
		expect(order).toEqual(["start:a", "end:a", "start:b", "end:b"]);
	});

	it("keeps the chain alive when a task rejects", async () => {
		const queue = new SerialQueue();
		const first = queue.run("k", async () => {
			throw new Error("boom");
		});
		const second = queue.run("k", async () => "ok");
		await expect(first).rejects.toThrow("boom");
		await expect(second).resolves.toBe("ok");
	});

	it("runs different keys independently", async () => {
		const queue = new SerialQueue();
		const a = queue.run("a", async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return "a";
		});
		const b = queue.run("b", async () => "b");
		expect(await b).toBe("b");
		expect(await a).toBe("a");
	});

	it("reset does not break subsequent runs", async () => {
		const queue = new SerialQueue();
		queue.run("k", async () => "x");
		queue.reset();
		await expect(queue.run("k", async () => "y")).resolves.toBe("y");
	});
});

describe("waitForInit", () => {
	it("resolves true when initialization finishes in time", async () => {
		await expect(waitForInit(Promise.resolve(), 50)).resolves.toBe(true);
	});

	it("resolves false on timeout without cancelling the work", async () => {
		let finished = false;
		const slow = new Promise<void>((resolve) => {
			setTimeout(() => {
				finished = true;
				resolve();
			}, 30);
		});
		await expect(waitForInit(slow, 5)).resolves.toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(finished).toBe(true);
	});

	it("resolves false when initialization fails", async () => {
		await expect(waitForInit(Promise.reject(new Error("bad")), 50)).resolves.toBe(false);
	});
});