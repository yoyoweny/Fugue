/**
 * FIFO chunk queue eliminating O(N^2) Buffer.concat copying across multi-chunk WS reads.
 */
export class ChunkedByteBuffer {
  private chunks: Buffer[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private totalBytes = 0;

  get length(): number {
    return this.totalBytes;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) {
      return;
    }
    this.chunks.push(chunk);
    this.totalBytes += chunk.length;
  }

  clear(): void {
    this.chunks = [];
    this.headIndex = 0;
    this.headOffset = 0;
    this.totalBytes = 0;
  }

  peek(maxBytes: number): Buffer {
    const count = Math.min(Math.max(0, maxBytes), this.totalBytes);
    if (count === 0) {
      return Buffer.alloc(0);
    }
    const head = this.chunks[this.headIndex];
    if (!head) {
      return Buffer.alloc(0);
    }
    const headAvailable = head.length - this.headOffset;
    if (count <= headAvailable) {
      return head.subarray(this.headOffset, this.headOffset + count);
    }

    const out = Buffer.allocUnsafe(count);
    let written = 0;
    let idx = this.headIndex;
    let offset = this.headOffset;
    while (written < count && idx < this.chunks.length) {
      const current = this.chunks[idx]!;
      const available = current.length - offset;
      const toCopy = Math.min(available, count - written);
      current.copy(out, written, offset, offset + toCopy);
      written += toCopy;
      idx += 1;
      offset = 0;
    }
    return out;
  }

  consume(byteCount: number): Buffer {
    const count = Math.min(Math.max(0, byteCount), this.totalBytes);
    if (count === 0) {
      return Buffer.alloc(0);
    }
    const head = this.chunks[this.headIndex];
    if (!head) {
      return Buffer.alloc(0);
    }
    const headAvailable = head.length - this.headOffset;
    if (count <= headAvailable) {
      const slice = head.subarray(this.headOffset, this.headOffset + count);
      this.headOffset += count;
      this.totalBytes -= count;
      if (this.headOffset >= head.length) {
        this.headOffset = 0;
        this.headIndex += 1;
        this.compactIfNeeded();
      }
      return slice;
    }

    const out = Buffer.allocUnsafe(count);
    let written = 0;
    while (written < count && this.headIndex < this.chunks.length) {
      const current = this.chunks[this.headIndex]!;
      const available = current.length - this.headOffset;
      const toCopy = Math.min(available, count - written);
      current.copy(out, written, this.headOffset, this.headOffset + toCopy);
      written += toCopy;
      this.totalBytes -= toCopy;
      this.headOffset += toCopy;
      if (this.headOffset >= current.length) {
        this.headOffset = 0;
        this.headIndex += 1;
      }
    }
    this.compactIfNeeded();
    return out;
  }

  private compactIfNeeded(): void {
    if (this.totalBytes === 0) {
      this.chunks = [];
      this.headIndex = 0;
      this.headOffset = 0;
      return;
    }
    if (this.headIndex >= 64 && this.headIndex * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.headIndex);
      this.headIndex = 0;
    }
  }
}
