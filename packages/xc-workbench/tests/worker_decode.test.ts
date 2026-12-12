import { describe, expect, it, vi } from 'vitest';
import { TELEMETRY_LIMITS, type TelemetryEnvelope } from '@xc-wiki/xc-core';
import {
  LOOPBACK_CODE_BY_KIND,
  LOOPBACK_ENCODING_CDR,
  LOOPBACK_ENCODING_JSON,
  decodeCdrTelemetry,
  decodeJsonTelemetry,
  decodeLoopbackBinaryFrame,
} from '../src/worker/cdrDecoder';
import { WorkerDecodeClient } from '../src/worker/WorkerDecodeClient';

class TestCdrWriter {
  private buf = new Uint8Array(1024);
  private view = new DataView(this.buf.buffer);
  private pos = 4;

  constructor() {
    // CDR_LE encapsulation header
    this.buf[0] = 0x00;
    this.buf[1] = 0x01;
    this.buf[2] = 0x00;
    this.buf[3] = 0x00;
  }

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.byteLength) return;
    let nextLen = this.buf.byteLength * 2;
    while (nextLen < this.pos + extra) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(this.buf);
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  private align(n: number): void {
    const mod = (this.pos - 4) % n;
    if (mod !== 0) {
      const pad = n - mod;
      this.ensure(pad);
      this.pos += pad;
    }
  }

  writeBool(v: boolean): void {
    this.writeUint8(v ? 1 : 0);
  }

  writeInt8(v: number): void {
    this.ensure(1);
    this.view.setInt8(this.pos++, v);
  }

  writeUint8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos++, v);
  }

  writeUint16(v: number): void {
    this.align(2);
    this.ensure(2);
    this.view.setUint16(this.pos, v, true);
    this.pos += 2;
  }

  writeInt32(v: number): void {
    this.align(4);
    this.ensure(4);
    this.view.setInt32(this.pos, v, true);
    this.pos += 4;
  }

  writeUint32(v: number): void {
    this.align(4);
    this.ensure(4);
    this.view.setUint32(this.pos, v, true);
    this.pos += 4;
  }

  writeFloat32(v: number): void {
    this.align(4);
    this.ensure(4);
    this.view.setFloat32(this.pos, v, true);
    this.pos += 4;
  }

  writeFloat64(v: number): void {
    this.align(8);
    this.ensure(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  writeString(s: string): void {
    const enc = new TextEncoder().encode(s);
    this.writeUint32(enc.byteLength + 1);
    this.ensure(enc.byteLength + 1);
    this.buf.set(enc, this.pos);
    this.pos += enc.byteLength;
    this.buf[this.pos++] = 0;
  }

  writeHeader(sec: number, nsec: number, frameId: string): void {
    this.writeInt32(sec);
    this.writeUint32(nsec);
    this.writeString(frameId);
  }

  writePose3(x: number, y: number, z: number, qx = 0, qy = 0, qz = 0, qw = 1): void {
    this.writeFloat64(x);
    this.writeFloat64(y);
    this.writeFloat64(z);
    this.writeFloat64(qx);
    this.writeFloat64(qy);
    this.writeFloat64(qz);
    this.writeFloat64(qw);
  }

  writeBytes(bytes: Uint8Array): void {
    this.writeUint32(bytes.byteLength);
    this.ensure(bytes.byteLength);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.byteLength;
  }

  writeFloat32Array(vals: number[]): void {
    this.writeUint32(vals.length);
    if (vals.length === 0) return;
    this.align(4);
    this.ensure(vals.length * 4);
    for (const v of vals) this.writeFloat32(v);
  }

  writeFloat64Array(vals: number[]): void {
    this.writeUint32(vals.length);
    if (vals.length === 0) return;
    this.align(8);
    this.ensure(vals.length * 8);
    for (const v of vals) this.writeFloat64(v);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

function makeLoopbackFrame(
  kind: keyof typeof LOOPBACK_CODE_BY_KIND,
  encoding: number,
  stampNs: bigint,
  topic: string,
  payload: Uint8Array,
): Uint8Array {
  const topicBytes = new TextEncoder().encode(topic);
  const out = new Uint8Array(14 + topicBytes.byteLength + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, LOOPBACK_CODE_BY_KIND[kind]);
  view.setUint8(1, encoding);
  view.setBigUint64(2, stampNs, true);
  view.setUint32(10, topicBytes.byteLength, true);
  out.set(topicBytes, 14);
  out.set(payload, 14 + topicBytes.byteLength);
  return out;
}

describe('cdrDecoder & WorkerDecodeClient', () => {
  it('decodes PointCloud2 CDR with FLOAT64 xyz + intensity and computes AABB bounds', () => {
    const w = new TestCdrWriter();
    w.writeHeader(10, 500_000_000, 'lidar_link');
    w.writeUint32(1); // height
    w.writeUint32(3); // width
    w.writeUint32(4); // fields
    // x, y, z as FLOAT64 (8), intensity as FLOAT32 (7)
    for (const [name, off, dt] of [
      ['x', 0, 8],
      ['y', 8, 8],
      ['z', 16, 8],
      ['intensity', 24, 7],
    ] as const) {
      w.writeString(name);
      w.writeUint32(off);
      w.writeUint8(dt);
      w.writeUint32(1);
    }
    w.writeBool(false); // is_bigendian
    w.writeUint32(28); // point_step
    w.writeUint32(84); // row_step

    const ptData = new Uint8Array(84);
    const dv = new DataView(ptData.buffer);
    const pts = [
      [-1.5, 2.0, 0.25, 100],
      [3.5, -4.0, 1.5, 200],
      [0.0, 0.5, -0.75, 50],
    ];
    pts.forEach(([x, y, z, inten], idx) => {
      const base = idx * 28;
      dv.setFloat64(base, x!, true);
      dv.setFloat64(base + 8, y!, true);
      dv.setFloat64(base + 16, z!, true);
      dv.setFloat32(base + 24, inten!, true);
    });
    w.writeBytes(ptData);
    w.writeBool(true);

    const env = decodeCdrTelemetry('points', '/points', w.toUint8Array());
    expect(env.kind).toBe('points');
    expect(env.frameId).toBe('lidar_link');
    expect(env.stampSec).toBeCloseTo(10.5, 6);
    expect(env.payload.type).toBe('points');
    if (env.payload.type === 'points') {
      expect(env.payload.sourcePointCount).toBe(3);
      expect(env.payload.sampledPointCount).toBe(3);
      expect(env.payload.points[0]).toBeCloseTo(-1.5, 5);
      expect(env.payload.points[4]).toBeCloseTo(-4.0, 5);
      expect(env.payload.intensities?.[1]).toBeCloseTo(200, 4);
      expect(env.payload.minX).toBeCloseTo(-1.5, 5);
      expect(env.payload.maxX).toBeCloseTo(3.5, 5);
      expect(env.payload.minY).toBeCloseTo(-4.0, 5);
      expect(env.payload.maxY).toBeCloseTo(2.0, 5);
      expect(env.payload.minZ).toBeCloseTo(-0.75, 5);
      expect(env.payload.maxZ).toBeCloseTo(1.5, 5);
    }
  });

  it('enforces 16 MiB PointCloud2 cap and 250k stride-downsample cap', () => {
    // 1. Over 16 MiB cap in CDR header
    const oversized = new TestCdrWriter();
    oversized.writeHeader(1, 0, 'lidar_link');
    oversized.writeUint32(1);
    oversized.writeUint32(2_000_000);
    oversized.writeUint32(3);
    for (const [name, off] of [
      ['x', 0],
      ['y', 4],
      ['z', 8],
    ] as const) {
      oversized.writeString(name);
      oversized.writeUint32(off);
      oversized.writeUint8(7);
      oversized.writeUint32(1);
    }
    oversized.writeBool(false);
    oversized.writeUint32(12);
    oversized.writeUint32(24_000_000); // > 16 MiB
    oversized.writeUint32(24_000_000);
    expect(() => decodeCdrTelemetry('points', '/points', oversized.toUint8Array())).toThrow();

    // 2. 300,000 points at 12 bytes/pt (3.6 MiB < 16 MiB) -> stride-downsampled <= 250,000
    const count = 300_000;
    const rawBytes = new Uint8Array(count * 12);
    const dv = new DataView(rawBytes.buffer);
    for (let i = 0; i < count; i++) {
      dv.setFloat32(i * 12, i * 0.001, true);
      dv.setFloat32(i * 12 + 4, 1.0, true);
      dv.setFloat32(i * 12 + 8, 0.5, true);
    }
    const env = decodeJsonTelemetry('points', '/points', {
      header: { stamp: { sec: 2, nanosec: 0 }, frame_id: 'lidar_link' },
      height: 1,
      width: count,
      fields: [
        { name: 'x', offset: 0, datatype: 7, count: 1 },
        { name: 'y', offset: 4, datatype: 7, count: 1 },
        { name: 'z', offset: 8, datatype: 7, count: 1 },
      ],
      is_bigendian: false,
      point_step: 12,
      row_step: count * 12,
      data: rawBytes,
    });
    expect(env.payload.type).toBe('points');
    if (env.payload.type === 'points') {
      expect(env.payload.sourcePointCount).toBe(300_000);
      expect(env.payload.sampledPointCount).toBeLessThanOrEqual(TELEMETRY_LIMITS.MAX_POINT_SAMPLES);
      expect(env.payload.sampledPointCount).toBe(150_000); // stride=2
    }
  });

  it('enforces OccupancyGrid 4M cap and -1..100 cell bounds', () => {
    // Valid CDR OccupancyGrid
    const w = new TestCdrWriter();
    w.writeHeader(5, 0, 'map');
    w.writeInt32(5);
    w.writeUint32(0);
    w.writeFloat32(0.05);
    w.writeUint32(2);
    w.writeUint32(2);
    w.writePose3(-1, -2, 0, 0, 0, 0, 1);
    const cells = new Int8Array([-1, 0, 50, 100]);
    w.writeBytes(new Uint8Array(cells.buffer));
    const env = decodeCdrTelemetry('map', '/map', w.toUint8Array());
    expect(env.payload.type).toBe('map');
    if (env.payload.type === 'map') {
      expect(env.payload.width).toBe(2);
      expect(env.payload.height).toBe(2);
      expect(Array.from(env.payload.cells)).toEqual([-1, 0, 50, 100]);
    }

    // Cell value 101 rejected
    expect(() =>
      decodeJsonTelemetry('map', '/map', {
        header: { stamp: { sec: 1, nanosec: 0 }, frame_id: 'map' },
        info: { resolution: 0.05, width: 2, height: 1, origin: {} },
        data: [0, 101],
      }),
    ).toThrow(/out of bounds/i);

    // > 4_194_304 cells rejected
    expect(() =>
      decodeJsonTelemetry('map', '/map', {
        header: { stamp: { sec: 1, nanosec: 0 }, frame_id: 'map' },
        info: { resolution: 0.05, width: 2049, height: 2049, origin: {} },
        data: [],
      }),
    ).toThrow(/out of bounds/i);
  });

  it('decodes all remaining 8 telemetry kinds (CDR + JSON) and Loopback WS frames', () => {
    // LaserScan CDR
    const scanW = new TestCdrWriter();
    scanW.writeHeader(1, 0, 'laser');
    scanW.writeFloat32(0);
    scanW.writeFloat32(Math.PI);
    scanW.writeFloat32(Math.PI / 2);
    scanW.writeFloat32(0);
    scanW.writeFloat32(0);
    scanW.writeFloat32(0.1);
    scanW.writeFloat32(10.0);
    scanW.writeFloat32Array([1.0, 2.0, 99.0]); // 3rd out of range
    const scanEnv = decodeCdrTelemetry('scan', '/scan', scanW.toUint8Array());
    expect(scanEnv.payload.type).toBe('scan');
    if (scanEnv.payload.type === 'scan') {
      expect(scanEnv.payload.rangeCount).toBe(3);
      expect(scanEnv.payload.points.length).toBe(6); // 2 valid pts
      expect(scanEnv.payload.points[0]).toBeCloseTo(1.0, 4);
      expect(scanEnv.payload.points[4]).toBeCloseTo(2.0, 4);
    }

    // DepthImage 16UC1 CDR -> RGBA
    const depthW = new TestCdrWriter();
    depthW.writeHeader(1, 0, 'depth_cam');
    depthW.writeUint32(1); // height
    depthW.writeUint32(2); // width
    depthW.writeString('16UC1');
    depthW.writeUint8(0); // little endian
    depthW.writeUint32(4); // step
    const depthBytes = new Uint8Array(4);
    const depthView = new DataView(depthBytes.buffer);
    depthView.setUint16(0, 1000, true); // 1.0m
    depthView.setUint16(2, 3000, true); // 3.0m
    depthW.writeBytes(depthBytes);
    const depthEnv = decodeCdrTelemetry('depth', '/depth', depthW.toUint8Array());
    expect(depthEnv.payload.type).toBe('depth');
    if (depthEnv.payload.type === 'depth') {
      expect(depthEnv.payload.minMeters).toBeCloseTo(1.0, 3);
      expect(depthEnv.payload.maxMeters).toBeCloseTo(3.0, 3);
      expect(depthEnv.payload.rgba.length).toBe(8);
    }

    // DepthImage 32FC1 JSON Base64 -> RGBA
    const depth32 = new Float32Array([0.5, 2.5, Number.NaN, 5.0]);
    const depth32B64 = Buffer.from(depth32.buffer).toString('base64');
    const depth32Env = decodeJsonTelemetry('depth', '/depth32', {
      header: { stamp: { sec: 1, nanosec: 0 }, frame_id: 'depth_cam' },
      width: 2,
      height: 2,
      encoding: '32FC1',
      is_bigendian: false,
      step: 8,
      data: depth32B64,
    });
    expect(depth32Env.payload.type).toBe('depth');
    if (depth32Env.payload.type === 'depth') {
      expect(depth32Env.payload.minMeters).toBeCloseTo(0.5, 4);
      expect(depth32Env.payload.maxMeters).toBeCloseTo(5.0, 4);
      expect(depth32Env.payload.rgba.length).toBe(16);
      // NaN pixel (index 2) gets dark background [23, 26, 32, 255]
      expect(depth32Env.payload.rgba[8]).toBe(23);
      expect(depth32Env.payload.rgba[11]).toBe(255);
    }

    // NavSatFix CDR
    const fixW = new TestCdrWriter();
    fixW.writeHeader(2, 0, 'gps');
    fixW.writeInt8(2); // GBAS/RTK
    fixW.writeUint16(1);
    fixW.writeFloat64(22.5431);
    fixW.writeFloat64(114.0579);
    fixW.writeFloat64(18.5);
    const hVar = (0.02 * 0.02) / 2;
    for (const v of [hVar, 0, 0, 0, hVar, 0, 0, 0, 0.04 * 0.04]) fixW.writeFloat64(v);
    fixW.writeUint8(2); // DIAGONAL_KNOWN
    const fixEnv = decodeCdrTelemetry('fix', '/fix', fixW.toUint8Array());
    expect(fixEnv.payload.type).toBe('fix');
    if (fixEnv.payload.type === 'fix') {
      expect(fixEnv.payload.latitude).toBeCloseTo(22.5431, 6);
      expect(fixEnv.payload.horizontalAccuracyM).toBeCloseTo(0.02, 4);
      expect(fixEnv.payload.verticalAccuracyM).toBeCloseTo(0.04, 4);
    }

    // BatteryState CDR & Loopback frame
    const batW = new TestCdrWriter();
    batW.writeHeader(3, 0, 'battery');
    batW.writeFloat32(48.2);
    batW.writeFloat32(34.5);
    batW.writeFloat32(-5.4);
    batW.writeFloat32(10);
    batW.writeFloat32(20);
    batW.writeFloat32(20);
    batW.writeFloat32(0.84);
    const lbFrame = makeLoopbackFrame('battery', LOOPBACK_ENCODING_CDR, 3_000_000_000n, '/battery', batW.toUint8Array());
    const batEnv = decodeLoopbackBinaryFrame(lbFrame);
    expect(batEnv.payload.type).toBe('battery');
    if (batEnv.payload.type === 'battery') {
      expect(batEnv.payload.voltage).toBeCloseTo(48.2, 2);
      expect(batEnv.payload.percentage).toBeCloseTo(0.84, 3);
    }

    // Loopback error frame decoding
    const errBytes = new TextEncoder().encode('crc mismatch');
    const errEnv = decodeLoopbackBinaryFrame(
      makeLoopbackFrame('map', 2, 1_000_000_000n, '/map', errBytes),
    );
    expect(errEnv.kind).toBe('map');
    expect(errEnv.payload.type).toBe('error');
    if (errEnv.payload.type === 'error') {
      expect(errEnv.payload.message).toBe('crc mismatch');
    }

    // Odometry CDR
    const odomW = new TestCdrWriter();
    odomW.writeHeader(4, 0, 'odom');
    odomW.writeString('base_link');
    odomW.writePose3(1.5, -0.5, 0.2, 0, 0, 0, 1);
    for (let i = 0; i < 36; i++) odomW.writeFloat64(0);
    odomW.writeFloat64(0.8);
    odomW.writeFloat64(0.1);
    odomW.writeFloat64(0);
    odomW.writeFloat64(0);
    odomW.writeFloat64(0);
    odomW.writeFloat64(0.35);
    const odomEnv = decodeCdrTelemetry('odom', '/odom', odomW.toUint8Array());
    expect(odomEnv.payload.type).toBe('odom');
    if (odomEnv.payload.type === 'odom') {
      expect(odomEnv.payload.childFrameId).toBe('base_link');
      expect(odomEnv.payload.pose.x).toBeCloseTo(1.5, 5);
      expect(odomEnv.payload.angularZ).toBeCloseTo(0.35, 5);
    }

    // Diagnostics JSON via Loopback
    const diagBytes = new TextEncoder().encode(
      JSON.stringify({
        header: { stamp: { sec: 5, nanosec: 0 }, frame_id: '' },
        status: [{ level: 1, name: 'imu', message: 'warm' }],
      }),
    );
    const diagEnv = decodeLoopbackBinaryFrame(
      makeLoopbackFrame('diagnostics', LOOPBACK_ENCODING_JSON, 5_000_000_000n, '/diagnostics', diagBytes),
    );
    expect(diagEnv.payload.type).toBe('diagnostics');
    if (diagEnv.payload.type === 'diagnostics') {
      expect(diagEnv.payload.entries[0]?.name).toBe('imu');
    }

    // JointState CDR
    const jW = new TestCdrWriter();
    jW.writeHeader(6, 0, 'base_link');
    jW.writeUint32(2);
    jW.writeString('joint_1');
    jW.writeString('joint_2');
    jW.writeFloat64Array([0.5, -1.2]);
    jW.writeFloat64Array([0.1, 0.0]);
    jW.writeFloat64Array([2.0, 3.0]);
    const jEnv = decodeCdrTelemetry('joints', '/joint_states', jW.toUint8Array());
    expect(jEnv.payload.type).toBe('joints');
    if (jEnv.payload.type === 'joints') {
      expect(jEnv.payload.names).toEqual(['joint_1', 'joint_2']);
      expect(jEnv.payload.positions[1]).toBeCloseTo(-1.2, 6);
    }

    // TFMessage CDR
    const tfW = new TestCdrWriter();
    tfW.writeUint32(1);
    tfW.writeHeader(7, 0, 'map');
    tfW.writeString('odom');
    tfW.writePose3(2, 3, 0, 0, 0, 0, 1);
    const tfEnv = decodeCdrTelemetry('tf_static', '/tf_static', tfW.toUint8Array());
    expect(tfEnv.payload.type).toBe('tf');
    if (tfEnv.payload.type === 'tf') {
      expect(tfEnv.payload.isStatic).toBe(true);
      expect(tfEnv.payload.transforms[0]?.parent).toBe('map');
      expect(tfEnv.payload.transforms[0]?.child).toBe('odom');
    }
  });

  it('evicts queued stale frames in per-sensor-kind capacity=1 queue and drops stale generation frames', async () => {
    const client = new WorkerDecodeClient({ forceInline: true });
    const received: TelemetryEnvelope[] = [];
    client.onDecoded((env) => received.push(env));

    // Enqueue 5 frames synchronously for 'battery' + 1 for 'odom'
    for (let v = 1; v <= 5; v++) {
      client.decode({
        kind: 'battery',
        topic: '/battery',
        source: 'ROS',
        encoding: 'json',
        stampSec: v,
        payload: JSON.stringify({ voltage: 40 + v, current: 1, percentage: 0.5, temperature: 30 }),
      });
    }
    client.decode({
      kind: 'odom',
      topic: '/odom',
      source: 'ROS',
      encoding: 'json',
      stampSec: 1,
      payload: JSON.stringify({
        header: { stamp: { sec: 1, nanosec: 0 }, frame_id: 'odom' },
        child_frame_id: 'base_link',
        pose: { pose: { position: { x: 1, y: 2, z: 0 }, orientation: { w: 1 } } },
        twist: { twist: { linear: { x: 0.2, y: 0 }, angular: { z: 0 } } },
      }),
    });

    await client.flush();

    expect(received.length).toBe(2);
    const bat = received.find((e) => e.kind === 'battery');
    expect(bat?.payload.type).toBe('battery');
    if (bat?.payload.type === 'battery') {
      expect(bat.payload.voltage).toBe(45); // Only frame 5 survived
    }
    const stats = client.getStats();
    expect(stats.decoded).toBe(2);
    expect(stats.dropped).toBe(4);

    // Generation bump drops queued frames from old generation
    client.decode({
      kind: 'battery',
      topic: '/battery',
      source: 'ROS',
      encoding: 'json',
      stampSec: 10,
      payload: JSON.stringify({ voltage: 99, current: 0, percentage: 1, temperature: 25 }),
    });
    const newGen = client.bumpGeneration();
    await client.flush();

    expect(newGen).toBe(1);
    expect(client.getStats().decoded).toBe(2);
    expect(client.getStats().dropped).toBe(5);

    client.dispose();
  });
});

it('isolates worker generation counters and continues inline after a worker failure', async () => {
  const terminate = vi.fn();
  let worker!: Worker;
  vi.stubGlobal('Worker', class {
    constructor() { worker = this as unknown as Worker; }
    postMessage() {}
    terminate = terminate;
  });
  const client = new WorkerDecodeClient();
  try {
    const receive = (data: object) => worker.onmessage!(new MessageEvent('message', { data }));
    const decoded = vi.fn();
    client.onDecoded(decoded);
    receive({ type: 'evicted', generation: 0, evictedTotal: 3 });
    expect(client.getStats().dropped).toBe(3);
    client.bumpGeneration(true);
    receive({ type: 'decoded', generation: 0, evictedTotal: 4 });
    receive({ type: 'generation-ready', generation: 1, evictedTotal: 5 });
    expect(client.getStats()).toMatchObject({ decoded: 0, errors: 0, dropped: 0 });
    expect(decoded).not.toHaveBeenCalled();
    receive({ type: 'evicted', generation: 1, evictedTotal: 6 });
    worker.onerror!({ message: 'worker stopped' } as ErrorEvent);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(client.isWorkerBacked).toBe(false);
    client.decode({
      kind: 'battery', topic: '/battery', source: 'ROS', encoding: 'json', stampSec: 1,
      payload: JSON.stringify({ voltage: 42, current: 1, percentage: 0.5, temperature: 30 }),
    });
    await client.flush();
    expect(client.getStats()).toMatchObject({ decoded: 1, errors: 1, dropped: 1 });
    expect(decoded).toHaveBeenCalledTimes(1);
  } finally {
    client.dispose();
    vi.unstubAllGlobals();
  }
});
