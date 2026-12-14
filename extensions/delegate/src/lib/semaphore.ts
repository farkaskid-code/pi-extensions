/**
 * Pure abort-aware concurrency limiter (Semaphore) used to bound concurrent
 * worker processes (default 1 to protect local KV-cache servers like strata).
 */

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class Semaphore {
  private maxPermits: number;
  private activeCount = 0;
  private readonly queue: Waiter[] = [];

  constructor(maxPermits: number) {
    this.maxPermits = Math.max(1, Math.trunc(maxPermits));
  }

  get limit(): number {
    return this.maxPermits;
  }

  get active(): number {
    return this.activeCount;
  }

  get queued(): number {
    return this.queue.length;
  }

  /** Update concurrency limit dynamically (e.g. when config changes). */
  setLimit(next: number): void {
    this.maxPermits = Math.max(1, Math.trunc(next));
    this.drain();
  }

  private drain(): void {
    while (this.activeCount < this.maxPermits && this.queue.length > 0) {
      const waiter = this.queue.shift()!;
      if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
      this.activeCount++;
      waiter.resolve();
    }
  }

  /**
   * Acquire a permit and return an idempotent release function. Rejects if
   * `signal` aborts while queued (without consuming a permit).
   */
  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new Error("Delegation aborted while waiting for worker slot"));
    }

    const makeRelease = (): (() => void) => {
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drain();
      };
    };

    if (this.activeCount < this.maxPermits) {
      this.activeCount++;
      return Promise.resolve(makeRelease());
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: () => resolve(makeRelease()),
        reject,
        signal,
      };
      if (signal) {
        waiter.onAbort = () => {
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            reject(new Error("Delegation aborted while waiting for worker slot"));
          }
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }
}
