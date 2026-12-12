import { McapWriter } from '@mcap/core';
import { describe, expect, it } from 'vitest';
import {
  CdrTelemetryCodec,
  ControlEngine,
  HttpRangeReadable,
  IDENTITY_POSE3,
  McapReplayTransport,
  McapSampleGenerator,
  MockSimTransport,
  decompressLz4Frame,
  quadrupedPreset,
  type TelemetryEnvelope,
} from '../src/index.js';

function createOssRangeFetch(mcapBytes: Uint8Array) {
  const requests: Array<{ method: string; range: string | null }> = [];
  let nonRangeGetCount = 0;

  const fetchFn: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const range = headers.get('Range');
    requests.push({ method, range });

    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Length': String(mcapBytes.byteLength),
          'Accept-Ranges': 'bytes',
        },
      });
    }

    if (!range) {
      nonRangeGetCount += 1;
      return new Response(mcapBytes, { status: 200 });
    }

    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (!match) {
      return new Response(null, { status: 416 });
    }
    const start = Number(match[1]);
    const end = Math.min(mcapBytes.byteLength - 1, Number(match[2]));
    const slice = mcapBytes.subarray(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${mcapBytes.byteLength}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  }) as typeof fetch;

  return { fetchFn, requests, getNonRangeGetCount: () => nonRangeGetCount };
}

