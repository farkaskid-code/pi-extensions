/** Exponential-backoff retry bookkeeping for failed LSP clients. */

import { PERMANENT_RETRY_MS, RETRY_BASE_MS, RETRY_MAX_MS } from "./limits.ts";

export interface FailureRecord {
  attempts: number;
  retryAt: number;
}

export function retryDelayMs(attempts: number, permanent = false): number {
  // A rejected `initialize` means the server is misconfigured, not flaky:
  // retrying every minute would only repeat the same failure.
  if (permanent) return PERMANENT_RETRY_MS;
  return Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
}

export class FailureTracker {
  private readonly records = new Map<string, FailureRecord>();

  schedule(key: string, permanent = false, now = Date.now()): void {
    const attempts = (this.records.get(key)?.attempts ?? 0) + 1;
    this.records.set(key, { attempts, retryAt: now + retryDelayMs(attempts, permanent) });
  }

  /** True while the backoff window for `key` is still active. */
  blocked(key: string, now = Date.now()): boolean {
    const record = this.records.get(key);
    return !!record && record.retryAt > now;
  }

  clear(key: string): void {
    this.records.delete(key);
  }

  reset(): void {
    this.records.clear();
  }
}