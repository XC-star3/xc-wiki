import { BinaryOpcode, type IWebSocket } from '@foxglove/ws-protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  ARM_6DOF_JOINT_NAMES,
  CdrTelemetryCodec,
  ControlGatewayTransport,
  FoxgloveBridgeTelemetryTransport,
  GamepadManager,
  IDENTITY_POSE3,
  MockSimTransport,
  QUADRUPED_JOINT_NAMES,
  WhepClient,
  armPreset,
  quadrupedPreset,
  type BatteryPayload,
  type DiagnosticsPayload,
  type JointStatePayload,
  type LaserScanPayload,
  type NavSatFixPayload,
  type OccupancyGridPayload,
  type OdometryPayload,
  type PointCloudPayload,
  type TelemetryEnvelope,
  type TfPayload,
  type WebSocketLike,
} from '../src/index.js';

function buildFoxgloveMessageFrame(subscriptionId: number, timestampNs: bigint, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(13 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, BinaryOpcode.MESSAGE_DATA);
  view.setUint32(1, subscriptionId, true);
  view.setBigUint64(5, timestampNs, true);
  out.set(payload, 13);
  return out;
}

class MockFoxgloveWs implements IWebSocket {
  binaryType = 'arraybuffer';
  protocol = 'foxglove.websocket.v1';
  onerror: ((event: unknown) => void) | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  public readonly sentTexts: string[] = [];
  public closed = false;

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof data === 'string') {
      this.sentTexts.push(data);
    } else {
      throw new Error('Read-only Foxglove client must not send binary messages');
    }
  }

  close(): void {
    this.closed = true;
    this.onclose?.({ code: 1000, reason: 'closed' });
  }

  emitOpen(): void {
    this.onopen?.({});
  }

  emitJson(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }

  emitBinary(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
  }
}

