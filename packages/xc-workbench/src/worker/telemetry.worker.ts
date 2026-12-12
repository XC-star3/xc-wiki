import {
  TELEMETRY_LIMITS,
  type RawTelemetryMessage,
  type TelemetryEnvelope,
  type TelemetryKind,
} from '@xc-wiki/xc-core';
import {
  LOOPBACK_KIND_BY_CODE,
  collectTransferableBuffers,
  decodeLoopbackBinaryFrame,
  decodeRawTelemetry,
} from './cdrDecoder';
import { PerKindEvictionQueue } from './evictionQueue';

export type TelemetryWorkerRequest =
  | {
      type: 'decode-raw';
      generation: number;
      raw: RawTelemetryMessage;
      maxPointSamples?: number;
    }
  | {
      type: 'decode-loopback';
      generation: number;
      buffer: ArrayBuffer;
      maxPointSamples?: number;
    }
  | {
      type: 'set-generation';
      generation: number;
    }
  | {
      type: 'dispose';
    };

export type TelemetryWorkerResponse =
  | {
      type: 'decoded';
      generation: number;
      envelope: TelemetryEnvelope;
      evictedTotal: number;
    }
  | {
      type: 'error';
      generation: number;
      kind: TelemetryKind;
      topic: string;
      message: string;
      evictedTotal: number;
    }
  | {
      type: 'evicted' | 'generation-ready';
      generation: number;
      evictedTotal: number;
    };

type QueuedTask =
  | {
      mode: 'raw';
      raw: RawTelemetryMessage;
      maxPointSamples: number;
    }
  | {
      mode: 'loopback';
      buffer: ArrayBuffer;
      kind: TelemetryKind;
      maxPointSamples: number;
    };

interface WorkerGlobalScopeLike {
  postMessage(message: TelemetryWorkerResponse, transfer?: Transferable[]): void;
  close(): void;
  onmessage: ((event: MessageEvent<TelemetryWorkerRequest>) => void) | null;
}

const ctx = self as unknown as WorkerGlobalScopeLike;

let currentGeneration = 0;
const sequenceByKind = new Map<TelemetryKind, number>();

function nextSequence(kind: TelemetryKind): number {
  const next = (sequenceByKind.get(kind) ?? 0) + 1;
  sequenceByKind.set(kind, next);
  return next;
}

const queue = new PerKindEvictionQueue<QueuedTask>((item) => {
  if (item.generation !== currentGeneration) {
    ctx.postMessage({
      type: 'evicted',
      generation: currentGeneration,
      evictedTotal: queue.evictedCount + 1,
    } satisfies TelemetryWorkerResponse);
    return;
  }

  const receivedAtMs = Date.now();
  const seq = nextSequence(item.kind);

  try {
    const task = item.task;
    const envelope =
      task.mode === 'raw'
        ? decodeRawTelemetry(task.raw, task.maxPointSamples, receivedAtMs, seq)
        : decodeLoopbackBinaryFrame(task.buffer, task.maxPointSamples, receivedAtMs, seq);

    const transferList = collectTransferableBuffers(envelope.payload);
    ctx.postMessage(
      {
        type: 'decoded',
        generation: item.generation,
        envelope,
        evictedTotal: queue.evictedCount,
      } satisfies TelemetryWorkerResponse,
      transferList,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const topic = item.task.mode === 'raw' ? item.task.raw.topic : '';
    ctx.postMessage({
      type: 'error',
      generation: item.generation,
      kind: item.kind,
      topic,
      message,
      evictedTotal: queue.evictedCount,
    } satisfies TelemetryWorkerResponse);
  }
});

ctx.onmessage = (event: MessageEvent<TelemetryWorkerRequest>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'set-generation': {
      currentGeneration = msg.generation;
      sequenceByKind.clear();
      queue.evictStaleGenerations(currentGeneration);
      ctx.postMessage({
        type: 'generation-ready',
        generation: currentGeneration,
        evictedTotal: queue.evictedCount,
      } satisfies TelemetryWorkerResponse);
      break;
    }

    case 'decode-raw': {
      if (msg.generation !== currentGeneration) {
        ctx.postMessage({
          type: 'evicted',
          generation: currentGeneration,
          evictedTotal: queue.evictedCount + 1,
        } satisfies TelemetryWorkerResponse);
        return;
      }
      queue.enqueue(msg.raw.kind, msg.generation, {
        mode: 'raw',
        raw: msg.raw,
        maxPointSamples: msg.maxPointSamples ?? TELEMETRY_LIMITS.MAX_POINT_SAMPLES,
      });
      break;
    }

    case 'decode-loopback': {
      if (msg.generation !== currentGeneration) {
        ctx.postMessage({
          type: 'evicted',
          generation: currentGeneration,
          evictedTotal: queue.evictedCount + 1,
        } satisfies TelemetryWorkerResponse);
        return;
      }
      const bytes = new Uint8Array(msg.buffer);
      const kindCode = bytes.byteLength > 0 ? bytes[0]! : 255;
      const kind = LOOPBACK_KIND_BY_CODE[kindCode] ?? 'diagnostics';
      queue.enqueue(kind, msg.generation, {
        mode: 'loopback',
        buffer: msg.buffer,
        kind,
        maxPointSamples: msg.maxPointSamples ?? TELEMETRY_LIMITS.MAX_POINT_SAMPLES,
      });
      break;
    }

    case 'dispose': {
      queue.dispose();
      ctx.close();
      break;
    }
  }
};
