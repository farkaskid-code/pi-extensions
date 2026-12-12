/**
 * Growable byte queue (avoids O(n^2) `Buffer.concat` on every chunk).
 */
export class BufferQueue {
  private chunks: Buffer[] = [];
  private head = 0;
  private size = 0;

  get length(): number {
    return this.size;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  /** Return a view of the first `n` bytes, concatenating only when needed. */
  peek(n: number): Buffer | undefined {
    if (this.size < n) return undefined;
    if (n === 0) return Buffer.alloc(0);
    const first = this.chunks[this.head];
    if (first.length >= n) return first.subarray(0, n);
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    for (let i = this.head; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      const take = Math.min(chunk.length, n - offset);
      chunk.copy(out, offset, 0, take);
      offset += take;
      if (offset === n) break;
    }
    return out;
  }

  consume(n: number): void {
    if (n <= 0) return;
    n = Math.min(n, this.size);
    this.size -= n;
    let remaining = n;
    while (remaining > 0 && this.head < this.chunks.length) {
      const first = this.chunks[this.head];
      if (first.length <= remaining) {
        remaining -= first.length;
        this.head++;
      } else {
        this.chunks[this.head] = first.subarray(remaining);
        remaining = 0;
      }
    }
    // Compact occasionally so the backing array does not grow without bound.
    if (this.head > 0 && (this.head >= 64 || this.head * 2 >= this.chunks.length)) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  clear(): void {
    this.chunks = [];
    this.head = 0;
    this.size = 0;
  }
}