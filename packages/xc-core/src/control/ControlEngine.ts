import type {
  CommandKind,
  ControlAction,
  ControlCommand,
  ControlLease,
  ControlLinkState,
  GatewayStatus,
  InputSource,
  RcInputEvent,
  RobotProfile,
  RobotTransport,
  SessionState,
  TaskFeedback,
  TaskRequest,
  TelemetryTransport,
  TwistValues,
} from '../contracts.js';
import { GatewayStatusOrder } from './GatewayStatusOrder.js';
import { ANALOG_INPUT_IDS, MOTION_ACTIONS, MotionMapper } from './MotionMapper.js';
import { SafetyController } from './SafetyController.js';
import { SafetySupervisor } from './SafetySupervisor.js';
import { SessionCoordinator } from './SessionCoordinator.js';

export type InputKind = 'ANALOG' | 'BUTTON';

export interface TelemetryControlBridge {
  connect(profile: RobotProfile, token?: string): void;
  disconnect(): void;
  isFresh(nowMs?: number): boolean;
  navigationReady?(frame: string): boolean;
}

export interface ControlEngineOptions {
  initialProfile: RobotProfile;
  linkFactory: (profile: RobotProfile) => RobotTransport;
  telemetry?: TelemetryTransport | TelemetryControlBridge | null;
  clock?: () => number;
  persistLatch?: (latched: boolean) => boolean;
  sessionId?: string;
  autoStartLoop?: boolean;
  bindBrowserLifecycle?: boolean;
  onEventRecorded?: (message: string) => void;
}

