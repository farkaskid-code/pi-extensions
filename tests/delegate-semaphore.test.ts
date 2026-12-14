import { describe, expect, it } from "vitest";
import { Semaphore } from "../extensions/delegate/src/lib/semaphore.ts";

describe("Semaphore", () => {
  it("serializes acquires when limit is 1 and makes release idempotent", async () => {
    const sem = new Semaphore(1);
    const order: string[] = [];

    const r1 = await sem.acquire();
    order.push("a1");
    expect(sem.active).toBe(1);

    const p2 = sem.acquire().then((r2) => {
      order.push("a2");
      return r2;
    });
    expect(sem.queued).toBe(1);

    // Double release must not over-decrement active count.
    r1();
    r1();
    const r2 = await p2;
    expect(sem.active).toBe(1);
    expect(order).toEqual(["a1", "a2"]);
    r2();
    expect(sem.active).toBe(0);
  });

  it("rejects immediately or while queued when aborted without leaking permits", async () => {
    const sem = new Semaphore(1);
    const r1 = await sem.acquire();

    const ac = new AbortController();
    const queued = sem.acquire(ac.signal);
    expect(sem.queued).toBe(1);
    ac.abort();
    await expect(queued).rejects.toThrow(/aborted/i);
    expect(sem.queued).toBe(0);

    // Next waiter still acquires normally once r1 releases.
    const next = sem.acquire();
    r1();
    const r2 = await next;
    expect(sem.active).toBe(1);
    r2();
    expect(sem.active).toBe(0);
  });

  it("drains queued waiters when limit is raised dynamically", async () => {
    const sem = new Semaphore(1);
    const r1 = await sem.acquire();
    const p2 = sem.acquire();
    expect(sem.queued).toBe(1);

    sem.setLimit(2);
    const r2 = await p2;
    expect(sem.active).toBe(2);
    expect(sem.queued).toBe(0);
    r1();
    r2();
    expect(sem.active).toBe(0);
  });
});
