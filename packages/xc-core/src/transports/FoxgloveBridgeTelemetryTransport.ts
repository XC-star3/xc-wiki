import { FoxgloveClient, type Channel, type IWebSocket, type MessageData } from '@foxglove/ws-protocol';
import type {
  DiagnosticItem,
  RobotProfile,
  TelemetryEnvelope,
  TelemetryKind,
  TelemetryPayload,
  TelemetrySourceKind,
  TelemetryTransport,
  TelemetryTransportListener,
} from '../contracts.js';
import { CdrTelemetryCodec, telemetryKindForSchemaName } from './CdrTelemetryCodec.js';

export interface FoxgloveBridgeOptions {
  webSocketFactory?: (url: string, protocols?: string | string[]) => IWebSocket;
  clock?: () => number;
  reconnectDelayMs?: number;
  freshnessTimeoutMs?: number;
  /**
   * Allowed `profile.telemetry` sources to subscribe to over Foxglove WebSocket.
   * Defaults to `['ROS', 'FOXGLOVE_WS']` so `'LCM'`-routed channels are skipped.
   */
  allowedSources?: ReadonlySet<TelemetrySourceKind>;
  /** Query parameter name used when passing a bearer token over WebSocket handshake. */
  tokenParamName?: string;
}

function defaultFoxgloveWsFactory(url: string, protocols?: string | string[]): IWebSocket {
  if (typeof WebSocket === 'undefined') {
    throw new Error('WebSocket is not available in this environment');
  }
  return new WebSocket(url, protocols) as unknown as IWebSocket;
}

interface SubscribedChannel {
  channelId: number;
  subscriptionId: number;
  topic: string;
  kind: TelemetryKind;
  encoding: 'cdr' | 'json';
}