function makeUuid(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `sess-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

function emptyLease(): ControlLease {
  return { id: '', owner: '', validUntilMs: 0 };
}

function robotIdFor(profile: RobotProfile): string {
  return profile.controlLink === 'LCM_UDP' ? profile.lcm.robotId : profile.workbench.robotId;
}

export function controlConfigChanged(a: RobotProfile, b: RobotProfile): boolean {
  if (a.controlLink !== b.controlLink) return true;
  if (a.workbench.robotId !== b.workbench.robotId) return true;
  if (a.ros.webSocketUrl !== b.ros.webSocketUrl) return true;
  if (a.workbench.commandTopic !== b.workbench.commandTopic) return true;
  if (a.workbench.statusTopic !== b.workbench.statusTopic) return true;
  if (a.lcm.multicastAddress !== b.lcm.multicastAddress || a.lcm.port !== b.lcm.port) return true;
  if (a.lcm.controlChannel !== b.lcm.controlChannel || a.lcm.statusChannel !== b.lcm.statusChannel) return true;
  return false;
}

export function telemetryConfigChanged(a: RobotProfile, b: RobotProfile): boolean {
  return (
    JSON.stringify(a.telemetry) !== JSON.stringify(b.telemetry) ||
    JSON.stringify(a.extensions) !== JSON.stringify(b.extensions) ||
    a.foxglove.url !== b.foxglove.url ||
    a.foxglove.maxPointSamples !== b.foxglove.maxPointSamples
  );
}

/**
 * Browser / desktop control state machine:
 * - 1000ms lease with 200ms renewals
 * - 250ms challenge freshness window
 * - 300ms continuous centered dwell before reset/arm
 * - blur / visibilitychange auto-stop & release (never auto-arms on return)
 * - offline replay control lockout
 * - profile/link switch handover (wait for release or 1300ms timeout)
 */
export class ControlEngine {
  private readonly clock: () => number;
  private readonly linkFactory: (profile: RobotProfile) => RobotTransport;
  private readonly telemetryBridge: (TelemetryTransport | TelemetryControlBridge) | null;
  private readonly sessionId: string;
  private readonly onEventRecorded?: (message: string) => void;

  private readonly supervisor: SafetySupervisor;
  private readonly safetyController: SafetyController;
  private readonly coordinator: SessionCoordinator;
  private statusOrder = new GatewayStatusOrder();

  private profile: RobotProfile;
  private transport: RobotTransport;
  private transportGeneration = 0;

  private seq = 0;
  private challenge = '';
  private challengeAtMs = 0;
  private statusAtMs = 0;
  private renewAtMs = 0;
  private expectedTickMs = 0;
  private switchingUntilMs = 0;
  private latestInputAtMs = 0;

  private foreground = true;
  private replayActive = false;
  private physicalReady = true;
  private stopped = false;

  private pendingProfile: RobotProfile | null = null;
  private reconnectControl = false;
  private telemetryRequested = false;
  private telemetryToken = '';
  private controlToken = '';
  private releaseRequest = '';

  private readonly pending = new Map<string, { kind: CommandKind; atMs: number }>();
  private readonly buttons = new Map<string, boolean>();
  private readonly listeners = new Set<(state: SessionState) => void>();

  private timerId: ReturnType<typeof setTimeout> | null = null;
  private readonly autoStartLoop: boolean;
  private cleanupDomListeners: (() => void) | null = null;

  private _state: SessionState;

  constructor(options: ControlEngineOptions) {
    this.clock = options.clock ?? (() => Date.now());
    this.linkFactory = options.linkFactory;
    this.telemetryBridge = options.telemetry ?? null;
    this.sessionId = options.sessionId ?? makeUuid();
    this.onEventRecorded = options.onEventRecorded;
    this.autoStartLoop = options.autoStartLoop ?? true;

    this.profile = options.initialProfile;
    this.supervisor = new SafetySupervisor(this.clock, this.profile.workbench.inputTimeoutMs);
    this.safetyController = new SafetyController(options.persistLatch ?? (() => true));
    this.coordinator = new SessionCoordinator(this.clock, 1300);
    this.transport = this.linkFactory(this.profile);

    this.safetyController.stop('启动锁存');
    this._state = {
      mode: this.profile.controlLink === 'ELRS' ? 'ELRS' : 'ROS',
      source: 'VIRTUAL',
      connected: false,
      telemetryConnected: false,
      connection: '未连接',
      gatewayStatus: null,
      rcOnline: true,
      safety: this.safetyController.state,
      gatewayReady: false,
      transportDiagnostic: '',
      lease: emptyLease(),
      centered: false,
      centeredDwellMs: 0,
      fresh: false,
      inputs: {},
      inputTimes: {},
      controlOwned: false,
      capabilities: { actions: [], protocol: 0 },
      task: '暂无任务',
      taskRunning: false,
      taskHistory: [],
      events: [],
      switching: false,
      speed: 0.25,
      callbackAgeMs: Number.MAX_SAFE_INTEGER,
      controlDelayMs: 0,
      replayActive: false,
    };

    this.configure(this.profile);
    this.attachTransportListener();

    if (options.bindBrowserLifecycle !== false) {
      this.bindBrowserEvents();
    }
    if (this.autoStartLoop) {
      this.scheduleNextTick();
    }
  }

  get state(): SessionState {
    return this._state;
  }

  getSnapshot = (): SessionState => {
    return this._state;
  };

  subscribe(listener: (state: SessionState) => void): () => void {
    this.listeners.add(listener);
    listener(this._state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getCurrentProfile(): RobotProfile {
    return this.profile;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  private emitState(patch: Partial<SessionState>): void {
    this._state = { ...this._state, ...patch };
    for (const listener of this.listeners) {
      listener(this._state);
    }
  }

  private recordEvent(message: string): void {
    this.onEventRecorded?.(message);
    const now = new Date(this.clock());
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const entry = `${hh}:${mm}:${ss} ${message}`;
    this.emitState({
      events: [entry, ...this._state.events].slice(0, 100),
    });
  }

  private isSessionActive(): boolean {
    return !this.replayActive && this.foreground;
  }

  private bindBrowserEvents(): void {
    const win = typeof window !== 'undefined' ? window : undefined;
    const doc = typeof document !== 'undefined' ? document : undefined;
    if (!win && !doc) return;

    const handleBlur = () => {
      this.setForeground(false, '窗口失焦自动停机');
    };
    const handleFocus = () => {
      if (!doc || doc.visibilityState === 'visible') {
        this.setForeground(true);
      }
    };
    const handleVisibility = () => {
      if (!doc) return;
      if (doc.visibilityState !== 'visible') {
        this.setForeground(false, '页面隐藏自动停机');
      } else {
        this.setForeground(true);
      }
    };

    win?.addEventListener('blur', handleBlur);
    win?.addEventListener('pagehide', handleBlur);
    win?.addEventListener('focus', handleFocus);
    doc?.addEventListener('visibilitychange', handleVisibility);

    this.cleanupDomListeners = () => {
      win?.removeEventListener('blur', handleBlur);
      win?.removeEventListener('pagehide', handleBlur);
      win?.removeEventListener('focus', handleFocus);
      doc?.removeEventListener('visibilitychange', handleVisibility);
    };
  }

  private attachTransportListener(): void {
    const expected = ++this.transportGeneration;
    this.transport.setListener({
      onStateChanged: (linkState: ControlLinkState, detail: string) => {
        if (
          expected !== this.transportGeneration ||
          this._state.mode !== 'ROS' ||
          this._state.switching ||
          !this.isSessionActive()
        ) {
          return;
        }
        if (linkState === 'CONNECTING' || linkState === 'WAITING_FOR_ROBOT') {
          this.statusAtMs = 0;
          this.challengeAtMs = 0;
          this.challenge = '';
          this.emitState({
            connected: false,
            gatewayReady: false,
            gatewayStatus: null,
            lease: emptyLease(),
            controlOwned: false,
            connection: detail,
            transportDiagnostic: '',
          });
          return;
        }
        const connected = linkState === 'CONNECTED';
        this.emitState({ connected, connection: detail });
        if (connected) {
          this.statusAtMs = 0;
          this.challengeAtMs = 0;
          this.challenge = '';
        } else {
          this.stop(linkState === 'ERROR' ? detail : '机器人连接不可用');
          this.emitState({
            gatewayReady: false,
            gatewayStatus: null,
            lease: emptyLease(),
            controlOwned: false,
          });
        }
      },
      onDiagnostic: (detail: string) => {
        if (
          expected === this.transportGeneration &&
          this.transport.isConnected &&
          this.isSessionActive() &&
          !this._state.switching
        ) {
          this.emitState({ transportDiagnostic: detail });
        }
      },
      onStatus: (status: GatewayStatus, receivedAtMs: number) => {
        if (
          expected !== this.transportGeneration ||
          !this.isSessionActive() ||
          !this.transport.isConnected
        ) {
          return;
        }
        const age = this.clock() - receivedAtMs;
        if (age < 0 || age > 250) {
          return;
        }
        this.handleStatus(status, receivedAtMs);
      },
    });
  }

  private configure(profile: RobotProfile): void {
    this.profile = profile;
    const timeout = Math.min(300, Math.max(100, profile.workbench.inputTimeoutMs));
    this.supervisor.timeoutMs = timeout;
    if (this._state.source === 'VIRTUAL') {
      this.supervisor.requiredAxes = ['left_x', 'left_y', 'right_x', 'right_y'];
    } else {
      const axes: string[] = [];
      for (const [key, mapping] of Object.entries(profile.mappings)) {
        if (ANALOG_INPUT_IDS.has(key) && MOTION_ACTIONS.has(mapping.action)) {
          axes.push(key);
        }
      }
      this.supervisor.requiredAxes = axes;
    }
  }

  setForeground(active: boolean, stopReason = '页面失焦或进入后台自动停机'): void {
    if (this.stopped) return;
    this.foreground = active;
    if (!active) {
      this.terminateConnection(stopReason, '已停止连接');
    } else {
      this.configure(this.profile);
      this.supervisor.clear();
    }
  }

  setPhysicalReady(ready: boolean, rcOnline = ready): void {
    this.physicalReady = ready && rcOnline;
    this.emitState({ rcOnline });
    if (!this.physicalReady && this._state.source === 'PHYSICAL' && this._state.safety.armed) {
      this.stop('RC 输入不可用');
    }
  }

  setReplayActive(active: boolean): void {
    this.replayActive = active;
    if (active) {
      this.terminateConnection('离线回放中 · 已禁止控制', '离线回放模式');
      this.emitState({ replayActive: true });
    } else {
      this.emitState({
        replayActive: false,
        connection: this._state.connected ? this._state.connection : '未连接',
      });
    }
  }

  connectTelemetry(token = ''): void {
    if (!this.foreground || this._state.switching || this.replayActive || !this.telemetryBridge) {
      return;
    }
    if (this.telemetryRequested) {
      this.disconnectTelemetry();
    } else {
      this.startTelemetry(token);
    }
  }

  private startTelemetry(token: string): void {
    if (!this.telemetryBridge) return;
    this.telemetryToken = token;
    this.telemetryRequested = true;
    this.telemetryBridge.connect(this.profile, token);
  }

  private disconnectTelemetry(): void {
    this.telemetryRequested = false;
    this.telemetryBridge?.disconnect();
    this.emitState({ telemetryConnected: false });
  }

  connect(token = ''): void {
    if (this.stopped || this._state.switching || !this.foreground || this.replayActive) {
      return;
    }
    if (this._state.mode === 'ELRS') {
      if (this.telemetryRequested) {
        this.disconnectTelemetry();
      } else {
        this.startTelemetry(token);
      }
      return;
    }
    if (this.transport.isConnected) {
      this.disconnect('手动断开');
      return;
    }
    if (!this.telemetryRequested && this.telemetryBridge) {
      this.startTelemetry(token);
    }
    this.attachTransportListener();
    this.controlToken = token;
    this.transport.connect(token);
  }

  disconnect(reason = '手动断开'): void {
    if (this.transport.isConnected) {
      this.stop(reason);
      this.sendCommand('release');
    }
    this.transportGeneration += 1;
    this.transport.setListener(null);
    this.transport.disconnect();
    this.challenge = '';
    this.challengeAtMs = 0;
    this.statusAtMs = 0;
    this.emitState({
      connected: false,
      gatewayReady: false,
      gatewayStatus: null,
      lease: emptyLease(),
      controlOwned: false,
      connection: '未连接',
    });
  }

  private terminateConnection(reason: string, connectionLabel: string): void {
    this.stop(reason);
    if (this.transport.isConnected) {
      this.sendCommand('release');
    }
    this.transportGeneration += 1;
    this.transport.setListener(null);
    this.transport.disconnect();
    this.disconnectTelemetry();
    this.telemetryToken = '';
    this.controlToken = '';
    this.reconnectControl = false;
    this.challenge = '';
    this.statusAtMs = 0;
    this.challengeAtMs = 0;
    this.emitState({
      connected: false,
      gatewayReady: false,
      gatewayStatus: null,
      lease: emptyLease(),
      controlOwned: false,
      connection: connectionLabel,
    });
    this.supervisor.clear();
  }

  input(event: RcInputEvent, kind: InputKind): void {
    if (!this.isSessionActive() || !Number.isFinite(event.value)) return;
    const now = this.clock();
    const at = event.receivedAtMs && event.receivedAtMs > 0 ? event.receivedAtMs : now;
    if (now - at < 0 || now - at > this.supervisor.timeoutMs) return;
    const prevTime = this._state.inputTimes[event.id] ?? 0;
    if (at < prevTime) return;

    this.emitState({
      inputs: { ...this._state.inputs, [event.id]: event.value },
      inputTimes: { ...this._state.inputTimes, [event.id]: at },
    });

    if (kind === 'ANALOG') {
      this.latestInputAtMs = at;
      if (this._state.source === 'PHYSICAL' && this.physicalReady) {
        this.supervisor.accept(
          event.id,
          MotionMapper.normalize(event.value, this.profile.ros.deadzone),
          at,
        );
      }
    } else {
      const pressed = event.pressed ?? event.value > 0;
      const wasPressed = this.buttons.get(event.id) === true;
      this.buttons.set(event.id, pressed);
      if (pressed && !wasPressed) {
        const action: ControlAction | undefined = this.profile.mappings[event.id]?.action;
        if (
          this._state.source !== 'PHYSICAL' &&
          action !== 'EMERGENCY_STOP' &&
          action !== 'DISABLE'
        ) {
          return;
        }
        switch (action) {
          case 'EMERGENCY_STOP':
            this.stop('实体急停');
            break;
          case 'DISABLE':
            this.disable();
            break;
          case 'ENABLE':
            this.arm();
            break;
          case undefined:
          case 'NONE':
            break;
          default:
            this.task(action.toLowerCase(), {});
            break;
        }
      }
    }
  }

  virtualInput(values: Record<string, number>): void {
    if (!this.isSessionActive() || this._state.source !== 'VIRTUAL' || this._state.mode !== 'ROS') {
      return;
    }
    const sampledAt = this.clock();
    const nextInputs: Record<string, number> = { ...this._state.inputs };
    for (const [id, raw] of Object.entries(values)) {
      if (!Number.isFinite(raw)) continue;
      nextInputs[id] = raw;
      this.supervisor.accept(
        id,
        MotionMapper.normalize(raw, this.profile.ros.deadzone),
        sampledAt,
      );
    }
    this.latestInputAtMs = sampledAt;
    this.emitState({
      inputs: nextInputs,
      fresh: this.supervisor.fresh(),
      centered: this.supervisor.centered(),
      centeredDwellMs: this.supervisor.centeredDwellMs(),
    });
  }

  /** Alias matching ControlEngine.kt naming. */
  virtual(values: Record<string, number>): void {
    this.virtualInput(values);
  }

  selectSource(source: InputSource): void {
    if (source === this._state.source) return;
    this.stop('控制源切换');
    this.emitState({ source, inputs: {}, inputTimes: {} });
    this.configure(this.profile);
  }

  updateProfile(next: RobotProfile): void {
    if (JSON.stringify(next) === JSON.stringify(this.profile)) return;
    if (!this._state.switching && !controlConfigChanged(this.profile, next)) {
      const updateTel = telemetryConfigChanged(this.profile, next);
      this.profile = next;
      this.configure(next);
      if (updateTel && this.telemetryRequested && this.foreground && this.telemetryBridge) {
        this.startTelemetry(this.telemetryToken);
      }
      return;
    }
    this.pendingProfile = next;
    if (!this._state.switching) {
      this.beginSwitch();
    }
  }

  private beginSwitch(): void {
    this.reconnectControl = this.transport.isConnected;
    this.stop('目标或模式切换');
    this.sendCommand('cancel');
    this.releaseRequest = this.sendCommand('release');
    this.coordinator.begin(this.transport.isConnected);
    this.switchingUntilMs = this.coordinator.deadline;
    this.emitState({ switching: true });
    if (!this.transport.isConnected) {
      this.finishSwitch();
    }
  }

  private finishSwitch(): void {
    const reconnectTelemetry = this.telemetryRequested;
    const previousTelemetryToken = this.telemetryToken;
    this.disconnectTelemetry();
    this.transportGeneration += 1;
    this.transport.setListener(null);
    this.transport.disconnect();

    if (this.pendingProfile) {
      const next = this.pendingProfile;
      this.transport.close();
      this.transport = this.linkFactory(next);
      this.statusOrder = new GatewayStatusOrder();
      this.profile = next;
      this.emitState({
        mode: next.controlLink === 'ELRS' ? 'ELRS' : 'ROS',
      });
    }

    this.attachTransportListener();
    this.pendingProfile = null;
    this.coordinator.finish();
    this.releaseRequest = '';
    this.challenge = '';
    this.challengeAtMs = 0;
    this.statusAtMs = 0;
    this.pending.clear();

    this.emitState({
      switching: false,
      connected: false,
      connection: '未连接',
      gatewayReady: false,
      gatewayStatus: null,
      lease: emptyLease(),
      controlOwned: false,
      capabilities: { actions: [], protocol: 0 },
      task: '暂无任务',
      taskRunning: false,
      inputs: {},
    });

    this.configure(this.profile);
    if (this.reconnectControl && this.foreground && this.profile.controlLink !== 'ELRS') {
      this.transport.connect(this.controlToken);
    }
    this.reconnectControl = false;
    if (reconnectTelemetry && this.foreground && this.telemetryBridge) {
      this.startTelemetry(previousTelemetryToken);
    }
  }

  emergencyStop(reason = '操作员急停'): void {
    this.stop(reason);
  }

  /** Alias matching ControlEngine.kt naming. */
  emergency(): void {
    this.emergencyStop('操作员急停');
  }

  reset(): void {
    if (!this.ready() || !this.supervisor.centered()) {
      this.recordEvent('解除失败：需新鲜归中输入和网关租约');
      return;
    }
    this.sendCommand('reset');
  }

  arm(): void {
    if (!this.ready() || !this.supervisor.centered() || this._state.safety.latched) {
      this.recordEvent('使能失败：检查锁存、归中和租约');
      return;
    }
    this.sendCommand('arm');
  }

  disable(): void {
    this.sendCommand('disable');
    this.safetyController.disable();
    this.emitState({ safety: this.safetyController.state });
    this.supervisor.clear();
  }

  setSpeed(value: number): void {
    const clamped = Number.isFinite(value) ? Math.min(1, Math.max(0.1, value)) : 0.25;
    this.emitState({ speed: clamped });
  }

  /** Alias matching ControlEngine.kt naming. */
  speed(value: number): void {
    this.setSpeed(value);
  }

  task(action: string, parameters: Record<string, unknown> = {}): void {
    if (action === 'navigate') {
      const frame = typeof parameters.frame === 'string' ? parameters.frame : null;
      const navOk =
        this.telemetryBridge &&
        'navigationReady' in this.telemetryBridge &&
        typeof this.telemetryBridge.navigationReady === 'function'
          ? this.telemetryBridge.navigationReady(frame ?? '')
          : true;
      if (!frame || !navOk) {
        this.recordEvent('导航目标已拒绝：地图或坐标变换不可用');
        return;
      }
    }
    if (
      !this.ready() ||
      !this._state.safety.armed ||
      this._state.safety.latched ||
      !this._state.capabilities.actions.includes(action)
    ) {
      this.recordEvent('任务不可用：控制权或机器人能力未就绪');
      return;
    }
    const id = this.sendCommand('task', undefined, { action, parameters });
    if (id.length > 0) {
      this.emitState({ task: `已下发 ${action}`, taskRunning: true });
    }
  }

  cancelTask(): void {
    this.sendCommand('cancel');
    this.safetyController.disable('正在取消任务');
    this.emitState({ safety: this.safetyController.state });
  }

  private ready(): boolean {
    const now = this.clock();
    return (
      this.isSessionActive() &&
      (this._state.source === 'VIRTUAL' || this.physicalReady) &&
      this._state.mode === 'ROS' &&
      !this._state.switching &&
      this._state.gatewayReady &&
      this.challengeAtMs > 0 &&
      now - this.challengeAtMs <= 250 &&
      this._state.lease.owner === this.sessionId &&
      now < this._state.lease.validUntilMs &&
      this.supervisor.fresh()
    );
  }

  private stop(reason: string): void {
    const wasArmed = this._state.safety.armed;
    this.safetyController.stop(reason);
    this.emitState({ safety: this.safetyController.state });
    if (this.transport.isConnected && this._state.mode === 'ROS') {
      this.sendCommand('emergency_stop');
    }
    if (wasArmed) {
      this.recordEvent(reason);
    }
    this.supervisor.clear();
  }

  private sendCommand(
    kind: CommandKind,
    motion?: TwistValues,
    task?: TaskRequest,
  ): string {
    if (!this.transport.isConnected || this._state.mode !== 'ROS') return '';
    const request = makeUuid();
    const inputFresh =
      this.isSessionActive() &&
      (this._state.source === 'VIRTUAL' || this.physicalReady) &&
      this.supervisor.fresh();

    const vals = this.supervisor.values();
    let inputCentered = inputFresh;
    if (inputCentered) {
      for (const axis of this.supervisor.requiredAxes) {
        if (vals[axis] !== 0) {
          inputCentered = false;
          break;
        }
      }
    }

    const interval = Math.max(20, Math.round(1000 / Math.min(50, Math.max(1, this.profile.ros.publishRateHz))));
    const validForMs = Math.min(250, Math.max(1, interval * 2));

    const frame: ControlCommand = {
      protocol: 1,
      kind,
      robot: robotIdFor(this.profile),
      session: this.sessionId,
      request,
      sequence: ++this.seq,
      lease: this._state.lease.id,
      challenge: this.challenge,
      inputFresh,
      inputCentered,
      ...(motion ? { motion, validForMs } : {}),
      ...(task ? { task } : {}),
    };

    if (kind === 'reset') {
      this.safetyController.requestReset(request);
    } else if (kind === 'arm') {
      this.safetyController.requestArm(request);
    }
    if (kind !== 'motion' && kind !== 'renew' && kind !== 'acquire' && kind !== 'emergency_stop') {
      this.pending.set(request, { kind, atMs: this.clock() });
    }

    if (!this.transport.send(frame)) {
      this.pending.delete(request);
      if (kind === 'reset') this.safetyController.requestReset('');
      if (kind === 'arm') this.safetyController.requestArm('');
      return '';
    }
    return request;
  }

  private handleStatus(status: GatewayStatus, receivedAtMs: number): void {
    if (!this.isSessionActive() || this._state.mode !== 'ROS' || !this.transport.isConnected) {
      return;
    }
    if (status.protocol !== 1 || status.robot !== robotIdFor(this.profile)) {
      return;
    }
    const orderResult = this.statusOrder.accept(status.epoch, status.statusSequence);
    if (orderResult === 'STALE') return;
    if (orderResult === 'RESTART') {
      this.stop('网关已重启');
    }

    if (!status.challenge || status.challenge.trim().length === 0) return;
    if (status.challenge !== this.challenge) {
      this.challengeAtMs = receivedAtMs;
    }
    this.challenge = status.challenge;
    this.statusAtMs = receivedAtMs;

    const now = this.clock();
    const lease: ControlLease = {
      id: status.lease,
      owner: status.owner,
      validUntilMs: receivedAtMs + Math.min(1000, Math.max(0, status.leaseRemainingMs)),
    };

    this.emitState({
      gatewayReady: true,
      gatewayStatus: status,
      connected: true,
      connection: this.profile.controlLink === 'LCM_UDP' ? 'LCM 机器人已握手' : this._state.connection,
      lease,
      controlOwned: status.owner === this.sessionId && now < lease.validUntilMs,
      capabilities: {
        actions: status.capabilities,
        protocol: 1,
      },
    });

    if (status.emergency && !this._state.safety.latched) {
      this.stop(`机器人急停锁存：${status.reason}`);
    }
    if (this._state.safety.armed && (!status.armed || status.owner !== this.sessionId)) {
      this.stop('机器人已撤销使能');
    }

    for (const ack of status.receipts) {
      if (ack.session !== this.sessionId) continue;
      const item = this.pending.get(ack.request);
      if (item) {
        this.pending.delete(ack.request);
        this.recordEvent(`${item.kind}: ${ack.accepted ? '机器人已接受' : '机器人拒绝'} ${ack.detail}`);
        this.safetyController.acknowledge(ack, status, this.ready(), this.supervisor.centered());
        this.emitState({ safety: this.safetyController.state });
      }
    }

    if (status.task) {
      this.applyTaskFeedback(status.task);
    }

    const released =
      this.releaseRequest.length > 0 &&
      status.receipts.some(
        (r) => r.session === this.sessionId && r.request === this.releaseRequest && r.accepted,
      );
    if (this._state.switching && this.coordinator.released(status.owner, this.sessionId, released)) {
      this.finishSwitch();
    }
  }

  private applyTaskFeedback(feedback: TaskFeedback): void {
    const running = feedback.state === 'accepted' || feedback.state === 'running';
    const pct = Math.round(feedback.progress * 100);
    const label = `${feedback.action} [${feedback.state} ${pct}%] ${feedback.detail}`.trim();
    const history =
      !running && feedback.state !== 'idle'
        ? [label, ...this._state.taskHistory].slice(0, 20)
        : this._state.taskHistory;
    this.emitState({
      task: label,
      taskRunning: running,
      taskHistory: history,
    });
  }

  /**
   * Executes one deterministic control loop iteration.
   * Exposed publicly so tests can step with a deterministic virtual clock.
   */
  tick(): void {
    if (this.stopped) return;
    const now = this.clock();

    if (this._state.switching && now >= this.switchingUntilMs) {
      this.finishSwitch();
    }

    const gatewayFresh = this.statusAtMs > 0 && now - this.statusAtMs <= 500;
    if (this._state.gatewayReady && !gatewayFresh) {
      this.stop('网关心跳超时');
      this.emitState({
        gatewayReady: false,
        gatewayStatus: null,
        lease: emptyLease(),
        controlOwned: false,
        connection:
          this.profile.controlLink === 'LCM_UDP'
            ? 'LCM 状态心跳超时；控制已停机，请检查组播链路'
            : this._state.connection,
      });
    }

    if (this._state.safety.armed && this.challengeAtMs > 0 && now - this.challengeAtMs > 250) {
      this.stop('机器人挑战值超时');
    }

    if (
      this.isSessionActive() &&
      !this._state.switching &&
      gatewayFresh &&
      this.transport.isConnected &&
      now - this.renewAtMs >= 200
    ) {
      const kind: CommandKind =
        this._state.lease.owner === this.sessionId ? 'renew' : 'acquire';
      this.sendCommand(kind);
      this.renewAtMs = now;
    }

    if (this._state.safety.armed) {
      if (!this.ready()) {
        if (!this.supervisor.fresh()) {
          this.stop(`输入过期 ${this._state.source} ${this.supervisor.ageMs()} ms`);
        } else if (now >= this._state.lease.validUntilMs) {
          this.stop('控制租约已过期');
        } else if (this._state.lease.owner !== this.sessionId) {
          this.stop('控制权已撤销');
        } else {
          this.stop('控制会话不可用');
        }
      } else {
        const raw = this.supervisor.values();
        const scaled: Record<string, number> = {};
        for (const [k, v] of Object.entries(raw)) {
          scaled[k] = v * this._state.speed;
        }
        const twist = MotionMapper.build(this.profile, scaled);
        if (this.sendCommand('motion', twist).length === 0) {
          this.stop('控制发送失败');
        }
      }
    }

    for (const [id, info] of this.pending.entries()) {
      if (now - info.atMs > 2000) {
        this.pending.delete(id);
        this.recordEvent(`${info.kind} 请求超时`);
        if (id === this.safetyController.armRequest || id === this.safetyController.resetRequest) {
          this.stop('安全命令确认超时');
        }
      }
    }

    this.emitState({
      telemetryConnected: this.telemetryBridge?.isFresh(now) ?? false,
      controlOwned:
        gatewayFresh &&
        this._state.lease.owner === this.sessionId &&
        now < this._state.lease.validUntilMs,
      fresh: this.supervisor.fresh(),
      centered: this.supervisor.centered(),
      centeredDwellMs: this.supervisor.centeredDwellMs(),
      callbackAgeMs: this.latestInputAtMs > 0 ? now - this.latestInputAtMs : Number.MAX_SAFE_INTEGER,
      controlDelayMs: this.expectedTickMs > 0 ? Math.max(0, now - this.expectedTickMs) : 0,
    });

    const intervalMs = Math.round(1000 / Math.min(50, Math.max(1, this.profile.ros.publishRateHz)));
    this.expectedTickMs = now + intervalMs;
  }

  private scheduleNextTick(): void {
    if (this.stopped || !this.autoStartLoop) return;
    const intervalMs = Math.round(1000 / Math.min(50, Math.max(1, this.profile.ros.publishRateHz)));
    this.timerId = setTimeout(() => {
      this.tick();
      this.scheduleNextTick();
    }, intervalMs);
  }

  close(): void {
    if (this.stopped) return;
    this.stop('会话结束');
    if (this.transport.isConnected) {
      this.sendCommand('release');
    }
    this.stopped = true;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.cleanupDomListeners?.();
    this.cleanupDomListeners = null;
    this.transportGeneration += 1;
    this.transport.setListener(null);
    this.transport.close();
    this.disconnectTelemetry();
    this.emitState({
      connected: false,
      gatewayReady: false,
      gatewayStatus: null,
      controlOwned: false,
      lease: emptyLease(),
      switching: false,
      connection: '会话已结束',
    });
    this.listeners.clear();
  }
}
