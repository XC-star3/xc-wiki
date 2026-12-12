import type { TelemetryKind } from '@xc-wiki/xc-core';

export interface QueuedItem<T> {
  kind: TelemetryKind;
  generation: number;
  task: T;
}

/**
 * Per-sensor-kind capacity=1 eviction queue.
 * Enqueueing a new item for a kind that already has a queued (not-yet-started) item
 * evicts the older queued item and increments `evictedCount`.
 */
export class PerKindEvictionQueue<T> {
  private readonly pending = new Map<TelemetryKind, QueuedItem<T>>();
  private scheduled = false;
  private draining = false;
  private disposed = false;
  private flushWaiters: Array<() => void> = [];
  private _evictedCount = 0;

  constructor(private readonly processor: (item: QueuedItem<T>) => void) {}

  get evictedCount(): number {
    return this._evictedCount;
  }

  get pendingSize(): number {
    return this.pending.size;
  }

  enqueue(kind: TelemetryKind, generation: number, task: T): boolean {
    if (this.disposed) return false;
    let evicted = false;
    if (this.pending.has(kind)) {
      this._evictedCount++;
      evicted = true;
    }
    this.pending.set(kind, { kind, generation, task });
    this.scheduleDrain();
    return evicted;
  }

  /**
   * Drops all queued-not-started items whose generation !== activeGeneration.
   * Returns number of dropped items.
   */
  evictStaleGenerations(activeGeneration: number): number {
    let dropped = 0;
    for (const [kind, item] of this.pending.entries()) {
      if (item.generation !== activeGeneration) {
        this.pending.delete(kind);
        dropped++;
        this._evictedCount++;
      }
    }
    if (this.pending.size === 0 && !this.draining) {
      this.resolveFlushWaiters();
    }
    return dropped;
  }

  clear(): number {
    const count = this.pending.size;
    if (count > 0) {
      this._evictedCount += count;
      this.pending.clear();
    }
    if (!this.draining) {
      this.resolveFlushWaiters();
    }
    return count;
  }

  dispose(): void {
    this.disposed = true;
    this.pending.clear();
    this.resolveFlushWaiters();
  }

  flush(): Promise<void> {
    if (this.pending.size === 0 && !this.draining && !this.scheduled) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.flushWaiters.push(resolve);
    });
  }

  private scheduleDrain(): void {
    if (this.scheduled || this.draining || this.disposed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.drainNext();
    });
  }

  private drainNext(): void {
    if (this.disposed) {
      this.resolveFlushWaiters();
      return;
    }
    const first = this.pending.entries().next();
    if (first.done) {
      this.draining = false;
      this.resolveFlushWaiters();
      return;
    }
    const [kind, item] = first.value;
    this.pending.delete(kind);
    this.draining = true;
    try {
      this.processor(item);
    } finally {
      this.draining = false;
    }
    if (this.pending.size > 0 && !this.disposed) {
      this.scheduleDrain();
    } else {
      this.resolveFlushWaiters();
    }
  }

  private resolveFlushWaiters(): void {
    if (this.flushWaiters.length === 0) return;
    const waiters = this.flushWaiters;
    this.flushWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}