function telemetrySourceForKind(kind: TelemetryKind, profile: RobotProfile): TelemetrySourceKind {
  switch (kind) {
    case 'battery':
      return profile.telemetry.battery;
    case 'odom':
      return profile.telemetry.odometry;
    case 'diagnostics':
      return profile.telemetry.diagnostics;
    case 'joints':
      return profile.telemetry.joints;
    case 'tf':
    case 'tf_static':
      return profile.telemetry.tf;
    case 'map':
      return profile.telemetry.map;
    case 'points':
      return profile.telemetry.pointCloud;
    case 'scan':
      return profile.telemetry.laserScan;
    case 'depth':
      return profile.telemetry.depth;
    case 'fix':
      return profile.telemetry.rtk;
  }
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function decodeJsonTelemetryPayload(
  kind: TelemetryKind,
  raw: Record<string, unknown>,
): TelemetryPayload | null {
  switch (kind) {
    case 'battery':
      return {
        type: 'battery',
        voltage: num(raw.voltage),
        current: num(raw.current),
        percentage: num(raw.percentage),
        temperature: num(raw.temperature, NaN),
      };
    case 'odom': {
      const poseWrap = (raw.pose as Record<string, unknown> | undefined)?.pose ?? raw.pose;
      const poseObj = (poseWrap ?? {}) as Record<string, unknown>;
      const pos = (poseObj.position ?? {}) as Record<string, unknown>;
      const ori = (poseObj.orientation ?? {}) as Record<string, unknown>;
      const twistWrap = (raw.twist as Record<string, unknown> | undefined)?.twist ?? raw.twist;
      const twistObj = (twistWrap ?? {}) as Record<string, unknown>;
      const lin = (twistObj.linear ?? {}) as Record<string, unknown>;
      const ang = (twistObj.angular ?? {}) as Record<string, unknown>;
      return {
        type: 'odom',
        childFrameId:
          typeof raw.childFrameId === 'string'
            ? raw.childFrameId
            : typeof raw.child_frame_id === 'string'
              ? raw.child_frame_id
              : 'base_link',
        pose: {
          x: num(pos.x ?? raw.x),
          y: num(pos.y ?? raw.y),
          z: num(pos.z ?? raw.z),
          qx: num(ori.x ?? raw.qx),
          qy: num(ori.y ?? raw.qy),
          qz: num(ori.z ?? raw.qz),
          qw: num(ori.w ?? raw.qw, 1),
        },
        linearX: num(lin.x ?? raw.linearX ?? raw.linear_x),
        linearY: num(lin.y ?? raw.linearY ?? raw.linear_y),
        angularZ: num(ang.z ?? raw.angularZ ?? raw.angular_z),
      };
    }
    case 'diagnostics': {
      const sourceEntries = Array.isArray(raw.entries)
        ? raw.entries
        : Array.isArray(raw.status)
          ? raw.status
          : [];
      const entries: DiagnosticItem[] = sourceEntries
        .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
        .map((e) => {
          const lvl = Math.min(3, Math.max(0, Math.trunc(num(e.level)))) as 0 | 1 | 2 | 3;
          return {
            name: typeof e.name === 'string' ? e.name : '',
            level: lvl,
            message: typeof e.message === 'string' ? e.message : '',
          };
        });
      return { type: 'diagnostics', entries };
    }
    case 'joints': {
      const namesRaw = Array.isArray(raw.names)
        ? raw.names
        : Array.isArray(raw.name)
          ? raw.name
          : [];
      const names = namesRaw.map((n) => String(n));
      const posArr = Array.isArray(raw.positions)
        ? raw.positions
        : Array.isArray(raw.position)
          ? raw.position
          : [];
      const velArr = Array.isArray(raw.velocities)
        ? raw.velocities
        : Array.isArray(raw.velocity)
          ? raw.velocity
          : [];
      const effArr = Array.isArray(raw.efforts)
        ? raw.efforts
        : Array.isArray(raw.effort)
          ? raw.effort
          : [];
      return {
        type: 'joints',
        names,
        positions: Float64Array.from(posArr.map((v) => num(v))),
        velocities: Float64Array.from(velArr.map((v) => num(v))),
        efforts: Float64Array.from(effArr.map((v) => num(v))),
      };
    }
    case 'fix': {
      const statusObj =
        typeof raw.status === 'object' && raw.status !== null
          ? (raw.status as Record<string, unknown>)
          : null;
      const status = statusObj ? num(statusObj.status, -1) : num(raw.status, -1);
      const serviceBitmask = statusObj
        ? num(statusObj.service)
        : num(raw.serviceBitmask ?? raw.service);
      const cov = Array.isArray(raw.position_covariance) ? raw.position_covariance : null;
      const hAcc =
        numOrNull(raw.horizontalAccuracyM) ??
        (cov && typeof cov[0] === 'number' && cov[0] > 0 ? Math.sqrt(cov[0]) : null);
      const vAcc =
        numOrNull(raw.verticalAccuracyM) ??
        (cov && typeof cov[8] === 'number' && cov[8] > 0 ? Math.sqrt(cov[8]) : null);
      return {
        type: 'fix',
        status,
        serviceBitmask,
        latitude: num(raw.latitude),
        longitude: num(raw.longitude),
        altitude: num(raw.altitude),
        horizontalAccuracyM: hAcc,
        verticalAccuracyM: vAcc,
        covarianceType: num(raw.covarianceType ?? raw.position_covariance_type),
      };
    }
    default:
      return null;
  }
}

/**
 * Strictly read-only Foxglove WebSocket v1 telemetry transport.
 * Subscribes only to advertised CDR/JSON channels matching the robot profile routing,
 * passes bearer token via WebSocket handshake query without leaking secrets into logs,
 * and automatically reconnects and resubscribes.
 */
export class FoxgloveBridgeTelemetryTransport implements TelemetryTransport {
  private readonly webSocketFactory: (url: string, protocols?: string | string[]) => IWebSocket;
  private readonly clock: () => number;
  private readonly reconnectDelayMs: number;
  private readonly freshnessTimeoutMs: number;
  private readonly allowedSources: ReadonlySet<TelemetrySourceKind>;
  private readonly tokenParamName: string;

  private listener: TelemetryTransportListener | null = null;
  private client: FoxgloveClient | null = null;
  private ws: IWebSocket | null = null;
  private profile: RobotProfile | null = null;
  private token = '';

  private _connected = false;
  private manuallyClosed = true;
  private generation = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMessageAtMs = 0;
  private sequence = 0;

  private readonly channelsByTopic = new Map<string, Channel>();
  private readonly subscriptionsById = new Map<number, SubscribedChannel>();
  private readonly subscribedChannelIds = new Set<number>();

  constructor(options: FoxgloveBridgeOptions = {}) {
    this.webSocketFactory = options.webSocketFactory ?? defaultFoxgloveWsFactory;
    this.clock = options.clock ?? (() => Date.now());
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1500;
    this.freshnessTimeoutMs = options.freshnessTimeoutMs ?? 3000;
    this.allowedSources =
      options.allowedSources ?? new Set<TelemetrySourceKind>(['ROS', 'FOXGLOVE_WS']);
    this.tokenParamName = options.tokenParamName ?? 'token';
  }

  get isConnected(): boolean {
    return this._connected;
  }

  setListener(listener: TelemetryTransportListener | null): void {
    this.listener = listener;
  }

  isFresh(nowMs: number = this.clock()): boolean {
    return this._connected && this.lastMessageAtMs > 0 && nowMs - this.lastMessageAtMs <= this.freshnessTimeoutMs;
  }

  private buildSafeDisplayUrl(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      parsed.searchParams.delete(this.tokenParamName);
      return parsed.toString();
    } catch {
      return rawUrl;
    }
  }

  private buildConnectUrl(rawUrl: string, token: string): string {
    const trimmed = token.trim();
    if (trimmed.length === 0) return rawUrl;
    try {
      const parsed = new URL(rawUrl);
      if (!parsed.searchParams.has(this.tokenParamName)) {
        parsed.searchParams.set(this.tokenParamName, trimmed);
      }
      return parsed.toString();
    } catch {
      return rawUrl;
    }
  }

  connect(profile: RobotProfile, token = ''): void {
    this.profile = profile;
    this.token = token;
    this.manuallyClosed = false;
    this.clearReconnectTimer();
    this.teardownClient();

    const gen = ++this.generation;
    const displayUrl = this.buildSafeDisplayUrl(profile.foxglove.url);
    const connectUrl = this.buildConnectUrl(profile.foxglove.url, token);

    let ws: IWebSocket;
    try {
      ws = this.webSocketFactory(connectUrl, [FoxgloveClient.SUPPORTED_SUBPROTOCOL]);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      this._connected = false;
      this.listener?.onConnectionChanged(
        false,
        `Foxglove 连接失败: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.scheduleReconnect(gen);
      return;
    }

    this.ws = ws;
    const client = new FoxgloveClient({ ws });
    this.client = client;

    client.on('open', () => {
      if (gen !== this.generation) return;
      this._connected = true;
      this.listener?.onConnectionChanged(true, `已连接 Foxglove (${displayUrl})`);
    });

    client.on('advertise', (channels: Channel[]) => {
      if (gen !== this.generation || !this.profile) return;
      for (const ch of channels) {
        this.channelsByTopic.set(ch.topic, ch);
        this.maybeSubscribeChannel(ch);
      }
    });

    client.on('unadvertise', (removedIds: number[]) => {
      if (gen !== this.generation) return;
      for (const id of removedIds) {
        this.subscribedChannelIds.delete(id);
        for (const [subId, sub] of this.subscriptionsById.entries()) {
          if (sub.channelId === id) {
            this.subscriptionsById.delete(subId);
          }
        }
        for (const [topic, ch] of this.channelsByTopic.entries()) {
          if (ch.id === id) this.channelsByTopic.delete(topic);
        }
      }
    });

    client.on('message', (msg: MessageData) => {
      if (gen !== this.generation || !this.profile) return;
      this.handleMessage(msg);
    });

    client.on('error', (err: Error) => {
      if (gen !== this.generation) return;
      this._connected = false;
      this.listener?.onConnectionChanged(false, `Foxglove 错误: ${err.message}`);
    });

    client.on('close', () => {
      if (gen !== this.generation) return;
      this._connected = false;
      this.subscriptionsById.clear();
      this.subscribedChannelIds.clear();
      this.channelsByTopic.clear();
      this.listener?.onConnectionChanged(false, 'Foxglove 连接已断开');
      this.scheduleReconnect(gen);
    });
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.generation += 1;
    this.clearReconnectTimer();
    this.teardownClient();
    this._connected = false;
    this.token = '';
    this.listener?.onConnectionChanged(false, 'Foxglove 已断开');
  }

  private resolveChannelSubscription(
    channel: Channel,
    profile: RobotProfile,
  ): { kind: TelemetryKind; encoding: 'cdr' | 'json' } | null {
    const enc = channel.encoding.toLowerCase();
    let wireEncoding: 'cdr' | 'json' | null = null;
    if (enc === 'cdr' || enc === 'ros2') {
      wireEncoding = 'cdr';
    } else if (enc === 'json') {
      wireEncoding = 'json';
    }
    if (!wireEncoding) return null;

    const topicMap: Array<[string | null | undefined, TelemetryKind]> = [
      [profile.workbench.batteryTopic, 'battery'],
      [profile.workbench.odometryTopic, 'odom'],
      [profile.workbench.diagnosticsTopic, 'diagnostics'],
      [profile.workbench.jointsTopic, 'joints'],
      [profile.workbench.tfTopic, 'tf'],
      [profile.workbench.tfStaticTopic, 'tf_static'],
      [profile.extensions.mapTopic, 'map'],
      [profile.extensions.pointCloudTopic, 'points'],
      [profile.extensions.laserScanTopic, 'scan'],
      [profile.extensions.depthImageTopic, 'depth'],
      [profile.extensions.rtkFixTopic, 'fix'],
    ];

    let kind: TelemetryKind | null = null;
    for (const [topic, mappedKind] of topicMap) {
      if (topic && topic === channel.topic) {
        kind = mappedKind;
        break;
      }
    }
    if (!kind) {
      kind = telemetryKindForSchemaName(channel.schemaName, channel.topic);
    }
    if (!kind) return null;

    const routedSource = telemetrySourceForKind(kind, profile);
    if (!this.allowedSources.has(routedSource)) {
      return null;
    }
    return { kind, encoding: wireEncoding };
  }

  private maybeSubscribeChannel(channel: Channel): void {
    if (!this.client || !this.profile || this.subscribedChannelIds.has(channel.id)) return;
    const resolved = this.resolveChannelSubscription(channel, this.profile);
    if (!resolved) return;

    // Read-only subscribe only
    const subscriptionId = this.client.subscribe(channel.id);
    this.subscribedChannelIds.add(channel.id);
    this.subscriptionsById.set(subscriptionId, {
      channelId: channel.id,
      subscriptionId,
      topic: channel.topic,
      kind: resolved.kind,
      encoding: resolved.encoding,
    });
  }

  private handleMessage(msg: MessageData): void {
    const sub = this.subscriptionsById.get(msg.subscriptionId);
    if (!sub || !this.profile) return;

    const bytes = new Uint8Array(msg.data.buffer, msg.data.byteOffset, msg.data.byteLength);
    const now = this.clock();
    this.lastMessageAtMs = now;
    const stampSec = Number(msg.timestamp) / 1e9;

    this.listener?.onRawMessage?.({
      kind: sub.kind,
      topic: sub.topic,
      source: 'FOXGLOVE_WS',
      encoding: sub.encoding,
      stampSec,
      payload: bytes,
    });

    if (this.listener?.onEnvelope) {
      if (sub.encoding === 'cdr') {
        try {
          const envelope: TelemetryEnvelope = CdrTelemetryCodec.decode({
            kind: sub.kind,
            topic: sub.topic,
            cdrBytes: bytes,
            source: 'FOXGLOVE_WS',
            maxPointSamples: this.profile.foxglove.maxPointSamples,
            receivedAtMs: now,
            sequence: ++this.sequence,
          });
          this.listener.onEnvelope(envelope);
        } catch (err) {
          this.listener.onError?.(
            sub.kind,
            `CDR 解码失败 (${sub.topic}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
          const payload = decodeJsonTelemetryPayload(sub.kind, parsed);
          if (payload) {
            const header = parsed.header as Record<string, unknown> | undefined;
            const frameId =
              typeof header?.frame_id === 'string'
                ? header.frame_id
                : typeof parsed.frameId === 'string'
                  ? parsed.frameId
                  : this.profile.workbench.mapFrame;
            this.listener.onEnvelope({
              kind: sub.kind,
              topic: sub.topic,
              source: 'FOXGLOVE_WS',
              sequence: ++this.sequence,
              receivedAtMs: now,
              stampSec,
              frameId,
              payload,
            });
          }
        } catch (err) {
          this.listener.onError?.(
            sub.kind,
            `JSON 解码失败 (${sub.topic}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  private scheduleReconnect(gen: number): void {
    if (
      this.manuallyClosed ||
      !this.profile?.foxglove.autoReconnect ||
      gen !== this.generation
    ) {
      return;
    }
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      if (!this.manuallyClosed && this.profile && gen === this.generation) {
        this.connect(this.profile, this.token);
      }
    }, this.reconnectDelayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private teardownClient(): void {
    this.subscriptionsById.clear();
    this.subscribedChannelIds.clear();
    this.channelsByTopic.clear();
    if (this.client) {
      try {
        this.client.close();
      } catch {
        // Ignore close errors
      }
      this.client = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }
}
