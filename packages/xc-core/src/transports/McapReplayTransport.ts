import { McapIndexedReader, type McapTypes } from '@mcap/core';
import type {
  McapSourceDescriptor,
  ReplayControllerState,
  RobotProfile,
  TelemetryEnvelope,
  TelemetryKind,
  TelemetryTransport,
  TelemetryTransportListener,
} from '../contracts.js';
import { CdrTelemetryCodec, telemetryKindForSchemaName } from './CdrTelemetryCodec.js';
import { createDefaultMcapDecompressHandlers } from './mcapDecompress.js';

export interface RangeReadOptions {
  signal?: AbortSignal;
}

export interface ByteFetchReadable extends McapTypes.IReadable<RangeReadOptions> {
  readonly bytesFetched: number;
  readonly requestCount: number;
}

/**
 * In-memory `Uint8Array` readable for MCAP sample playback & tests.
 */
export class BufferReadable implements ByteFetchReadable {
  public bytesFetched = 0;
  public requestCount = 0;

  constructor(private readonly data: Uint8Array) {}

  async size(): Promise<bigint> {
    return BigInt(this.data.byteLength);
  }

  async read(offset: bigint, size: bigint): Promise<Uint8Array> {
    const start = Number(offset);
    const len = Number(size);
    if (start < 0 || len < 0 || start + len > this.data.byteLength) {
      throw new Error(`BufferReadable out of range: ${start}+${len} > ${this.data.byteLength}`);
    }
    this.requestCount += 1;
    this.bytesFetched += len;
    return this.data.subarray(start, start + len);
  }
}

/**
 * Local `File` / `Blob` slice readable using `File.slice()` without loading the whole file into RAM.
 */
export class FileSliceReadable implements ByteFetchReadable {
  public bytesFetched = 0;
  public requestCount = 0;

  constructor(private readonly file: Blob) {}

  async size(): Promise<bigint> {
    return BigInt(this.file.size);
  }

  async read(offset: bigint, size: bigint): Promise<Uint8Array> {
    const start = Number(offset);
    const len = Number(size);
    const slice = this.file.slice(start, start + len);
    const buf = new Uint8Array(await slice.arrayBuffer());
    this.requestCount += 1;
    this.bytesFetched += buf.byteLength;
    return buf;
  }
}

export interface HttpRangeReadableOptions {
  fetchFn?: typeof fetch;
  headers?: Record<string, string>;
  /** Maximum bytes retained in the LRU range cache (default 16 MiB). */
  maxCacheBytes?: number;
}