describe('McapReplayTransport & HttpRangeReadable', () => {
  it('streams indexed MCAP over OSS HTTP Range with minimal byte fetches and random seek', async () => {
    const mcapBytes = await McapSampleGenerator.generateSampleMcap({
      durationSec: 4,
      rateHz: 10,
      chunkSize: 4096,
      baseTimeNs: 1_700_000_000_000_000_000n,
    });

    const { fetchFn, requests, getNonRangeGetCount } = createOssRangeFetch(mcapBytes);

    // Direct HttpRangeReadable check: Initialize should fetch only header + footer + summary
    const rangeReadable = new HttpRangeReadable('https://oss.example.aliyuncs.com/demo/run.mcap', {
      fetchFn,
    });
    expect(await rangeReadable.size()).toBe(BigInt(mcapBytes.byteLength));
    expect(getNonRangeGetCount()).toBe(0);

    const envelopes: TelemetryEnvelope[] = [];
    const replay = new McapReplayTransport({ fetchFn });
    replay.setListener({
      onConnectionChanged: () => {},
      onEnvelope: (env) => envelopes.push(env),
    });

    const state = await replay.load({
      kind: 'oss-url',
      url: 'https://oss.example.aliyuncs.com/demo/run.mcap',
    });

    expect(state.active).toBe(true);
    expect(state.chunkCount).toBeGreaterThan(2);
    expect(state.topics).toContain('/odom');
    expect(state.topics).toContain('/points');
    expect(state.topics).toContain('/map');
    expect(getNonRangeGetCount()).toBe(0);
    expect(requests.some((r) => r.range !== null)).toBe(true);
    // Minimal Range bytes fetched on initial load + first 200ms window (< 50% of total file)
    expect(state.bytesFetched).toBeLessThan(mcapBytes.byteLength * 0.5);

    const bytesAfterLoad = replay.getState().bytesFetched;
    envelopes.length = 0;

    // Random seek near 3.2s into the 4s recording
    const seekTargetNs = state.startTimeNs + 3_200_000_000n;
    const seeked = await replay.seek(seekTargetNs);
    expect(seeked.length).toBeGreaterThan(0);
    expect(seeked.some((e) => e.stampSec >= 3.1 && e.stampSec <= 3.4)).toBe(true);
    expect(replay.getState().currentTimeNs).toBe(seekTargetNs);
    expect(replay.getState().bytesFetched).toBeGreaterThanOrEqual(bytesAfterLoad);

    // Rate clamping 0.25x .. 4x
    replay.setRate(0.1);
    expect(replay.getState().rate).toBe(0.25);
    replay.setRate(10);
    expect(replay.getState().rate).toBe(4);
    replay.setRate(2);
    expect(replay.getState().rate).toBe(2);

    replay.disconnect();
  });

  it('enforces ControlEngine replay lockout when loading/unloading MCAP buffer', async () => {
    const mcapBytes = await McapSampleGenerator.generateSampleMcap({
      durationSec: 2,
      rateHz: 10,
      chunkSize: 2048,
    });

    let now = 10_000;
    const profile = quadrupedPreset();
    let sim!: MockSimTransport;
    const engine = new ControlEngine({
      initialProfile: profile,
      clock: () => now,
      autoStartLoop: false,
      bindBrowserLifecycle: false,
      linkFactory: (p) => {
        sim = new MockSimTransport(p, { clock: () => now, autoStartTimer: false });
        return sim;
      },
    });

    // Connect, acquire, reset, arm (100ms steps <= 200ms renew / 250ms freshness so gateway sees >= 300ms dwell)
    engine.connect();
    sim.step();
    engine.tick();
    sim.step();
    engine.tick();
    for (const dt of [0, 100, 100, 100, 100, 100]) {
      now += dt;
      engine.virtualInput({ left_x: 0, left_y: 0, right_x: 0, right_y: 0 });
      sim.step();
      engine.tick();
    }
    engine.reset();
    sim.step();
    engine.tick();
    engine.arm();
    sim.step();
    engine.tick();
    expect(engine.state.safety.armed).toBe(true);

    // Entering MCAP replay must immediately stop, latch, disconnect, and reject control
    const replay = new McapReplayTransport({
      onReplayActiveChanged: (active) => engine.setReplayActive(active),
    });

    await replay.load({ kind: 'buffer', data: mcapBytes, label: 'test.mcap' });
    expect(engine.state.replayActive).toBe(true);
    expect(engine.state.safety.armed).toBe(false);
    expect(engine.state.safety.latched).toBe(true);
    expect(engine.state.connected).toBe(false);

    engine.connect();
    expect(engine.state.connected).toBe(false);

    // Exiting replay remains latched and disarmed (never auto-arms)
    replay.disconnect();
    expect(engine.state.replayActive).toBe(false);
    expect(engine.state.safety.latched).toBe(true);
    expect(engine.state.safety.armed).toBe(false);

    engine.close();
  });

  it('bounds HttpRangeReadable LRU cache, coalesces concurrent reads, and cancels superseded seeks', async () => {
    const data = new Uint8Array(4096);
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff;

    let releaseFetch!: () => void;
    let fetchCount = 0;
    const readable = new HttpRangeReadable('https://oss.example.aliyuncs.com/big.mcap', {
      maxCacheBytes: 128,
      fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchCount += 1;
        const range = new Headers(init?.headers).get('Range') ?? 'bytes=0-31';
        const match = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const start = Number(match[1]);
        const end = Number(match[2]);
        await new Promise<void>((resolve) => {
          releaseFetch = resolve;
        });
        return new Response(data.subarray(start, end + 1), {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/${data.byteLength}` },
        });
      }) as typeof fetch,
    });

    // Two concurrent reads for the exact same byte range should coalesce into 1 HTTP fetch
    const p1 = readable.read(0n, 32n);
    const p2 = readable.read(0n, 32n);
    releaseFetch();
    const [b1, b2] = await Promise.all([p1, p2]);
    expect(fetchCount).toBe(1);
    expect(Array.from(b1)).toEqual(Array.from(b2));
    expect(readable.cacheBytes).toBe(32);

    // LRU bound: reading > 128 bytes across chunks keeps cacheBytes <= 128
    for (let off = 0; off < 10; off++) {
      const p = readable.read(BigInt(off * 32), 32n);
      await Promise.resolve();
      releaseFetch();
      await p;
    }
    expect(readable.cacheBytes).toBeLessThanOrEqual(128);

    // McapReplayTransport superseded seek cancellation via AbortController
    const mcapBytes = await McapSampleGenerator.generateSampleMcap({
      durationSec: 4,
      rateHz: 10,
      chunkSize: 1024,
      baseTimeNs: 1_700_000_000_000_000_000n,
    });

    let slowGate: (() => void) | null = null;
    const baseOss = createOssRangeFetch(mcapBytes);
    const gatedFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (slowGate) {
        const signal = init?.signal;
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
            return;
          }
          const timer = setTimeout(resolve, 25);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        });
      }
      return baseOss.fetchFn(input, init);
    }) as typeof fetch;

    const replay = new McapReplayTransport({ fetchFn: gatedFetch });
    const loaded = await replay.load({
      kind: 'oss-url',
      url: 'https://oss.example.aliyuncs.com/scrub.mcap',
    });

    slowGate = () => {};
    const seek1 = replay.seek(loaded.startTimeNs + 500_000_000n);
    const seek2Target = loaded.startTimeNs + 3_200_000_000n;
    const seek2 = replay.seek(seek2Target);
    const [res1, res2] = await Promise.all([seek1, seek2]);

    // First seek was aborted cleanly, second seek completed & owns currentTimeNs
    expect(res1).toEqual([]);
    expect(res2.length).toBeGreaterThan(0);
    expect(replay.getState().currentTimeNs).toBe(seek2Target);
    replay.disconnect();
  });

  it('replays zstd-compressed and lz4-compressed MCAP logs via default decompressHandlers', async () => {
    const odomBytes = CdrTelemetryCodec.encode({
      kind: 'odom',
      topic: '/odom',
      source: 'ROS',
      sequence: 1,
      receivedAtMs: 0,
      stampSec: 1.5,
      frameId: 'odom',
      payload: {
        type: 'odom',
        childFrameId: 'base_link',
        pose: IDENTITY_POSE3,
        linearX: 0.6,
        linearY: 0,
        angularZ: 0.2,
      },
    })!;

    const buildCompressedMcap = async (
      compression: 'zstd' | 'lz4',
      wrapChunk: (raw: Uint8Array) => Uint8Array,
    ): Promise<Uint8Array> => {
      const parts: Uint8Array[] = [];
      const writer = new McapWriter({
        useChunks: true,
        chunkSize: 64,
        compressChunk: (chunkData) => ({
          compression,
          compressedData: wrapChunk(chunkData),
        }),
        writable: {
          position: () => BigInt(parts.reduce((acc, p) => acc + p.byteLength, 0)),
          write: async (buf) => {
            parts.push(new Uint8Array(buf));
          },
        },
      });
      await writer.start({ profile: 'ros2', library: 'test' });
      const schemaId = await writer.registerSchema({
        name: 'nav_msgs/msg/Odometry',
        encoding: 'ros2msg',
        data: new Uint8Array(0),
      });
      const chanId = await writer.registerChannel({
        schemaId,
        topic: '/odom',
        messageEncoding: 'cdr',
        metadata: new Map(),
      });
      await writer.addMessage({
        channelId: chanId,
        sequence: 1,
        logTime: 1_500_000_000n,
        publishTime: 1_500_000_000n,
        data: odomBytes,
      });
      await writer.end();
      const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
      const merged = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        merged.set(p, off);
        off += p.byteLength;
      }
      return merged;
    };

    // Valid LZ4 Frame wrapping uncompressed block (blockSize high bit 0x80000000)
    const wrapLz4UncompressedFrame = (raw: Uint8Array): Uint8Array => {
      const out = new Uint8Array(7 + 4 + raw.byteLength + 4);
      const view = new DataView(out.buffer);
      view.setUint32(0, 0x184d2204, true); // LZ4 Frame magic
      out[4] = 0x60; // version=01, B.Indep=1
      out[5] = 0x70; // BD
      out[6] = 0x00; // HC (unchecked by decoder)
      view.setUint32(7, (0x80000000 | raw.byteLength) >>> 0, true);
      out.set(raw, 11);
      view.setUint32(11 + raw.byteLength, 0, true); // EndMark
      return out;
    };

    // Valid Zstd Frame with Raw_Block (Block_Type=0, Last_Block=1)
    const wrapZstdRawFrame = (raw: Uint8Array): Uint8Array => {
      const len = raw.byteLength;
      if (len > 65791) {
        throw new Error('Test helper expects <= 65791 bytes per block');
      }
      const useTwoByteFcs = len >= 256;
      const headerBytes = 4 + 1 + (useTwoByteFcs ? 2 : 1) + 3;
      const out = new Uint8Array(headerBytes + len);
      const view = new DataView(out.buffer);
      view.setUint32(0, 0xfd2fb528, true); // Zstd magic
      if (useTwoByteFcs) {
        out[4] = 0x60; // Single_Segment=1, FCS_Field_Size=1 (2 bytes, offset +256)
        view.setUint16(5, len - 256, true);
      } else {
        out[4] = 0x20; // Single_Segment=1, FCS_Field_Size=0 (1 byte)
        out[5] = len;
      }
      const bhOffset = useTwoByteFcs ? 7 : 6;
      const bh = (len << 3) | 1; // Last_Block=1, Block_Type=0 (Raw)
      out[bhOffset] = bh & 0xff;
      out[bhOffset + 1] = (bh >>> 8) & 0xff;
      out[bhOffset + 2] = (bh >>> 16) & 0xff;
      out.set(raw, headerBytes);
      return out;
    };

    const lz4Mcap = await buildCompressedMcap('lz4', wrapLz4UncompressedFrame);
    const replayLz4 = new McapReplayTransport();
    const stateLz4 = await replayLz4.load({ kind: 'buffer', data: lz4Mcap, label: 'lz4.mcap' });
    expect(stateLz4.topics).toContain('/odom');
    const msgsLz4 = await replayLz4.emitWindow(1_000_000_000n, 2_000_000_000n);
    expect(msgsLz4).toHaveLength(1);
    expect(msgsLz4[0]!.payload.type).toBe('odom');
    replayLz4.disconnect();

    // Also test compressed LZ4 match-copy token decoding directly
    const compressedLz4Payload = new Uint8Array([
      0x04, 0x22, 0x4d, 0x18, 0x60, 0x70, 0x00, // magic, flg, bd, hc
      10, 0, 0, 0, // blockLen = 10 (compressed)
      0x41, 0x61, 0x62, 0x63, 0x64, // token: 4 literals ('abcd'), matchLen = 1+4 = 5
      0x04, 0x00, // offset = 4 -> overlaps & repeats 'abcd' + 'a'
      0x20, 0x58, 0x59, // token: 2 literals ('XY'), no match
      0, 0, 0, 0, // EndMark
    ]);
    expect(new TextDecoder().decode(decompressLz4Frame(compressedLz4Payload))).toBe('abcdabcdaXY');

    const zstdMcap = await buildCompressedMcap('zstd', wrapZstdRawFrame);
    const replayZstd = new McapReplayTransport();
    const stateZstd = await replayZstd.load({ kind: 'buffer', data: zstdMcap, label: 'zstd.mcap' });
    expect(stateZstd.topics).toContain('/odom');
    const msgsZstd = await replayZstd.emitWindow(1_000_000_000n, 2_000_000_000n);
    expect(msgsZstd).toHaveLength(1);
    expect(msgsZstd[0]!.payload.type).toBe('odom');
    replayZstd.disconnect();
  });
});
