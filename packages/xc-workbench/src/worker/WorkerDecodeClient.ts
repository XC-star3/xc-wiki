import {
  TELEMETRY_LIMITS,
  type RawTelemetryMessage,
  type TelemetryEnvelope,
  type TelemetryKind,
} from '@xc-wiki/xc-core';
import {
  LOOPBACK_KIND_BY_CODE,
  decodeLoopbackBinaryFrame,
  decodeRawTelemetry,
} from './cdrDecoder';
import { PerKindEvictionQueue } from './evictionQueue';
import type { TelemetryWorkerRequest, TelemetryWorkerResponse } from './telemetry.worker';

export interface WorkerDecodeStats {
  decoded: number;
  dropped: number;
  errors: number;
  generation: number;
}

export interface WorkerDecodeClientOptions {
  /** Force inline async decode (useful for Node/Vitest or environments without Worker). */
  forceInline?: boolean;
  /** Default point sample limit passed to PointCloud2 decoder. */
  defaultMaxPointSamples?: number;
}

type InlineTask =
  | {
      mode: 'raw';
      raw: RawTelemetryMessage;
      maxPointSamples: number;
    }
  | {
      mode: 'loopback';
      buffer: Uint8Array;
      kind: TelemetryKind;
      maxPointSamples: number;
    };

/**
 * Main-thread client for off-thread telemetry decoding.
 * - Uses dedicated Web Worker with zero-copy ArrayBuffer transfer when available.
 * - Falls back transparently to inline async per-kind capacity=1 eviction queue in Node/Vitest.
 * - Tracks generation counter to drop stale post-switch frames.
 */
export class WorkerDecodeClient {
  private worker: Worker | null = null;
  private inlineQueue: PerKindEvictionQueue<InlineTask> | null = null;
  private generation = 0;
  private decodedCount = 0;
  private droppedCount = 0;
  private errorCount = 0;
  private workerEvictedBaseline = 0;
  private statsGeneration = 0;
  private disposed = false;

  private readonly defaultMaxPointSamples: number;
  private readonly sequenceByKind = new Map<TelemetryKind, number>();
  private readonly decodedListeners = new Set<(envelope: TelemetryEnvelope) => void>();
  private readonly errorListeners = new Set<(kind: TelemetryKind, topic: string, message: string) => void>();

