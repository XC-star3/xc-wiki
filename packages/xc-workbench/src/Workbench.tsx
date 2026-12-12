import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RobotAccessTier, RobotTokenGrant, RobotTokenProvider, StudioTheme } from './host';
import {
  ControlEngine,
  ControlGatewayTransport,
  FoxgloveBridgeTelemetryTransport,
  GamepadManager,
  McapReplayTransport,
  MockSimTransport,
  ProfileRepository,
  generateSampleMcap,
  type McapSourceDescriptor,
  type ProfileStore,
  type ReplayControllerState,
  type RobotProfile,
  type RobotTransport,
  type RtkSnapshot,
  type SessionState,
  type TelemetryEnvelope,
  type TelemetryTransport,
} from '@xc-wiki/xc-core';
import { DockviewReact } from 'dockview';

type DockviewReadyEvent = Parameters<React.ComponentProps<typeof DockviewReact>['onReady']>[0];
type DockviewApi = DockviewReadyEvent['api'];
import { TelemetryContext, TelemetryStore } from './components/TelemetryStore';
import { CommandHeader } from './components/CommandHeader';
import { SafetyActionBar } from './components/SafetyActionBar';
import {
  StudioProvider,
  type StudioContextValue,
  type TransportKindOption,
  type WorkbenchMode,
  type WorkspacePresetId,
} from './components/StudioContext';
import { XcConfirmDialog } from './components/XcDialog';
import { McapReplayPanel } from './panels/McapReplayPanel';
import { Perception3DPanel } from './panels/Perception3DPanel';
import { ControlPadPanel } from './panels/ControlPadPanel';
import { RtkDrawer } from './panels/RtkDrawer';
import { SettingsDrawer } from './panels/SettingsDrawer';
import { TelemetryPanel } from './panels/TelemetryPanel';
import { VideoWhepPanel } from './panels/VideoWhepPanel';
import { GeoEnuProjector } from './perception3d/GeoEnuProjector';
import {
  DEFAULT_PERCEPTION_LAYERS,
  type CameraPreset,
  type Perception3DCanvasHandle,
  type PerceptionLayers,
  type UrdfPreset,
} from './perception3d/Perception3DCanvas';
import { WorkerDecodeClient } from './worker/WorkerDecodeClient';

export interface XcRoboStudioProps {
  colorScheme?: StudioTheme['colorScheme'];
  themeLabel?: string;
  authLabel?: string;
  requestToken?: RobotTokenProvider;
  onClose?: () => void;
  onToggleExpand?: () => void;
  mode?: WorkbenchMode;
  initialTransport?: TransportKindOption;
  initialPreset?: WorkspacePresetId;
}

const LAYOUT_STORAGE_PREFIX = 'xc_robostudio_dockview_v2_';

const PRESET_ITEMS: Array<{ id: WorkspacePresetId; label: string }> = [
  { id: 'focus', label: '主舞台' },
  { id: 'quad', label: '多窗格' },
  { id: 'control-video', label: '控车图传' },
  { id: 'mcap-replay', label: 'MCAP 回放' },
];

const PANEL_COMPONENTS: Record<string, React.FC> = {
  perception3d: Perception3DPanel,
  controlPad: ControlPadPanel,
  videoWhep: VideoWhepPanel,
  telemetry: TelemetryPanel,
  mcapReplay: McapReplayPanel,
};