function createAbortError(message = 'Aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Alibaba Cloud OSS / S3-compatible HTTP `Range` readable for `McapIndexedReader`.
 * Features bounded LRU range caching, concurrent request coalescing, and `AbortSignal`
 * cancellation so rapid timeline scrubbing stays responsive without unbounded memory growth.
 */
export class HttpRangeReadable implements ByteFetchReadable {
  public bytesFetched = 0;
  public requestCount = 0;

  private readonly fetchFn: typeof fetch;
  private readonly extraHeaders: Record<string, string>;
  private readonly maxCacheBytes: number;
  private readonly maxEntryBytes: number;
  private cachedSize: bigint | null = null;
  private cachedBytes = 0;
  private readonly rangeCache = new Map<string, Uint8Array>();
  private readonly inFlight = new Map<string, Promise<Uint8Array>>();

  constructor(
    private readonly url: string,
    options: HttpRangeReadableOptions = {},
  ) {
    this.fetchFn =
      options.fetchFn ??
      ((input, init) => {
        if (typeof fetch === 'undefined') {
          throw new Error('fetch is not available in this environment');
        }
        return fetch(input, init);
      });
    this.extraHeaders = options.headers ?? {};
    this.maxCacheBytes = Math.max(0, options.maxCacheBytes ?? 16 * 1024 * 1024);
    this.maxEntryBytes = Math.min(2 * 1024 * 1024, Math.floor(this.maxCacheBytes / 4));
  }

  get cacheBytes(): number {
    return this.cachedBytes;
  }

  private getCached(key: string): Uint8Array | undefined {
    const hit = this.rangeCache.get(key);
    if (!hit) return undefined;
    // Refresh LRU order
    this.rangeCache.delete(key);
    this.rangeCache.set(key, hit);
    return hit;
  }

  private putCached(key: string, data: Uint8Array): void {
    if (this.maxCacheBytes <= 0 || data.byteLength === 0 || data.byteLength > this.maxEntryBytes) {
      return;
    }
    const existing = this.rangeCache.get(key);
    if (existing) {
      this.cachedBytes -= existing.byteLength;
      this.rangeCache.delete(key);
    }
    while (this.cachedBytes + data.byteLength > this.maxCacheBytes && this.rangeCache.size > 0) {
      const oldest = this.rangeCache.entries().next();
      if (oldest.done) break;
      const [oldKey, oldVal] = oldest.value;
      this.rangeCache.delete(oldKey);
      this.cachedBytes -= oldVal.byteLength;
    }
    if (this.cachedBytes + data.byteLength <= this.maxCacheBytes) {
      this.rangeCache.set(key, data);
      this.cachedBytes += data.byteLength;
    }
  }

  async size(): Promise<bigint> {
    if (this.cachedSize !== null) return this.cachedSize;

    // Try HEAD first
    const headRes = await this.fetchFn(this.url, {
      method: 'HEAD',
      headers: this.extraHeaders,
    });
    this.requestCount += 1;
    const cl = headRes.headers.get('content-length');
    if (headRes.ok && cl) {
      const parsed = BigInt(cl);
      if (parsed > 0n) {
        this.cachedSize = parsed;
        return parsed;
      }
    }

    // Fallback: single-byte Range probe (`bytes=0-0`) to parse Content-Range: bytes 0-0/<total>
    const probeRes = await this.fetchFn(this.url, {
      method: 'GET',
      headers: {
        ...this.extraHeaders,
        Range: 'bytes=0-0',
      },
    });
    this.requestCount += 1;
    const probeBytes = new Uint8Array(await probeRes.arrayBuffer());
    this.bytesFetched += probeBytes.byteLength;

    const contentRange = probeRes.headers.get('content-range');
    if (contentRange) {
      const match = /\/(\d+)$/.exec(contentRange.trim());
      if (match?.[1]) {
        const total = BigInt(match[1]);
        this.cachedSize = total;
        if (probeBytes.byteLength > 0) {
          this.putCached('0:1', probeBytes.subarray(0, 1));
        }
        return total;
      }
    }
    throw new Error(`HTTP Range server did not expose Content-Length or Content-Range for ${this.url}`);
  }

  async read(offset: bigint, size: bigint, options?: RangeReadOptions): Promise<Uint8Array> {
    if (size === 0n) return new Uint8Array(0);
    if (options?.signal?.aborted) {
      throw createAbortError();
    }

    const cacheKey = `${offset.toString()}:${size.toString()}`;
    const cached = this.getCached(cacheKey);
    if (cached) return cached;

    const activePromise = this.inFlight.get(cacheKey);
    if (activePromise) {
      return raceWithAbort(activePromise, options?.signal);
    }

    const start = offset;
    const end = offset + size - 1n;
    const fetchPromise = (async () => {
      const res = await this.fetchFn(this.url, {
        method: 'GET',
        headers: {
          ...this.extraHeaders,
          Range: `bytes=${start.toString()}-${end.toString()}`,
        },
        // Abort individual waiters via raceWithAbort. A later seek can share this fetch.
      });
      if (!res.ok && res.status !== 206) {
        throw new Error(`HTTP Range read failed (${res.status}) for bytes=${start}-${end}`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      this.requestCount += 1;
      this.bytesFetched += buf.byteLength;

      const expectedLen = Number(size);
      const result = buf.byteLength > expectedLen ? buf.subarray(0, expectedLen) : buf;
      this.putCached(cacheKey, result);
      return result;
    })();

    const trackedPromise = fetchPromise.finally(() => {
      if (this.inFlight.get(cacheKey) === trackedPromise) {
        this.inFlight.delete(cacheKey);
      }
    });
    this.inFlight.set(cacheKey, trackedPromise);

    return raceWithAbort(trackedPromise, options?.signal);
  }
}

export interface McapReplayTransportOptions {
  fetchFn?: typeof fetch;
  clock?: () => number;
  /** Only forward wire messages, leaving decoding to the caller's Worker. */
  rawOnly?: boolean;
  onReplayActiveChanged?: (active: boolean) => void;
  maxPointSamples?: number;
  decompressHandlers?: McapTypes.DecompressHandlers;
}

function emptyReplayState(): ReplayControllerState {
  return {
    active: false,
    loading: false,
    playing: false,
    rate: 1,
    sourceLabel: '',
    startTimeNs: 0n,
    endTimeNs: 0n,
    currentTimeNs: 0n,
    messageCount: 0,
    chunkCount: 0,
    bytesFetched: 0,
    topics: [],
    error: null,
  };
}

/**
 * MCAP Indexed Replay Transport powered by `@mcap/core` `McapIndexedReader`.
 * Supports Alibaba Cloud OSS HTTP `Range` streaming, local `File.slice()`, and
 * `Uint8Array` buffers, with random timestamp `seek()`, Play/Pause, `0.25x..4x`
 * playback rate, and strict control lockout notifications.
 */
export class McapReplayTransport implements TelemetryTransport {
  private readonly fetchFn?: typeof fetch;
  private readonly clock: () => number;
  private readonly onReplayActiveChanged?: (active: boolean) => void;
  private readonly decompressHandlers: McapTypes.DecompressHandlers;
  private maxPointSamples: number;

  private listener: TelemetryTransportListener | null = null;
  private stateListeners = new Set<(state: ReplayControllerState) => void>();

  private reader: McapIndexedReader<RangeReadOptions> | null = null;
  private readable: ByteFetchReadable | null = null;
  private state: ReplayControllerState = emptyReplayState();

  private playTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly rawOnly: boolean;
  private loadGeneration = 0;
  private playGeneration = 0;
  private includeStart = false;
  private seekController: AbortController | null = null;
  private seekGeneration = 0;
  private sequence = 0;
  private lastEmitAtMs = 0;
  private seeking = false;

  constructor(options: McapReplayTransportOptions = {}) {
    this.rawOnly = options.rawOnly ?? false;
    this.fetchFn = options.fetchFn;
    this.clock = options.clock ?? (() => Date.now());
    this.onReplayActiveChanged = options.onReplayActiveChanged;
    this.maxPointSamples = options.maxPointSamples ?? 100_000;
    this.decompressHandlers = {
      ...createDefaultMcapDecompressHandlers(),
      ...options.decompressHandlers,
    };
  }

  get isConnected(): boolean {
    return this.state.active && this.reader !== null;
  }

  setListener(listener: TelemetryTransportListener | null): void {
    this.listener = listener;
  }

  subscribeState(listener: (state: ReplayControllerState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  getState(): ReplayControllerState {
    return this.state;
  }

  isFresh(nowMs: number = this.clock()): boolean {
    return this.isConnected && this.lastEmitAtMs > 0 && nowMs - this.lastEmitAtMs <= 5000;
  }

  connect(profile: RobotProfile): void {
    this.maxPointSamples = profile.foxglove.maxPointSamples;
  }

  private emitState(patch: Partial<ReplayControllerState>): void {
    this.state = {
      ...this.state,
      ...patch,
      bytesFetched: this.readable?.bytesFetched ?? patch.bytesFetched ?? this.state.bytesFetched,
    };
    for (const cb of this.stateListeners) {
      cb(this.state);
    }
  }

  private cancelPendingSeek(): void {
    if (this.seekController) {
      this.seekController.abort();
      this.seekController = null;
    }
  }

  async load(source: McapSourceDescriptor): Promise<ReplayControllerState> {
    this.pause();
    this.cancelPendingSeek();
    this.seekGeneration += 1;
    const generation = ++this.loadGeneration;
    this.reader = null;
    this.readable = null;
    this.lastEmitAtMs = 0;
    this.sequence = 0;
    this.seeking = false;
    this.includeStart = false;

    const label =
      source.kind === 'oss-url'
        ? source.label ?? source.url
        : source.kind === 'file'
          ? source.file.name
          : source.label ?? 'memory-buffer.mcap';

    this.onReplayActiveChanged?.(true);
    this.emitState({
      ...emptyReplayState(),
      active: true,
      loading: true,
      sourceLabel: label,
    });

    let readable: ByteFetchReadable;
    if (source.kind === 'oss-url') {
      readable = new HttpRangeReadable(source.url, { fetchFn: this.fetchFn });
    } else if (source.kind === 'file') {
      readable = new FileSliceReadable(source.file);
    } else {
      readable = new BufferReadable(source.data);
    }
    this.readable = readable;

    try {
      const reader = await McapIndexedReader.Initialize<RangeReadOptions>({
        readable,
        decompressHandlers: this.decompressHandlers,
        messageIndexCacheSizeBytes: 256 * 1024,
      });
      if (generation !== this.loadGeneration) return this.state;
      this.reader = reader;

      let startTimeNs = reader.statistics?.messageStartTime ?? 0n;
      let endTimeNs = reader.statistics?.messageEndTime ?? 0n;
      if (startTimeNs === 0n && endTimeNs === 0n && reader.chunkIndexes.length > 0) {
        startTimeNs = reader.chunkIndexes[0]!.messageStartTime;
        endTimeNs = reader.chunkIndexes[reader.chunkIndexes.length - 1]!.messageEndTime;
      }

      const topics: string[] = [];
      for (const ch of reader.channelsById.values()) {
        if (!topics.includes(ch.topic)) topics.push(ch.topic);
      }

      const messageCount = reader.statistics
        ? Number(reader.statistics.messageCount)
        : 0;

      this.emitState({
        active: true,
        playing: false,
        startTimeNs,
        endTimeNs,
        currentTimeNs: startTimeNs,
        messageCount,
        chunkCount: reader.chunkIndexes.length,
        bytesFetched: readable.bytesFetched,
        topics,
        error: null,
      });

      // First frame is inclusive. Playback thereafter starts strictly after the cursor.
      await this.emitWindow(startTimeNs, startTimeNs);
      if (generation !== this.loadGeneration) return this.state;
      this.emitState({ loading: false });
      this.listener?.onConnectionChanged(true, `MCAP 已加载 (${label})`);
      return this.state;
    } catch (err) {
      if (generation !== this.loadGeneration) return this.state;
      const msg = err instanceof Error ? err.message : String(err);
      this.reader = null;
      this.readable = null;
      this.emitState({
        ...emptyReplayState(),
        sourceLabel: label,
        error: msg,
      });
      this.listener?.onConnectionChanged(false, `MCAP 加载失败: ${msg}`);
      this.onReplayActiveChanged?.(false);
      throw err;
    }
  }

  play(): void {
    if (!this.reader || this.state.loading || this.state.playing) return;
    if (!this.seeking && this.state.currentTimeNs >= this.state.endTimeNs) {
      this.includeStart = true;
      this.emitState({ currentTimeNs: this.state.startTimeNs });
    }
    this.emitState({ playing: true, error: null });
    this.schedulePlaybackStep();
  }

  private cancelStep(): void {
    if (this.playTimer !== null) clearTimeout(this.playTimer);
    this.playTimer = null;
    ++this.playGeneration;
  }

  pause(): void {
    this.cancelStep();
    if (this.state.playing) this.emitState({ playing: false });
  }

  setRate(rate: number): void {
    this.emitState({ rate: Number.isFinite(rate) ? Math.min(4, Math.max(0.25, rate)) : 1 });
  }

  async seek(timeNs: bigint): Promise<TelemetryEnvelope[]> {
    if (!this.reader || this.state.loading) return [];
    const { startTimeNs, endTimeNs } = this.state;
    const target = timeNs < startTimeNs ? startTimeNs : timeNs > endTimeNs ? endTimeNs : timeNs;
    this.cancelStep();
    this.cancelPendingSeek();
    const controller = new AbortController();
    this.seekController = controller;
    const gen = ++this.seekGeneration;
    this.seeking = true;
    try {
      // Preview the preceding 150 ms, never events beyond the requested cursor.
      const from = target - startTimeNs > 150_000_000n ? target - 150_000_000n : startTimeNs;
      const batch = await this.readBatch(from, target, controller.signal);
      if (gen !== this.seekGeneration) return [];
      this.includeStart = false;
      const emitted = this.dispatchBatch(batch);
      this.emitState({ currentTimeNs: target, error: null });
      return emitted;
    } catch (err) {
      if (gen !== this.seekGeneration || controller.signal.aborted) return [];
      this.pause();
      this.emitState({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      if (gen === this.seekGeneration) {
        this.seeking = false;
        this.seekController = null;
        this.schedulePlaybackStep();
      }
    }
  }

  /** Stage only a short playback/seek interval. Superseded reads must not publish a partial frame. */
  private async readBatch(startingAt: bigint, endingAt: bigint, signal?: AbortSignal) {
    const reader = this.reader;
    const batch: McapTypes.TypedMcapRecords['Message'][] = [];
    if (!reader || startingAt > endingAt) return batch;
    for await (const msg of reader.readMessages({ startingAt, endingAt, readOptions: { signal } })) {
      if (reader !== this.reader || signal?.aborted) return [];
      batch.push(msg);
    }
    return batch;
  }

  private dispatchBatch(batch: McapTypes.TypedMcapRecords['Message'][]): TelemetryEnvelope[] {
    const emitted: TelemetryEnvelope[] = [];
    for (const msg of batch) {
      const env = this.decodeMcapMessage(msg);
      if (env) emitted.push(env);
    }
    return emitted;
  }

  /** Public range queries retain inclusive endpoints and stream without buffering the file. */
  async emitWindow(startingAt: bigint, endingAt: bigint, signal?: AbortSignal): Promise<TelemetryEnvelope[]> {
    const reader = this.reader;
    if (!reader || startingAt > endingAt) return [];
    const emitted: TelemetryEnvelope[] = [];
    for await (const msg of reader.readMessages({ startingAt, endingAt, readOptions: { signal } })) {
      if (reader !== this.reader || signal?.aborted) return [];
      const env = this.decodeMcapMessage(msg);
      if (env) emitted.push(env);
    }
    if (reader === this.reader) this.emitState({});
    return emitted;
  }

  private schedulePlaybackStep(): void {
    if (!this.state.playing || !this.reader || this.seeking) return;
    const gen = ++this.playGeneration;
    const stepWallMs = 50;
    this.playTimer = setTimeout(() => void this.stepPlayback(gen, stepWallMs), stepWallMs);
  }

  private async stepPlayback(gen: number, stepWallMs: number): Promise<void> {
    if (gen !== this.playGeneration || !this.reader) return;
    this.playTimer = null;
    const { currentTimeNs, endTimeNs, rate } = this.state;
    const from = this.includeStart ? currentTimeNs : currentTimeNs + 1n;
    const next = currentTimeNs + BigInt(Math.round(stepWallMs * 1_000_000 * rate));
    const to = next > endTimeNs ? endTimeNs : next;
    try {
      const batch = await this.readBatch(from, to);
      if (gen !== this.playGeneration) return;
      this.includeStart = false;
      this.dispatchBatch(batch);
      this.emitState({ currentTimeNs: to, playing: to < endTimeNs });
      this.schedulePlaybackStep();
    } catch (err) {
      if (gen !== this.playGeneration) return;
      this.pause();
      this.emitState({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  private decodeMcapMessage(msg: McapTypes.TypedMcapRecords['Message']): TelemetryEnvelope | null {
    if (!this.reader) return null;
    const channel = this.reader.channelsById.get(msg.channelId);
    if (!channel) return null;
    const schema = this.reader.schemasById.get(channel.schemaId);
    const schemaName = schema?.name ?? '';
    const kind: TelemetryKind | null = telemetryKindForSchemaName(schemaName, channel.topic);
    if (!kind) return null;

    const now = this.clock();
    this.lastEmitAtMs = now;
    const stampSec = Number(msg.logTime) / 1e9;

    this.listener?.onRawMessage?.({
      kind,
      topic: channel.topic,
      source: 'ROS',
      encoding: channel.messageEncoding === 'json' ? 'json' : 'cdr',
      stampSec,
      payload: msg.data,
    });

    if (this.rawOnly || channel.messageEncoding !== 'cdr') return null;

    try {
      const envelope = CdrTelemetryCodec.decode({
        kind,
        topic: channel.topic,
        cdrBytes: msg.data,
        source: 'ROS',
        maxPointSamples: this.maxPointSamples,
        receivedAtMs: now,
        sequence: ++this.sequence,
      });
      this.listener?.onEnvelope?.(envelope);
      return envelope;
    } catch (err) {
      this.listener?.onError?.(
        kind,
        `MCAP CDR 解码错误 (${channel.topic}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  disconnect(): void {
    this.pause();
    this.cancelPendingSeek();
    this.seekGeneration += 1;
    ++this.loadGeneration;
    this.seeking = false;
    this.lastEmitAtMs = 0;
    const wasActive = this.state.active;
    this.reader = null;
    this.readable = null;
    this.emitState(emptyReplayState());
    this.listener?.onConnectionChanged(false, 'MCAP 回放已关闭');
    if (wasActive) {
      this.onReplayActiveChanged?.(false);
    }
  }
}
