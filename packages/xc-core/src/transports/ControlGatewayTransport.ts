import type {
  ControlCommand,
  ControlLinkState,
  RobotProfile,
  RobotTransport,
  RobotTransportListener,
} from '../contracts.js';
import { GatewayJsonCodec } from '../control/GatewayJsonCodec.js';

export interface WebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export type ControlGatewayWireMode = 'rosbridge' | 'raw' | 'auto';

export interface ControlGatewayTransportOptions {
  mode?: ControlGatewayWireMode;
  statusUrl?: string;
  webSocketFactory?: (url: string, protocols?: string | string[]) => WebSocketLike;
  clock?: () => number;
  reconnectDelayMs?: number;
}

const WS_OPEN = 1;

function defaultWebSocketFactory(url: string, protocols?: string | string[]): WebSocketLike {
  if (typeof WebSocket === 'undefined') {
    throw new Error('WebSocket is not available in this environment');
  }
  return new WebSocket(url, protocols) as unknown as WebSocketLike;
}

function resolveRawStatusUrl(controlUrl: string): string | null {
  try {
    const parsed = new URL(controlUrl);
    if (parsed.pathname.endsWith('/xc/control')) {
      parsed.pathname = `${parsed.pathname.slice(0, -'/xc/control'.length)}/xc/status`;
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * WebSocket control transport supporting:
 * 1. rosbridge `std_msgs/String` mode (`/xc/control` & `/xc/status` topics)
 * 2. Direct raw JSON mode over `/xc/control` & `/xc/status` (or multiplexed single WS)
 */
export class ControlGatewayTransport implements RobotTransport {
  private readonly mode: ControlGatewayWireMode;
  private readonly webSocketFactory: (url: string, protocols?: string | string[]) => WebSocketLike;
  private readonly clock: () => number;
  private readonly reconnectDelayMs: number;
  private readonly explicitStatusUrl?: string;

  private profile: RobotProfile;
  private listener: RobotTransportListener | null = null;
  private controlSocket: WebSocketLike | null = null;
  private statusSocket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private _connected = false;
  private manuallyClosed = true;
  private generation = 0;
  private resolvedMode: 'rosbridge' | 'raw' = 'rosbridge';
  private token = '';

  constructor(profile: RobotProfile, options: ControlGatewayTransportOptions = {}) {
    this.profile = profile;
    this.mode = options.mode ?? 'auto';
    this.explicitStatusUrl = options.statusUrl;
    this.webSocketFactory = options.webSocketFactory ?? defaultWebSocketFactory;
    this.clock = options.clock ?? (() => Date.now());
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1500;
  }

  get isConnected(): boolean {
    return this._connected;
  }

  setListener(listener: RobotTransportListener | null): void {
    this.listener = listener;
  }

  updateProfile(profile: RobotProfile): void {
    this.profile = profile;
  }

  connect(token = ''): void {
    this.token = token;
    this.manuallyClosed = false;
    this.clearReconnectTimer();
    this.closeSockets();

    const url = this.profile.ros.webSocketUrl;
    this.resolvedMode =
      this.mode === 'auto'
        ? url.includes('/xc/control')
          ? 'raw'
          : 'rosbridge'
        : this.mode;

    const gen = ++this.generation;
    this.notifyState('CONNECTING', `正在连接 ${url}`);

    let ctrlWs: WebSocketLike;
    try {
      ctrlWs = this.webSocketFactory(url);
    } catch (err) {
      this.handleTransportError(gen, err instanceof Error ? err.message : String(err));
      return;
    }
    this.controlSocket = ctrlWs;

    ctrlWs.onopen = () => {
      if (gen !== this.generation) return;
      this._connected = true;
      const trimmedToken = this.token.trim();
      if (this.resolvedMode === 'rosbridge') {
        if (trimmedToken.length > 0) {
          ctrlWs.send(JSON.stringify({ op: 'auth', mac: trimmedToken }));
        }
        const stringMsgType =
          this.profile.ros.version === 'ROS1' ? 'std_msgs/String' : 'std_msgs/msg/String';
        ctrlWs.send(
          JSON.stringify({
            op: 'advertise',
            topic: this.profile.workbench.commandTopic,
            type: stringMsgType,
          }),
        );
        ctrlWs.send(
          JSON.stringify({
            op: 'subscribe',
            topic: this.profile.workbench.statusTopic,
            type: stringMsgType,
          }),
        );
      } else if (trimmedToken.length > 0) {
        ctrlWs.send(JSON.stringify({ protocol: 1, kind: 'auth', token: trimmedToken }));
      }
      this.notifyState('WAITING_FOR_ROBOT', '已连接网关，等待机器人状态');
      this.maybeOpenSeparateStatusSocket(gen, url);
    };

    ctrlWs.onmessage = (ev) => {
      if (gen !== this.generation) return;
      this.handleIncomingMessage(ev.data);
    };

    ctrlWs.onerror = () => {
      if (gen !== this.generation) return;
      this.handleTransportError(gen, '控制 WebSocket 连接错误');
    };

    ctrlWs.onclose = (ev) => {
      if (gen !== this.generation) return;
      this._connected = false;
      this.closeStatusSocket();
      const reason = ev.reason || `连接已关闭 (${ev.code ?? 1000})`;
      this.notifyState('DISCONNECTED', reason);
      this.scheduleReconnect(gen);
    };
  }

  private maybeOpenSeparateStatusSocket(gen: number, controlUrl: string): void {
    if (this.resolvedMode !== 'raw') return;
    const statusUrl = this.explicitStatusUrl ?? resolveRawStatusUrl(controlUrl);
    if (!statusUrl || statusUrl === controlUrl) return;

    try {
      const statusWs = this.webSocketFactory(statusUrl);
      this.statusSocket = statusWs;
      statusWs.onopen = () => {
        if (gen !== this.generation) return;
        const trimmedToken = this.token.trim();
        if (trimmedToken.length > 0) {
          statusWs.send(JSON.stringify({ protocol: 1, kind: 'auth', token: trimmedToken }));
        }
      };
      statusWs.onmessage = (ev) => {
        if (gen !== this.generation) return;
        this.handleIncomingMessage(ev.data);
      };
      statusWs.onerror = () => {
        if (gen !== this.generation) return;
        this.listener?.onDiagnostic('状态 WebSocket (/xc/status) 通道异常');
      };
    } catch {
      this.listener?.onDiagnostic('无法单独打开 /xc/status，使用单通道模式');
    }
  }

  private handleIncomingMessage(rawData: unknown): void {
    let text: string;
    if (typeof rawData === 'string') {
      text = rawData;
    } else if (rawData instanceof ArrayBuffer) {
      text = new TextDecoder().decode(rawData);
    } else if (ArrayBuffer.isView(rawData)) {
      text = new TextDecoder().decode(rawData);
    } else {
      return;
    }

    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (
        this.resolvedMode === 'rosbridge' &&
        parsed.op === 'publish' &&
        typeof parsed.topic === 'string' &&
        parsed.topic !== this.profile.workbench.statusTopic
      ) {
        return;
      }
      const status = GatewayJsonCodec.decodeStatus(parsed);
      this._connected = true;
      this.listener?.onStatus(status, this.clock());
    } catch (err) {
      this.listener?.onDiagnostic(
        `状态解码失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  send(command: ControlCommand): boolean {
    if (!this._connected || !this.controlSocket || this.controlSocket.readyState !== WS_OPEN) {
      return false;
    }
    try {
      const wire = GatewayJsonCodec.encodeCommand(command);
      if (this.resolvedMode === 'rosbridge') {
        const envelope = {
          op: 'publish',
          topic: this.profile.workbench.commandTopic,
          msg: {
            data: JSON.stringify(wire),
          },
        };
        this.controlSocket.send(JSON.stringify(envelope));
      } else {
        this.controlSocket.send(JSON.stringify(wire));
      }
      return true;
    } catch (err) {
      this.listener?.onDiagnostic(
        `命令发送失败: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.generation += 1;
    this.clearReconnectTimer();
    this.closeSockets();
    this._connected = false;
    this.token = '';
    this.notifyState('DISCONNECTED', '未连接');
  }

  close(): void {
    this.disconnect();
    this.listener = null;
  }

  private notifyState(state: ControlLinkState, detail: string): void {
    this.listener?.onStateChanged(state, detail);
  }

  private handleTransportError(gen: number, detail: string): void {
    this._connected = false;
    this.notifyState('ERROR', detail);
    this.scheduleReconnect(gen);
  }

  private scheduleReconnect(gen: number): void {
    if (this.manuallyClosed || !this.profile.ros.autoReconnect || gen !== this.generation) {
      return;
    }
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      if (!this.manuallyClosed && gen === this.generation) {
        this.connect(this.token);
      }
    }, this.reconnectDelayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeStatusSocket(): void {
    if (this.statusSocket) {
      try {
        this.statusSocket.onopen = null;
        this.statusSocket.onclose = null;
        this.statusSocket.onerror = null;
        this.statusSocket.onmessage = null;
        this.statusSocket.close();
      } catch {
        // Ignore close errors
      }
      this.statusSocket = null;
    }
  }

  private closeSockets(): void {
    if (this.controlSocket) {
      try {
        this.controlSocket.onopen = null;
        this.controlSocket.onclose = null;
        this.controlSocket.onerror = null;
        this.controlSocket.onmessage = null;
        this.controlSocket.close();
      } catch {
        // Ignore close errors
      }
      this.controlSocket = null;
    }
    this.closeStatusSocket();
  }
}
