import React, { createContext, useContext } from 'react';
import type { RobotAccessTier, RobotTokenGrant, StudioTheme } from '../host';
import type {
  BatteryPayload,
  DiagnosticsPayload,
  JointStatePayload,
  McapSourceDescriptor,
  OdometryPayload,
  ProfileStore,
  ReplayControllerState,
  RobotProfile,
  RtkSnapshot,
  SessionState,
} from '@xc-wiki/xc-core';
import type {
  CameraPreset,
  Perception3DCanvasHandle,
  PerceptionLayers,
  UrdfPreset,
} from '../perception3d/Perception3DCanvas';

export type TransportKindOption = 'mock' | 'gateway' | 'foxglove' | 'replay';
export type WorkbenchMode = 'fullscreen' | 'drawer' | 'embedded';
export type WorkspacePresetId = 'focus' | 'quad' | 'control-video' | 'mcap-replay';

export interface TelemetryUiSnapshot {
  battery: BatteryPayload | null;
  odom: OdometryPayload | null;
  diagnostics: DiagnosticsPayload | null;
  joints: JointStatePayload | null;
  rtk: RtkSnapshot | null;
  pointCount: number;
  tfCount: number;
  fps: number;
  decodedFrames: number;
  droppedFrames: number;
  decodeErrors: number;
}

export interface StudioContextValue {
  mode: WorkbenchMode;
  theme: StudioTheme;
  authLabel?: string;
  transportKind: TransportKindOption;
  profileStore: ProfileStore;
  activeProfile: RobotProfile;
  events: SessionState['events'];
  replayActive: boolean;
  gamepadConnected: boolean;
  gamepadName: string;
  memoryBearerToken: string;
  setMemoryBearerToken: (token: string) => void;

  // Optional token provider supplied by the embedding application.
  edgeGrant: RobotTokenGrant | null;
  edgeAuthStatus: string;
  edgeAuthBusy: boolean;
  requestEdgeToken: (tier: RobotAccessTier, passphrase?: string) => Promise<RobotTokenGrant | null>;

  // Actions
  selectProfile: (profileId: string) => void;
  updateProfileStore: (nextStore: ProfileStore) => void;
  selectTransport: (kind: TransportKindOption) => void;

  // Safety & Motion
  pushVirtualInput: (id: string, value: number) => void;
  setSpeedScale: (speed: number) => void;
  triggerEmergencyStop: () => void;
  requestResetLatch: () => void;
  requestArmRobot: () => void;
  disableRobot: () => void;
  sendRobotTask: (action: string, parameters?: Record<string, unknown>) => void;
  cancelRobotTask: () => void;

  // 3D Perception controls
  perceptionRef: React.RefObject<Perception3DCanvasHandle | null>;
  layers: PerceptionLayers;
  setLayers: React.Dispatch<React.SetStateAction<PerceptionLayers>>;
  cameraPreset: CameraPreset;
  setCameraPreset: (preset: CameraPreset) => void;
  urdfPreset: UrdfPreset;
  setUrdfPreset: (preset: UrdfPreset) => void;
  resetEnuOrigin: () => void;
  onPerceptionStats: (stats: { fps: number; pointCount: number; tfCount: number }) => void;

  // MCAP Replay
  loadMcapSource: (source: McapSourceDescriptor) => Promise<void>;
  loadSampleMcap: () => Promise<void>;
  replayPlay: () => void;
  replayPause: () => void;
  replaySeekNs: (timeNs: bigint) => void;
  replaySetRate: (rate: number) => void;
  replayStop: () => void;

  // Drawers
  openSettings: () => void;
  openRtkDrawer: () => void;
}

const StudioContext = createContext<StudioContextValue | null>(null);

const SessionContext = createContext<SessionState | null>(null);
const ReplayContext = createContext<ReplayControllerState | null>(null);

export const StudioProvider: React.FC<{
  value: StudioContextValue;
  session: SessionState;
  replay: ReplayControllerState;
  children: React.ReactNode;
}> = ({ value, session, replay, children }) => (
  <StudioContext.Provider value={value}>
    <SessionContext.Provider value={session}>
      <ReplayContext.Provider value={replay}>{children}</ReplayContext.Provider>
    </SessionContext.Provider>
  </StudioContext.Provider>
);

export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('Missing control session');
  return session;
}

export function useReplay() {
  const replay = useContext(ReplayContext);
  if (!replay) throw new Error('Missing replay state');
  return replay;
}

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) {
    throw new Error('useStudio must be used inside StudioProvider');
  }
  return ctx;
}