function applyPresetLayout(api: DockviewApi, preset: WorkspacePresetId): void {
  api.clear();
  const hostW = api.width || (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const sideW = Math.round(Math.min(430, Math.max(340, hostW * 0.31)));

  if (preset === 'focus') {
    api.addPanel({ id: 'perception3d', component: 'perception3d', title: '3D 感知' });
    api.addPanel({
      id: 'controlPad',
      component: 'controlPad',
      title: '安全操控',
      position: { referencePanel: 'perception3d', direction: 'right' },
      initialWidth: sideW,
    });
    api.addPanel({
      id: 'telemetry',
      component: 'telemetry',
      title: '遥测',
      position: { referencePanel: 'controlPad', direction: 'within' },
      inactive: true,
    });
    api.addPanel({
      id: 'mcapReplay',
      component: 'mcapReplay',
      title: 'MCAP',
      position: { referencePanel: 'controlPad', direction: 'within' },
      inactive: true,
    });
    api.addPanel({
      id: 'videoWhep',
      component: 'videoWhep',
      title: '图传',
      position: { referencePanel: 'controlPad', direction: 'within' },
      inactive: true,
    });
  } else if (preset === 'quad') {
    api.addPanel({ id: 'perception3d', component: 'perception3d', title: '3D 感知' });
    api.addPanel({
      id: 'videoWhep',
      component: 'videoWhep',
      title: 'WHEP 图传',
      position: { referencePanel: 'perception3d', direction: 'right' },
    });
    api.addPanel({
      id: 'controlPad',
      component: 'controlPad',
      title: '安全操控',
      position: { referencePanel: 'videoWhep', direction: 'below' },
    });
    api.addPanel({
      id: 'telemetry',
      component: 'telemetry',
      title: '遥测监视',
      position: { referencePanel: 'perception3d', direction: 'below' },
    });
    api.addPanel({
      id: 'mcapReplay',
      component: 'mcapReplay',
      title: 'MCAP 回放',
      position: { referencePanel: 'telemetry', direction: 'within' },
      inactive: true,
    });
  } else if (preset === 'control-video') {
    api.addPanel({ id: 'videoWhep', component: 'videoWhep', title: 'WHEP 图传' });
    api.addPanel({
      id: 'controlPad',
      component: 'controlPad',
      title: '安全操控',
      position: { referencePanel: 'videoWhep', direction: 'right' },
      initialWidth: sideW,
    });
    api.addPanel({
      id: 'telemetry',
      component: 'telemetry',
      title: '遥测监视',
      position: { referencePanel: 'controlPad', direction: 'below' },
    });
  } else {
    const replaySideW = Math.round(Math.min(460, Math.max(360, hostW * 0.34)));
    api.addPanel({ id: 'perception3d', component: 'perception3d', title: '3D 感知' });
    api.addPanel({
      id: 'mcapReplay',
      component: 'mcapReplay',
      title: 'MCAP 回放',
      position: { referencePanel: 'perception3d', direction: 'right' },
      initialWidth: replaySideW,
    });
    api.addPanel({
      id: 'telemetry',
      component: 'telemetry',
      title: '遥测监视',
      position: { referencePanel: 'mcapReplay', direction: 'below' },
    });
  }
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

function fixLabelForStatus(status: number): string {
  if (status >= 2) return 'RTK FIXED';
  if (status === 1) return 'RTK FLOAT';
  if (status === 0) return 'GNSS FIX';
  return 'NO FIX';
}

function resolveDefaultPreset(
  initialPreset?: WorkspacePresetId,
  initialTransport?: TransportKindOption,
): WorkspacePresetId {
  if (initialPreset) return initialPreset;
  if (initialTransport === 'replay') return 'mcap-replay';
  return 'focus';
}

const NOOP_ROBOT_TRANSPORT: RobotTransport = {
  get isConnected() {
    return false;
  },
  setListener() {},
  connect() {},
  disconnect() {},
  send() {
    return false;
  },
  close() {},
};

const WorkbenchInner: React.FC<XcRoboStudioProps> = ({
  colorScheme, themeLabel, requestToken, authLabel = '访问授权',
  onClose, onToggleExpand,
  mode = 'embedded',
  initialTransport = 'mock',
  initialPreset,
}) => {
  const [systemDark, setSystemDark] = useState(false);
  useEffect(() => {
    if (colorScheme || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [colorScheme]);
  const theme = useMemo<StudioTheme>(() => ({
    colorScheme: colorScheme ?? (systemDark ? 'dark' : 'light'), themeLabel,
  }), [colorScheme, systemDark, themeLabel]);

  const repoRef = useRef<ProfileRepository | null>(null);
  if (!repoRef.current) {
    repoRef.current = new ProfileRepository();
  }

  const [profileStore, setProfileStore] = useState<ProfileStore>(() => repoRef.current!.load());
  const activeProfile: RobotProfile = useMemo(
    () =>
      profileStore.profiles.find((p) => p.id === profileStore.activeProfileId) ??
      profileStore.profiles[0]!,
    [profileStore],
  );

  const [transportKind, setTransportKind] = useState<TransportKindOption>(initialTransport);
  const [memoryBearerToken, setMemoryBearerToken] = useState('');
  const [edgeGrant, setEdgeGrant] = useState<RobotTokenGrant | null>(null);
  const [edgeAuthStatus, setEdgeAuthStatus] = useState('请选择访问权限。');
  const [edgeAuthBusy, setEdgeAuthBusy] = useState(false);

  const [instruments] = useState(() => new TelemetryStore());
  const [replayState, setReplayState] = useState<ReplayControllerState>(emptyReplayState);

  const [gamepadConnected, setGamepadConnected] = useState(false);
  const [gamepadName, setGamepadName] = useState('');
  const [layers, setLayers] = useState<PerceptionLayers>({ ...DEFAULT_PERCEPTION_LAYERS });
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('perspective');
  const [urdfPreset, setUrdfPreset] = useState<UrdfPreset>(
    activeProfile.type === 'ARM' ? 'arm' : 'quadruped',
  );

  const [presetId, setPresetId] = useState<WorkspacePresetId>(() =>
    resolveDefaultPreset(initialPreset, initialTransport),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rtkDrawerOpen, setRtkDrawerOpen] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [confirmArmOpen, setConfirmArmOpen] = useState(false);

  const perceptionRef = useRef<Perception3DCanvasHandle | null>(null);
  const workerClientRef = useRef<WorkerDecodeClient | null>(null);
  const enuProjectorRef = useRef(new GeoEnuProjector());
  const replayTransportRef = useRef<McapReplayTransport | null>(null);
  const engineRef = useRef<ControlEngine | null>(null);
  const dockApiRef = useRef<DockviewApi | null>(null);
  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;
  const profileStoreRef = useRef(profileStore);
  profileStoreRef.current = profileStore;
  const tokenRef = useRef(memoryBearerToken);
  tokenRef.current = memoryBearerToken;

  const virtualAxesRef = useRef<Record<string, number>>({
    left_x: 0,
    left_y: 0,
    right_x: 0,
    right_y: 0,
  });

  // Sync URDF preset when active profile type changes
  useEffect(() => {
    setUrdfPreset(activeProfile.type === 'ARM' ? 'arm' : 'quadruped');
  }, [activeProfile.type]);

  // Apply decoded TelemetryEnvelope to 3D viewport and UI snapshot
  const ingestDecodedEnvelope = useCallback((env: TelemetryEnvelope) => {
    perceptionRef.current?.ingestTelemetry(env);

    const payload = env.payload;
    instruments.update((prev) => {
      const stats = workerClientRef.current?.getStats();
      const base = {
        ...prev,
        decodedFrames: prev.decodedFrames + 1,
        decodeErrors: stats?.errors ?? 0,
        droppedFrames: stats ? stats.dropped : prev.droppedFrames,
      };
      switch (payload.type) {
        case 'battery':
          return { ...base, battery: payload };
        case 'odom':
          return { ...base, odom: payload };
        case 'diagnostics':
          return { ...base, diagnostics: payload };
        case 'joints':
          return { ...base, joints: payload };
        case 'fix': {
          const proj = enuProjectorRef.current;
          const enu = proj.project(payload.latitude, payload.longitude, payload.altitude);
          const origin = proj.getOrigin();
          const thr = activeProfileRef.current.workbench.rtkAccuracyThresholdM;
          const accuracyOk =
            payload.status >= 1 &&
            (payload.horizontalAccuracyM === null || payload.horizontalAccuracyM <= thr);
          const rtk: RtkSnapshot = {
            status: payload.status,
            fixLabel: fixLabelForStatus(payload.status),
            latitude: payload.latitude,
            longitude: payload.longitude,
            altitude: payload.altitude,
            horizontalAccuracyM: payload.horizontalAccuracyM,
            verticalAccuracyM: payload.verticalAccuracyM,
            enuX: enu.east,
            enuY: enu.north,
            enuZ: enu.up,
            originLat: origin?.latitude ?? payload.latitude,
            originLon: origin?.longitude ?? payload.longitude,
            originAlt: origin?.altitude ?? payload.altitude,
            accuracyOk,
          };
          return { ...base, rtk };
        }
        default:
          return base;
      }
    });
  }, [instruments]);

  const resetData = useCallback(() => {
    workerClientRef.current?.bumpGeneration(true);
    enuProjectorRef.current.reset();
    perceptionRef.current?.resetScene();
    instruments.reset();
  }, [instruments]);

  const sourceIntent = useRef(0);
  const awaitingReplay = useRef<((transport: McapReplayTransport | null) => void) | null>(null);
  useEffect(() => () => {
    ++sourceIntent.current;
    awaitingReplay.current?.(null);
    awaitingReplay.current = null;
  }, []);

  // Create ControlEngine + active transport for selected transportKind
  const [session, setSession] = useState<SessionState>(() => ({
    mode: 'ROS',
    source: 'VIRTUAL',
    connected: false,
    telemetryConnected: false,
    connection: '未连接',
    gatewayStatus: null,
    rcOnline: true,
    safety: { latched: true, armed: false, reason: '初始化' },
    gatewayReady: false,
    transportDiagnostic: '',
    lease: { id: '', owner: '', validUntilMs: 0 },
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
    replayActive: initialTransport === 'replay',
  }));

  useLayoutEffect(() => {
    setReplayState(emptyReplayState());
    resetData();
    let active = true;
    const mockTransport = transportKind === 'mock' ? new MockSimTransport(activeProfileRef.current) : null;
    const replayTransport = transportKind === 'replay' ? new McapReplayTransport({ rawOnly: true }) : null;
    const wire = replayTransport ?? (mockTransport ? null : new FoxgloveBridgeTelemetryTransport());
    const telemetryBridge: TelemetryTransport | null = mockTransport ?? wire;
    const client = wire ? new WorkerDecodeClient() : null;
    workerClientRef.current = client;
    replayTransportRef.current = replayTransport;
    if (client && wire) {
      client.onDecoded(ingestDecodedEnvelope);
      client.onError(() => instruments.update(prev => ({ ...prev, decodeErrors: client.getStats().errors })));
      wire.setListener({
        onConnectionChanged: () => {},
        onRawMessage: raw => {
          if (active) client.decode(raw, activeProfileRef.current.foxglove.maxPointSamples);
        },
      });
    }
    mockTransport?.setTelemetryListener({
      onConnectionChanged: () => {},
      onEnvelope: env => { if (active) ingestDecodedEnvelope(env); },
    });
    const unsubReplayState = replayTransport?.subscribeState(rs => {
      if (active) setReplayState(rs);
    });

    const engine = new ControlEngine({
      initialProfile: activeProfileRef.current,
      telemetry: telemetryBridge,
      linkFactory: (profile) => {
        if (transportKind === 'mock') {
          return mockTransport ?? new MockSimTransport(profile);
        }
        if (transportKind === 'gateway') {
          return new ControlGatewayTransport(profile);
        }
        return NOOP_ROBOT_TRANSPORT;
      },
    });
    engineRef.current = engine;

    const unsubSession = engine.subscribe(setSession);

    const token = tokenRef.current;
    if (transportKind === 'replay') {
      // Replay stays isolated for the lifetime of this transport, including IDLE and failed loads.
      engine.setReplayActive(true);
      awaitingReplay.current?.(replayTransport);
      awaitingReplay.current = null;
    } else if (transportKind === 'foxglove') {
      engine.connectTelemetry(token);
    } else {
      engine.connect(token);
    }

    const gp = new GamepadManager({
      onInput: (ev, kind) => engine.input(ev, kind),
      onConnectionChanged: (status) => {
        setGamepadConnected(status.connected);
        setGamepadName(status.name);
      },
    });
    gp.start();

    // Keep virtual stick samples fresh at 20 Hz while in foreground virtual mode
    // so hands-off centered dwell (300ms) enables Reset Latch and Arm.
    const zeroVirtualAxes = () => {
      virtualAxesRef.current = { left_x: 0, left_y: 0, right_x: 0, right_y: 0 };
    };
    const onBlur = () => zeroVirtualAxes();
    const onVis = () => {
      if (document.hidden) zeroVirtualAxes();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVis);
    const virtualPumpId = window.setInterval(() => {
      if (transportKind !== 'replay' && !document.hidden) {
        engine.virtualInput({ ...virtualAxesRef.current });
      }
    }, 50);

    return () => {
      active = false;
      wire?.setListener(null);
      mockTransport?.setTelemetryListener(null);
      client?.dispose();
      workerClientRef.current = null;
      instruments.reset();
      window.clearInterval(virtualPumpId);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVis);
      gp.stop();
      unsubReplayState?.();
      unsubSession();
      engine.close();
      replayTransportRef.current = null;
      engineRef.current = null;
    };
  }, [transportKind, ingestDecodedEnvelope, instruments, resetData]);

  // Forward profile updates to running ControlEngine
  useEffect(() => {
    engineRef.current?.updateProfile(activeProfile);
  }, [activeProfile]);

  const selectProfile = useCallback((profileId: string) => {
    const next = repoRef.current!.setActive(profileId);
    setProfileStore(next);
  }, []);

  const updateProfileStore = useCallback((nextStore: ProfileStore) => {
    repoRef.current!.save(nextStore);
    setProfileStore(nextStore);
  }, []);

  const requestEdgeToken = useCallback(
    async (tier: RobotAccessTier, passphrase?: string): Promise<RobotTokenGrant | null> => {
      if (!requestToken) return null;
      setEdgeAuthBusy(true);
      setEdgeAuthStatus(`正在申请 ${tier} 短期签名 Token…`);
      try {
        const nextGrant = await requestToken(tier, passphrase);
        if (nextGrant.error || !nextGrant.token) {
          setEdgeAuthStatus(nextGrant.error ?? '边缘鉴权未签发有效 Token');
          return null;
        }
        setEdgeGrant(nextGrant);
        setMemoryBearerToken(nextGrant.token);
        if (nextGrant.webrtcUrl && !activeProfileRef.current.video.url.trim()) {
          const currentStore = profileStoreRef.current;
          const updatedStore: ProfileStore = {
            ...currentStore,
            profiles: currentStore.profiles.map((p) =>
              p.id === currentStore.activeProfileId
                ? { ...p, video: { ...p.video, url: nextGrant.webrtcUrl! } }
                : p,
            ),
          };
          repoRef.current?.save(updatedStore);
          setProfileStore(updatedStore);
        }
        const ttlMin = Math.max(1, Math.round((nextGrant.expiresAt - Date.now()) / 60000));
        setEdgeAuthStatus(
          `${nextGrant.issuedBy} · ${nextGrant.tier} · TTL ~${ttlMin}m${nextGrant.webrtcUrl ? '（已注入 WHEP URL）' : ''}`,
        );
        return nextGrant;
      } catch (error) {
        setEdgeAuthStatus(error instanceof Error ? error.message : '授权服务不可用');
        return null;
      } finally {
        setEdgeAuthBusy(false);
      }
    },
    [requestToken],
  );

  const currentPreset = useRef(presetId);
  const previousLayout = useRef<WorkspacePresetId>(presetId === 'mcap-replay' ? 'focus' : presetId);
  const layoutSubscription = useRef<{ dispose(): void } | null>(null);
  const applyWorkspacePreset = useCallback((next: WorkspacePresetId, reset = false) => {
    if (next === 'mcap-replay' && currentPreset.current !== next) {
      previousLayout.current = currentPreset.current;
    }
    currentPreset.current = next;
    setPresetId(next);
    const api = dockApiRef.current;
    if (!api) return;
    // Do not persist intermediate clear/fromJSON events under either preset.
    layoutSubscription.current?.dispose();
    const key = LAYOUT_STORAGE_PREFIX + next;
    let restored = false;
    try {
      if (reset) localStorage.removeItem(key);
      const saved = !reset && localStorage.getItem(key);
      if (saved) {
        api.fromJSON(JSON.parse(saved));
        restored = true;
      }
    } catch { /* Corrupt or unavailable storage: rebuild the preset. */ }
    if (!restored) applyPresetLayout(api, next);
    layoutSubscription.current = api.onDidLayoutChange(() => {
      try { localStorage.setItem(key, JSON.stringify(api.toJSON())); } catch { /* optional storage */ }
    });
  }, []);

  const handleDockReady = useCallback(({ api }: DockviewReadyEvent) => {
    dockApiRef.current = api;
    applyWorkspacePreset(currentPreset.current);
  }, [applyWorkspacePreset]);
  useEffect(() => () => layoutSubscription.current?.dispose(), []);
  const resetLayout = useCallback(() => applyWorkspacePreset(currentPreset.current, true), [applyWorkspacePreset]);

  const enterReplay = useCallback(() => {
    if (currentPreset.current !== 'mcap-replay') applyWorkspacePreset('mcap-replay');
    setTransportKind('replay');
  }, [applyWorkspacePreset]);

  const selectTransport = useCallback((kind: TransportKindOption) => {
    if (kind === transportKind) return;
    ++sourceIntent.current;
    awaitingReplay.current?.(null);
    awaitingReplay.current = null;
    if (kind === 'replay') return enterReplay();
    if (transportKind === 'replay') applyWorkspacePreset(previousLayout.current);
    setTransportKind(kind);
  }, [transportKind, applyWorkspacePreset, enterReplay]);

  const loadMcapSource = useCallback(async (source: McapSourceDescriptor) => {
    const intent = ++sourceIntent.current;
    let transport = replayTransportRef.current;
    if (!transport) {
      awaitingReplay.current?.(null);
      transport = await new Promise<McapReplayTransport | null>(resolve => {
        awaitingReplay.current = resolve;
        enterReplay();
      });
    }
    if (!transport || intent !== sourceIntent.current) return;
    resetData();
    try {
      await transport.load(source);
    } catch {
      // The transport publishes the error for the panel; do not leak a rejected event promise.
      if (intent === sourceIntent.current) resetData();
    }
  }, [enterReplay, resetData]);

  const loadSampleMcap = useCallback(async () => {
    const intent = ++sourceIntent.current;
    try {
      const data = await generateSampleMcap({
        durationSec: 4, rateHz: 10,
        robotType: activeProfileRef.current.type === 'ARM' ? 'ARM' : 'QUADRUPED',
      });
      if (intent === sourceIntent.current) await loadMcapSource({ kind: 'buffer', data, label: 'built-in-sample.mcap' });
    } catch (err) {
      if (intent === sourceIntent.current) setReplayState(prev => ({ ...prev, error: String(err) }));
    }
  }, [loadMcapSource]);

  const ctxValue: StudioContextValue = useMemo(
    () => ({
      mode,
      theme,
      authLabel: requestToken ? authLabel : undefined,
      transportKind,
      profileStore,
      activeProfile,
      events: session.events,
      replayActive: replayState.active,
      gamepadConnected,
      gamepadName,
      memoryBearerToken,
      setMemoryBearerToken,
      edgeGrant,
      edgeAuthStatus,
      edgeAuthBusy,
      requestEdgeToken,
      selectProfile,
      updateProfileStore,
      selectTransport,
      pushVirtualInput: (id, value) => {
        virtualAxesRef.current[id] = value;
        engineRef.current?.virtualInput({ ...virtualAxesRef.current });
      },
      setSpeedScale: (speed) => engineRef.current?.setSpeed(speed),
      triggerEmergencyStop: () => engineRef.current?.emergencyStop('操作员急停'),
      requestResetLatch: () => setConfirmResetOpen(true),
      requestArmRobot: () => setConfirmArmOpen(true),
      disableRobot: () => engineRef.current?.disable(),
      sendRobotTask: (action, params) => engineRef.current?.task(action, params),
      cancelRobotTask: () => engineRef.current?.cancelTask(),
      perceptionRef,
      layers,
      setLayers,
      cameraPreset,
      setCameraPreset,
      urdfPreset,
      setUrdfPreset,
      resetEnuOrigin: () => {
        enuProjectorRef.current.reset();
        perceptionRef.current?.resetEnuOrigin();
      },
      onPerceptionStats: (stats) => {
        instruments.update((prev) => ({
          ...prev,
          fps: stats.fps,
          pointCount: stats.pointCount,
          tfCount: stats.tfCount,
        }));
      },
      loadMcapSource,
      loadSampleMcap,
      replayPlay: () => {
        const replay = replayTransportRef.current;
        if (!replay) return;
        const state = replay.getState();
        if (state.currentTimeNs >= state.endTimeNs) resetData();
        replay.play();
      },
      replayPause: () => replayTransportRef.current?.pause(),
      replaySeekNs: (timeNs) => {
        resetData();
        void replayTransportRef.current?.seek(timeNs).catch(() => { /* error shown in replay panel */ });
      },
      replaySetRate: (rate) => replayTransportRef.current?.setRate(rate),
      replayStop: () => {
        ++sourceIntent.current;
        replayTransportRef.current?.disconnect();
        resetData();
      },
      openSettings: () => setSettingsOpen(true),
      openRtkDrawer: () => setRtkDrawerOpen(true),
    }),
    [
      mode,
      theme,
      requestToken,
      authLabel,
      transportKind,
      profileStore,
      activeProfile,
      session.events,
      replayState.active,
      gamepadConnected,
      gamepadName,
      memoryBearerToken,
      edgeGrant,
      edgeAuthStatus,
      edgeAuthBusy,
      requestEdgeToken,
      selectProfile,
      updateProfileStore,
      selectTransport,
      layers,
      cameraPreset,
      urdfPreset,
      loadMcapSource,
      loadSampleMcap,
      instruments,
      resetData,
    ],
  );

  // Keep the panel tree stable between control ticks. Only consumers of each context refresh.
  const workspace = useMemo(() => (
    <div
      className={`xc-workbench${mode === 'fullscreen' ? ' xc-workbench--fullscreen' : ''}`}
      data-xc-scheme={theme.colorScheme}
    >
      <CommandHeader
        onClose={mode === 'embedded' ? undefined : onClose}
        onToggleExpand={mode === 'embedded' ? undefined : onToggleExpand}
      />
      <SafetyActionBar
        presetId={presetId}
        presets={PRESET_ITEMS}
        onSelectPreset={applyWorkspacePreset}
        onResetLayout={resetLayout}
      />

      <main className="xc-workspace-main">
        <DockviewReact
          className="xc-dockview-host dockview-theme-klein"
          components={PANEL_COMPONENTS}
          onReady={handleDockReady}
        />
      </main>

      <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <RtkDrawer open={rtkDrawerOpen} onClose={() => setRtkDrawerOpen(false)} />

      <XcConfirmDialog
        open={confirmResetOpen}
        title="确认解除安全锁存 (Reset Latch)？"
        eyebrow="SAFETY INTERLOCK"
        message="请确认摇杆已归中且周边环境安全。解除锁存后仍需二次确认 Arm 才会使能执行器。"
        confirmLabel="确认解除锁存"
        cancelLabel="取消"
        onConfirm={() => {
          setConfirmResetOpen(false);
          engineRef.current?.reset();
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />

      <XcConfirmDialog
        open={confirmArmOpen}
        title="确认使能机器人 (Arm)？"
        eyebrow="ACTUATOR ARM"
        message="使能后机器人将响应虚拟摇杆、实体手柄及任务指令。请确保操作员处于安全视距内。"
        confirmLabel="确认 Arm"
        cancelLabel="取消"
        onConfirm={() => {
          setConfirmArmOpen(false);
          engineRef.current?.arm();
        }}
        onCancel={() => setConfirmArmOpen(false)}
      />
    </div>
  ), [mode, theme.colorScheme, onClose, onToggleExpand, presetId, applyWorkspacePreset, resetLayout,
    handleDockReady, settingsOpen, rtkDrawerOpen, confirmResetOpen, confirmArmOpen]);

  return (
    <TelemetryContext.Provider value={instruments}>
      <StudioProvider value={ctxValue} session={session} replay={replayState}>
        {workspace}
      </StudioProvider>
    </TelemetryContext.Provider>
  );
};

export const XcRoboStudio: React.FC<XcRoboStudioProps> = (props) => <WorkbenchInner {...props} />;