  constructor(options: WorkerDecodeClientOptions = {}) {
    this.defaultMaxPointSamples = options.defaultMaxPointSamples ?? TELEMETRY_LIMITS.MAX_POINT_SAMPLES;
    const useWorker = !options.forceInline && typeof Worker !== 'undefined';

    if (useWorker) {
      try {
        this.worker = new Worker(new URL('./telemetry.worker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (event: MessageEvent<TelemetryWorkerResponse>) => {
          this.handleWorkerResponse(event.data);
        };
        this.worker.onerror = (err) => {
          if (this.disposed || !this.worker) return;
          this.worker.terminate();
          this.worker = null;
          this.startInlineQueue();
          this.errorCount++;
          this.emitError('diagnostics', '', err.message || 'Telemetry worker error');
        };
        return;
      } catch {
        this.worker = null;
      }
    }

    this.startInlineQueue();
  }

  private startInlineQueue(): void {
    this.inlineQueue = new PerKindEvictionQueue<InlineTask>((item) => {
      if (item.generation !== this.generation) {
        this.droppedCount++;
        return;
      }
      const receivedAtMs = Date.now();
      const seq = this.nextSequence(item.kind);
      try {
        const task = item.task;
        const envelope =
          task.mode === 'raw'
            ? decodeRawTelemetry(task.raw, task.maxPointSamples, receivedAtMs, seq)
            : decodeLoopbackBinaryFrame(task.buffer, task.maxPointSamples, receivedAtMs, seq);
        if (item.generation !== this.generation) {
          this.droppedCount++;
          return;
        }
        this.decodedCount++;
        this.emitDecoded(envelope);
      } catch (err) {
        this.errorCount++;
        const message = err instanceof Error ? err.message : String(err);
        const topic = item.task.mode === 'raw' ? item.task.raw.topic : '';
        this.emitError(item.kind, topic, message);
      }
    });
  }

  get isWorkerBacked(): boolean {
    return this.worker !== null;
  }

  onDecoded(cb: (envelope: TelemetryEnvelope) => void): () => void {
    this.decodedListeners.add(cb);
    return () => {
      this.decodedListeners.delete(cb);
    };
  }

  onError(cb: (kind: TelemetryKind, topic: string, message: string) => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  bumpGeneration(resetStats = false): number {
    this.generation++;
    this.sequenceByKind.clear();
    if (this.worker) {
      this.worker.postMessage({
        type: 'set-generation',
        generation: this.generation,
      } satisfies TelemetryWorkerRequest);
    }
    if (this.inlineQueue) {
      this.droppedCount += this.inlineQueue.evictStaleGenerations(this.generation);
    }
    if (resetStats) {
      this.statsGeneration = this.generation;
      this.decodedCount = this.droppedCount = this.errorCount = 0;
    }
    return this.generation;
  }

  decode(raw: RawTelemetryMessage, maxPointSamples = this.defaultMaxPointSamples): void {
    if (this.disposed) return;

    if (this.worker) {
      const transfer: Transferable[] = [];
      let msgRaw = raw;
      if (raw.payload instanceof ArrayBuffer) {
        transfer.push(raw.payload);
      } else if (raw.payload instanceof Uint8Array) {
        // Clone only if it's a sub-view of a larger shared buffer; otherwise transfer directly
        if (
          raw.payload.byteOffset === 0 &&
          raw.payload.byteLength === raw.payload.buffer.byteLength &&
          raw.payload.buffer instanceof ArrayBuffer
        ) {
          transfer.push(raw.payload.buffer);
        } else {
          const copy = raw.payload.slice();
          msgRaw = { ...raw, payload: copy };
          transfer.push(copy.buffer);
        }
      }
      this.worker.postMessage(
        {
          type: 'decode-raw',
          generation: this.generation,
          raw: msgRaw,
          maxPointSamples,
        } satisfies TelemetryWorkerRequest,
        transfer,
      );
      return;
    }

    if (this.inlineQueue) {
      const evicted = this.inlineQueue.enqueue(raw.kind, this.generation, {
        mode: 'raw',
        raw,
        maxPointSamples,
      });
      if (evicted) this.droppedCount++;
    }
  }

  decodeLoopbackFrame(
    frame: ArrayBuffer | Uint8Array,
    maxPointSamples = this.defaultMaxPointSamples,
  ): void {
    if (this.disposed) return;

    if (this.worker) {
      let buffer: ArrayBuffer;
      if (frame instanceof ArrayBuffer) {
        buffer = frame;
      } else if (
        frame.byteOffset === 0 &&
        frame.byteLength === frame.buffer.byteLength &&
        frame.buffer instanceof ArrayBuffer
      ) {
        buffer = frame.buffer;
      } else {
        buffer = frame.slice().buffer;
      }
      this.worker.postMessage(
        {
          type: 'decode-loopback',
          generation: this.generation,
          buffer,
          maxPointSamples,
        } satisfies TelemetryWorkerRequest,
        [buffer],
      );
      return;
    }

    if (this.inlineQueue) {
      const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
      const kindCode = bytes.byteLength > 0 ? bytes[0]! : 255;
      const kind = LOOPBACK_KIND_BY_CODE[kindCode] ?? 'diagnostics';
      const evicted = this.inlineQueue.enqueue(kind, this.generation, {
        mode: 'loopback',
        buffer: bytes,
        kind,
        maxPointSamples,
      });
      if (evicted) this.droppedCount++;
    }
  }

  async flush(): Promise<void> {
    if (this.inlineQueue) {
      await this.inlineQueue.flush();
    }
  }

  getStats(): WorkerDecodeStats {
    return {
      decoded: this.decodedCount,
      dropped: this.droppedCount,
      errors: this.errorCount,
      generation: this.generation,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'dispose' } satisfies TelemetryWorkerRequest);
      } catch {
        // ignore if already closed
      }
      this.worker.terminate();
      this.worker = null;
    }
    if (this.inlineQueue) {
      this.inlineQueue.dispose();
      this.inlineQueue = null;
    }
    this.decodedListeners.clear();
    this.errorListeners.clear();
  }

  private handleWorkerResponse(res: TelemetryWorkerResponse): void {
    if (this.disposed || !this.worker) return;

    if (res.generation < this.statsGeneration || (res.type === 'generation-ready' && res.generation === this.statsGeneration)) {
      // The worker reports a lifetime total. Its set-generation ACK establishes the new baseline.
      this.workerEvictedBaseline = res.evictedTotal;
      return;
    }
    if (res.evictedTotal > this.workerEvictedBaseline) {
      this.droppedCount += res.evictedTotal - this.workerEvictedBaseline;
      this.workerEvictedBaseline = res.evictedTotal;
    }

    if (res.generation !== this.generation) {
      if (res.type === 'decoded') {
        this.droppedCount++;
      }
      return;
    }

    if (res.type === 'decoded') {
      this.decodedCount++;
      this.emitDecoded(res.envelope);
    } else if (res.type === 'error') {
      this.errorCount++;
      this.emitError(res.kind, res.topic, res.message);
    }
  }

  private nextSequence(kind: TelemetryKind): number {
    const next = (this.sequenceByKind.get(kind) ?? 0) + 1;
    this.sequenceByKind.set(kind, next);
    return next;
  }

  private emitDecoded(envelope: TelemetryEnvelope): void {
    for (const cb of this.decodedListeners) {
      cb(envelope);
    }
  }

  private emitError(kind: TelemetryKind, topic: string, message: string): void {
    for (const cb of this.errorListeners) {
      cb(kind, topic, message);
    }
  }
}