describe('CdrTelemetryCodec & FoxgloveBridgeTelemetryTransport', () => {
  it('roundtrips all 10 ROS 2 CDR schemas (+ tf_static)', () => {
    const profile = quadrupedPreset();

    // 1. OccupancyGrid (map)
    const cells = new Int8Array(16).fill(0);
    cells[0] = -1;
    cells[5] = 100;
    const mapEnv: TelemetryEnvelope = {
      kind: 'map',
      topic: profile.extensions.mapTopic,
      source: 'FOXGLOVE_WS',
      sequence: 1,
      receivedAtMs: 100,
      stampSec: 12.5,
      frameId: 'map',
      payload: {
        type: 'map',
        width: 4,
        height: 4,
        resolution: 0.05,
        origin: IDENTITY_POSE3,
        cells,
      } satisfies OccupancyGridPayload,
    };
    const mapDec = CdrTelemetryCodec.decode({
      kind: 'map',
      topic: '/map',
      cdrBytes: CdrTelemetryCodec.encode(mapEnv)!,
    });
    expect(mapDec.payload.type).toBe('map');
    if (mapDec.payload.type === 'map') {
      expect(mapDec.payload.width).toBe(4);
      expect(mapDec.payload.cells[0]).toBe(-1);
      expect(mapDec.payload.cells[5]).toBe(100);
    }

    // 2. PointCloud2 (points) with intensity + downsampling
    const pts = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const intensities = new Float32Array([10, 20, 30, 40]);
    const pcEnv: TelemetryEnvelope = {
      kind: 'points',
      topic: '/points',
      source: 'FOXGLOVE_WS',
      sequence: 2,
      receivedAtMs: 100,
      stampSec: 13.0,
      frameId: 'lidar_link',
      payload: {
        type: 'points',
        points: pts,
        intensities,
        sourcePointCount: 4,
        sampledPointCount: 4,
        minX: 1,
        maxX: 10,
        minY: 2,
        maxY: 11,
        minZ: 3,
        maxZ: 12,
      } satisfies PointCloudPayload,
    };
    const pcDec = CdrTelemetryCodec.decode({
      kind: 'points',
      topic: '/points',
      cdrBytes: CdrTelemetryCodec.encode(pcEnv)!,
      maxPointSamples: 2,
    });
    expect(pcDec.payload.type).toBe('points');
    if (pcDec.payload.type === 'points') {
      expect(pcDec.payload.sourcePointCount).toBe(4);
      expect(pcDec.payload.sampledPointCount).toBe(2);
      expect(pcDec.payload.intensities?.[0]).toBeCloseTo(10);
      expect(pcDec.payload.intensities?.[1]).toBeCloseTo(40);
    }

    // 3. LaserScan (scan)
    const scanEnv: TelemetryEnvelope = {
      kind: 'scan',
      topic: '/scan',
      source: 'FOXGLOVE_WS',
      sequence: 3,
      receivedAtMs: 100,
      stampSec: 14.0,
      frameId: 'lidar_link',
      payload: {
        type: 'scan',
        points: new Float32Array([2, 0, 0, 0, 3, 0]),
        rangeCount: 2,
      } satisfies LaserScanPayload,
    };
    const scanDec = CdrTelemetryCodec.decode({
      kind: 'scan',
      topic: '/scan',
      cdrBytes: CdrTelemetryCodec.encode(scanEnv)!,
    });
    expect(scanDec.payload.type).toBe('scan');
    if (scanDec.payload.type === 'scan') {
      expect(scanDec.payload.rangeCount).toBe(2);
      expect(scanDec.payload.points[0]).toBeCloseTo(2, 3);
      expect(scanDec.payload.points[4]).toBeCloseTo(3, 3);
    }

    // 4. Image (depth 16UC1 and 32FC1)
    const depth16 = CdrTelemetryCodec.encodeDepthImage({
      stampSec: 15.0,
      frameId: 'cam_depth',
      width: 4,
      height: 2,
      encoding: '16UC1',
      values: new Uint16Array([500, 1000, 2000, 3000, 4000, 5000, 6000, 0]),
    });
    const depth16Dec = CdrTelemetryCodec.decode({ kind: 'depth', topic: '/depth', cdrBytes: depth16 });
    expect(depth16Dec.payload.type).toBe('depth');
    if (depth16Dec.payload.type === 'depth') {
      expect(depth16Dec.payload.width).toBe(4);
      expect(depth16Dec.payload.height).toBe(2);
      expect(depth16Dec.payload.minMeters).toBeCloseTo(0.5, 2);
      expect(depth16Dec.payload.maxMeters).toBeCloseTo(6.0, 2);
      expect(depth16Dec.payload.rgba.length).toBe(4 * 2 * 4);
    }

    const depth32 = CdrTelemetryCodec.encodeDepthImage({
      stampSec: 15.5,
      frameId: 'cam_depth',
      width: 2,
      height: 2,
      encoding: '32FC1',
      values: new Float32Array([1.2, 2.4, 3.6, 4.8]),
    });
    const depth32Dec = CdrTelemetryCodec.decode({ kind: 'depth', topic: '/depth', cdrBytes: depth32 });
    expect(depth32Dec.payload.type).toBe('depth');
    if (depth32Dec.payload.type === 'depth') {
      expect(depth32Dec.payload.minMeters).toBeCloseTo(1.2, 3);
      expect(depth32Dec.payload.maxMeters).toBeCloseTo(4.8, 3);
    }

    // 5. NavSatFix (fix)
    const fixEnv: TelemetryEnvelope = {
      kind: 'fix',
      topic: '/fix',
      source: 'FOXGLOVE_WS',
      sequence: 5,
      receivedAtMs: 100,
      stampSec: 16.0,
      frameId: 'gps',
      payload: {
        type: 'fix',
        status: 2,
        serviceBitmask: 15,
        latitude: 22.5431,
        longitude: 114.0579,
        altitude: 18.5,
        horizontalAccuracyM: 0.02,
        verticalAccuracyM: 0.04,
        covarianceType: 2,
      } satisfies NavSatFixPayload,
    };
    const fixDec = CdrTelemetryCodec.decode({
      kind: 'fix',
      topic: '/fix',
      cdrBytes: CdrTelemetryCodec.encode(fixEnv)!,
    });
    expect(fixDec.payload.type).toBe('fix');
    if (fixDec.payload.type === 'fix') {
      expect(fixDec.payload.latitude).toBeCloseTo(22.5431, 6);
      expect(fixDec.payload.longitude).toBeCloseTo(114.0579, 6);
      expect(fixDec.payload.horizontalAccuracyM).toBeCloseTo(0.02, 4);
      expect(fixDec.payload.verticalAccuracyM).toBeCloseTo(0.04, 4);
    }

    // 6. BatteryState (battery)
    const batEnv: TelemetryEnvelope = {
      kind: 'battery',
      topic: '/battery_state',
      source: 'FOXGLOVE_WS',
      sequence: 6,
      receivedAtMs: 100,
      stampSec: 17.0,
      frameId: 'base_link',
      payload: {
        type: 'battery',
        voltage: 48.2,
        current: 5.5,
        percentage: 0.87,
        temperature: 33.5,
      } satisfies BatteryPayload,
    };
    const batDec = CdrTelemetryCodec.decode({
      kind: 'battery',
      topic: '/battery_state',
      cdrBytes: CdrTelemetryCodec.encode(batEnv)!,
    });
    expect(batDec.payload.type).toBe('battery');
    if (batDec.payload.type === 'battery') {
      expect(batDec.payload.voltage).toBeCloseTo(48.2, 3);
      expect(batDec.payload.percentage).toBeCloseTo(0.87, 3);
    }

    // 7. Odometry (odom)
    const odomEnv: TelemetryEnvelope = {
      kind: 'odom',
      topic: '/odom',
      source: 'FOXGLOVE_WS',
      sequence: 7,
      receivedAtMs: 100,
      stampSec: 18.0,
      frameId: 'odom',
      payload: {
        type: 'odom',
        childFrameId: 'base_link',
        pose: { x: 1.5, y: -2.0, z: 0.3, qx: 0, qy: 0, qz: 0, qw: 1 },
        linearX: 0.6,
        linearY: 0.1,
        angularZ: -0.3,
      } satisfies OdometryPayload,
    };
    const odomDec = CdrTelemetryCodec.decode({
      kind: 'odom',
      topic: '/odom',
      cdrBytes: CdrTelemetryCodec.encode(odomEnv)!,
    });
    expect(odomDec.payload.type).toBe('odom');
    if (odomDec.payload.type === 'odom') {
      expect(odomDec.payload.childFrameId).toBe('base_link');
      expect(odomDec.payload.pose.x).toBeCloseTo(1.5, 5);
      expect(odomDec.payload.angularZ).toBeCloseTo(-0.3, 5);
    }

    // 8. DiagnosticArray (diagnostics)
    const diagEnv: TelemetryEnvelope = {
      kind: 'diagnostics',
      topic: '/diagnostics',
      source: 'FOXGLOVE_WS',
      sequence: 8,
      receivedAtMs: 100,
      stampSec: 19.0,
      frameId: 'base_link',
      payload: {
        type: 'diagnostics',
        entries: [
          { name: 'motor_fl', level: 0, message: 'OK' },
          { name: 'lidar', level: 1, message: 'Warm' },
        ],
      } satisfies DiagnosticsPayload,
    };
    const diagDec = CdrTelemetryCodec.decode({
      kind: 'diagnostics',
      topic: '/diagnostics',
      cdrBytes: CdrTelemetryCodec.encode(diagEnv)!,
    });
    expect(diagDec.payload.type).toBe('diagnostics');
    if (diagDec.payload.type === 'diagnostics') {
      expect(diagDec.payload.entries).toHaveLength(2);
      expect(diagDec.payload.entries[1]!.name).toBe('lidar');
    }

    // 9. JointState (joints)
    const jointsEnv: TelemetryEnvelope = {
      kind: 'joints',
      topic: '/joint_states',
      source: 'FOXGLOVE_WS',
      sequence: 9,
      receivedAtMs: 100,
      stampSec: 20.0,
      frameId: 'base_link',
      payload: {
        type: 'joints',
        names: ['joint_1', 'joint_2'],
        positions: new Float64Array([0.5, -0.75]),
        velocities: new Float64Array([0.1, -0.2]),
        efforts: new Float64Array([2.5, 3.0]),
      } satisfies JointStatePayload,
    };
    const jointsDec = CdrTelemetryCodec.decode({
      kind: 'joints',
      topic: '/joint_states',
      cdrBytes: CdrTelemetryCodec.encode(jointsEnv)!,
    });
    expect(jointsDec.payload.type).toBe('joints');
    if (jointsDec.payload.type === 'joints') {
      expect(jointsDec.payload.names).toEqual(['joint_1', 'joint_2']);
      expect(jointsDec.payload.positions[1]).toBeCloseTo(-0.75, 6);
    }

    // 10. TFMessage (tf & tf_static)
    const tfEnv: TelemetryEnvelope = {
      kind: 'tf_static',
      topic: '/tf_static',
      source: 'FOXGLOVE_WS',
      sequence: 10,
      receivedAtMs: 100,
      stampSec: 21.0,
      frameId: 'map',
      payload: {
        type: 'tf',
        isStatic: true,
        transforms: [
          {
            parent: 'base_link',
            child: 'lidar_link',
            pose: { x: 0.2, y: 0, z: 0.15, qx: 0, qy: 0, qz: 0, qw: 1 },
            stampSec: 21.0,
            isStatic: true,
          },
        ],
      } satisfies TfPayload,
    };
    const tfDec = CdrTelemetryCodec.decode({
      kind: 'tf_static',
      topic: '/tf_static',
      cdrBytes: CdrTelemetryCodec.encode(tfEnv)!,
    });
    expect(tfDec.payload.type).toBe('tf');
    if (tfDec.payload.type === 'tf') {
      expect(tfDec.payload.isStatic).toBe(true);
      expect(tfDec.payload.transforms[0]!.child).toBe('lidar_link');
    }
  });

  it('connects read-only FoxgloveBridgeTelemetryTransport, subscribes, decodes CDR, and auto-reconnects', () => {
    vi.useFakeTimers();
    const sockets: MockFoxgloveWs[] = [];
    let now = 5000;
    const transport = new FoxgloveBridgeTelemetryTransport({
      clock: () => now,
      reconnectDelayMs: 500,
      webSocketFactory: () => {
        const ws = new MockFoxgloveWs();
        sockets.push(ws);
        return ws;
      },
    });

    const received: TelemetryEnvelope[] = [];
    const connStates: boolean[] = [];
    transport.setListener({
      onConnectionChanged: (c) => connStates.push(c),
      onEnvelope: (env) => received.push(env),
    });

    const profile = quadrupedPreset();
    transport.connect(profile);
    expect(sockets).toHaveLength(1);
    const ws1 = sockets[0]!;
    ws1.emitOpen();
    ws1.emitJson({
      op: 'serverInfo',
      name: 'foxglove-bridge',
      capabilities: ['clientPublish', 'parameters'],
      supportedEncodings: ['cdr'],
    });
    ws1.emitJson({
      op: 'advertise',
      channels: [
        { id: 10, topic: '/odom', encoding: 'cdr', schemaName: 'nav_msgs/msg/Odometry', schema: '' },
        { id: 11, topic: '/battery_state', encoding: 'cdr', schemaName: 'sensor_msgs/msg/BatteryState', schema: '' },
      ],
    });

    // Strictly read-only: only subscribe op sent
    expect(ws1.sentTexts.length).toBe(2);
    for (const txt of ws1.sentTexts) {
      expect(JSON.parse(txt).op).toBe('subscribe');
    }

    const subReq1 = JSON.parse(ws1.sentTexts[0]!) as { subscriptions: Array<{ id: number; channelId: number }> };
    const subId = subReq1.subscriptions[0]!.id;

    const odomCdr = CdrTelemetryCodec.encode({
      kind: 'odom',
      topic: '/odom',
      source: 'FOXGLOVE_WS',
      sequence: 1,
      receivedAtMs: now,
      stampSec: 1.0,
      frameId: 'odom',
      payload: {
        type: 'odom',
        childFrameId: 'base_link',
        pose: IDENTITY_POSE3,
        linearX: 0.9,
        linearY: 0,
        angularZ: 0.1,
      },
    })!;

    ws1.emitBinary(buildFoxgloveMessageFrame(subId, 1_000_000_000n, odomCdr));
    expect(received).toHaveLength(1);
    expect(received[0]!.kind).toBe('odom');
    expect(transport.isFresh(now)).toBe(true);

    // Simulate disconnect -> auto-reconnect + resubscribe
    ws1.close();
    expect(connStates[connStates.length - 1]).toBe(false);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    sockets[1]!.emitOpen();
    sockets[1]!.emitJson({
      op: 'advertise',
      channels: [{ id: 20, topic: '/odom', encoding: 'cdr', schemaName: 'nav_msgs/msg/Odometry', schema: '' }],
    });
    expect(sockets[1]!.sentTexts).toHaveLength(1);

    transport.disconnect();
    vi.useRealTimers();
  });

  it('supports ControlGatewayTransport raw + rosbridge modes, GamepadManager, and WhepClient', async () => {
    // ControlGatewayTransport rosbridge mode
    const profile = quadrupedPreset();
    const sent: string[] = [];
    let mockWs!: WebSocketLike;
    const gwTransport = new ControlGatewayTransport(profile, {
      mode: 'rosbridge',
      webSocketFactory: () => {
        mockWs = {
          readyState: 1,
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
          send: (d) => sent.push(String(d)),
          close: () => {},
        };
        return mockWs;
      },
    });
    gwTransport.connect();
    mockWs.onopen?.({});
    expect(sent.some((s) => s.includes('"advertise"'))).toBe(true);
    expect(sent.some((s) => s.includes('"subscribe"'))).toBe(true);

    const ok = gwTransport.send({
      protocol: 1,
      kind: 'emergency_stop',
      robot: profile.workbench.robotId,
      session: 's1',
      request: 'r1',
      sequence: 1,
      lease: '',
      challenge: '',
      inputFresh: false,
      inputCentered: false,
    });
    expect(ok).toBe(true);
    expect(sent[sent.length - 1]).toContain('"publish"');
    gwTransport.close();

    // GamepadManager
    const inputs: Array<{ id: string; value: number; kind: string }> = [];
    const gm = new GamepadManager({
      clock: () => 2000,
      onInput: (ev, kind) => inputs.push({ id: ev.id, value: ev.value, kind }),
    });
    gm.poll([
      {
        connected: true,
        id: 'Xbox Controller',
        index: 0,
        axes: [0.25, -0.5, 0.1, 0],
        buttons: [{ pressed: true, touched: true, value: 1 }],
        mapping: 'standard',
        timestamp: 2000,
        hapticActuators: [],
        vibrationActuator: null,
      } as unknown as Gamepad,
    ]);
    expect(gm.getStatus().connected).toBe(true);
    expect(inputs.find((i) => i.id === 'left_y')?.value).toBeCloseTo(0.5);
    expect(inputs.find((i) => i.id === 'c1' && i.kind === 'BUTTON')?.value).toBe(1);

    // WhepClient
    expect(
      WhepClient.parseIceLinkHeaders(
        '<stun:stun.l.google.com:19302>; rel="ice-server", <turn:turn.example.com:3478?transport=udp>; rel=ice-server',
      ),
    ).toEqual(['stun:stun.l.google.com:19302', 'turn:turn.example.com:3478?transport=udp']);

    const fetchCalls: Array<{ url: string; method: string; auth: string | null }> = [];
    const whep = new WhepClient({
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = new Headers(init?.headers);
        fetchCalls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          auth: hdrs.get('Authorization'),
        });
        if (init?.method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        return new Response('v=0\r\na=answer\r\n', {
          status: 201,
          headers: {
            Location: '/cam/whep/sess-99',
            Link: '<stun:stun.example.org:3478>; rel="ice-server"',
          },
        });
      }) as typeof fetch,
    });

    const ans = await whep.exchangeOffer('https://media.local/cam/whep', 'v=0\r\noffer', 'secret-bearer');
    expect(ans.sessionUrl).toBe('https://media.local/cam/whep/sess-99');
    expect(ans.iceServers).toEqual(['stun:stun.example.org:3478']);
    expect(fetchCalls[0]!.auth).toBe('Bearer secret-bearer');

    await whep.deleteSession(ans.sessionUrl!, 'secret-bearer');
    expect(fetchCalls[1]).toEqual({
      url: 'https://media.local/cam/whep/sess-99',
      method: 'DELETE',
      auth: 'Bearer secret-bearer',
    });
  });

  it('generates full telemetry suite from MockSimTransport (quadruped & arm)', () => {
    const quad = quadrupedPreset();
    const simQuad = new MockSimTransport(quad, { autoStartTimer: false, clock: () => 5000 });
    const envelopes = new Map<string, TelemetryEnvelope>();
    simQuad.setTelemetryListener({
      onConnectionChanged: () => {},
      onEnvelope: (env) => envelopes.set(env.kind, env),
    });
    simQuad.connect(quad);

    expect(envelopes.get('odom')?.payload.type).toBe('odom');
    expect(envelopes.get('battery')?.payload.type).toBe('battery');
    expect(envelopes.get('diagnostics')?.payload.type).toBe('diagnostics');
    expect(envelopes.get('tf')?.payload.type).toBe('tf');
    const jointsQ = envelopes.get('joints')?.payload as JointStatePayload;
    expect(jointsQ.names).toEqual(QUADRUPED_JOINT_NAMES);
    const mapQ = envelopes.get('map')?.payload as OccupancyGridPayload;
    expect(mapQ.width).toBe(128);
    expect(mapQ.height).toBe(128);
    const ptsQ = envelopes.get('points')?.payload as PointCloudPayload;
    expect(ptsQ.sampledPointCount).toBeGreaterThanOrEqual(6000);
    expect(ptsQ.intensities).not.toBeNull();
    const scanQ = envelopes.get('scan')?.payload as LaserScanPayload;
    expect(scanQ.rangeCount).toBe(360);
    const depthQ = envelopes.get('depth')?.payload as { width: number; height: number };
    expect(depthQ.width).toBe(64);
    expect(depthQ.height).toBe(48);
    const fixQ = envelopes.get('fix')?.payload as NavSatFixPayload;
    expect(fixQ.latitude).toBeCloseTo(22.5431, 3);
    expect(fixQ.longitude).toBeCloseTo(114.0579, 3);
    simQuad.close();

    const arm = armPreset();
    const simArm = new MockSimTransport(arm, { autoStartTimer: false, clock: () => 5000 });
    let armJoints: JointStatePayload | null = null;
    simArm.setTelemetryListener({
      onConnectionChanged: () => {},
      onEnvelope: (env) => {
        if (env.kind === 'joints') armJoints = env.payload as JointStatePayload;
      },
    });
    simArm.connect(arm);
    expect(armJoints?.names).toEqual(ARM_6DOF_JOINT_NAMES);
    simArm.close();
  });

  it('supports ROS1 ControlGateway message type, raw token auth, Foxglove routing/JSON/token redaction, and WHEP credentials', async () => {
    // 1. ControlGatewayTransport: ROS1 string type + raw mode auth
    const ros1Profile = quadrupedPreset();
    ros1Profile.ros.version = 'ROS1';
    const ros1Sent: string[] = [];
    let ros1Ws!: WebSocketLike;
    const gwRos1 = new ControlGatewayTransport(ros1Profile, {
      mode: 'rosbridge',
      webSocketFactory: () => {
        ros1Ws = {
          readyState: 1,
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
          send: (d) => ros1Sent.push(String(d)),
          close: () => {},
        };
        return ros1Ws;
      },
    });
    gwRos1.connect();
    ros1Ws.onopen?.({});
    expect(ros1Sent.some((s) => s.includes('"advertise"') && s.includes('"std_msgs/String"'))).toBe(true);
    expect(ros1Sent.some((s) => s.includes('"subscribe"') && s.includes('"std_msgs/String"'))).toBe(true);
    gwRos1.close();

    const rawProfile = quadrupedPreset();
    rawProfile.ros.webSocketUrl = 'ws://robot.local:9090/xc/control';
    const rawCtrlSent: string[] = [];
    const rawStatusSent: string[] = [];
    const rawWsByUrl = new Map<string, WebSocketLike>();
    const gwRaw = new ControlGatewayTransport(rawProfile, {
      mode: 'raw',
      webSocketFactory: (url) => {
        const target = url.endsWith('/xc/status') ? rawStatusSent : rawCtrlSent;
        const sock: WebSocketLike = {
          readyState: 1,
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
          send: (d) => target.push(String(d)),
          close: () => {},
        };
        rawWsByUrl.set(url, sock);
        return sock;
      },
    });
    gwRaw.connect('secret-raw-token');
    rawWsByUrl.get('ws://robot.local:9090/xc/control')?.onopen?.({});
    rawWsByUrl.get('ws://robot.local:9090/xc/status')?.onopen?.({});
    expect(rawCtrlSent[0]).toBe(
      JSON.stringify({ protocol: 1, kind: 'auth', token: 'secret-raw-token' }),
    );
    expect(rawStatusSent[0]).toBe(
      JSON.stringify({ protocol: 1, kind: 'auth', token: 'secret-raw-token' }),
    );
    gwRaw.close();

    // 2. FoxgloveBridgeTelemetryTransport: token without status leak, per-sensor routing & JSON encoding
    const fgProfile = quadrupedPreset();
    fgProfile.telemetry.battery = 'LCM'; // should be skipped by FoxgloveBridgeTelemetryTransport
    fgProfile.telemetry.odometry = 'FOXGLOVE_WS';
    fgProfile.telemetry.diagnostics = 'ROS';

    const fgUrls: string[] = [];
    const fgConnMsgs: string[] = [];
    const fgEnvelopes: TelemetryEnvelope[] = [];
    let fgWs!: MockFoxgloveWs;

    const fg = new FoxgloveBridgeTelemetryTransport({
      webSocketFactory: (url) => {
        fgUrls.push(url);
        fgWs = new MockFoxgloveWs();
        return fgWs;
      },
    });
    fg.setListener({
      onConnectionChanged: (_c, detail) => fgConnMsgs.push(detail),
      onEnvelope: (env) => fgEnvelopes.push(env),
    });

    fg.connect(fgProfile, 'fg-secret-tok');
    expect(fgUrls[0]).toContain('token=fg-secret-tok');
    fgWs.emitOpen();
    // Redacted from connection message
    expect(fgConnMsgs[fgConnMsgs.length - 1]).not.toContain('fg-secret-tok');

    fgWs.emitJson({
      op: 'advertise',
      channels: [
        { id: 1, topic: '/battery_state', encoding: 'cdr', schemaName: 'sensor_msgs/msg/BatteryState', schema: '' },
        { id: 2, topic: '/diagnostics', encoding: 'json', schemaName: 'diagnostic_msgs/msg/DiagnosticArray', schema: '' },
      ],
    });
    const subMsg = JSON.parse(fgWs.sentTexts[0]!) as { subscriptions: Array<{ id: number; channelId: number }> };
    // Channel 1 (/battery_state) skipped because telemetry.battery === 'LCM'
    expect(subMsg.subscriptions.map((s) => s.channelId)).toEqual([2]);

    const diagSubId = subMsg.subscriptions[0]!.id;
    const diagJsonBytes = new TextEncoder().encode(
      JSON.stringify({
        header: { frame_id: 'base_link' },
        status: [{ name: 'imu', level: 0, message: 'ok' }],
      }),
    );
    fgWs.emitBinary(buildFoxgloveMessageFrame(diagSubId, 2_000_000_000n, diagJsonBytes));
    expect(fgEnvelopes).toHaveLength(1);
    expect(fgEnvelopes[0]!.kind).toBe('diagnostics');
    if (fgEnvelopes[0]!.payload.type === 'diagnostics') {
      expect(fgEnvelopes[0]!.payload.entries[0]!.message).toBe('ok');
    }
    fg.disconnect();

    // 3. WhepClient.parseIceServerConfigs preserves TURN credentials
    expect(
      WhepClient.parseIceServerConfigs(
        '<turn:turn.example.com:3478>; rel="ice-server"; username="alice"; credential="pw-1", <stun:stun.example.com:3478>; rel=ice-server',
      ),
    ).toEqual([
      { urls: 'turn:turn.example.com:3478', username: 'alice', credential: 'pw-1' },
      { urls: 'stun:stun.example.com:3478' },
    ]);
  });
});
