/**
 * Canonical TypeScript contracts for XC-RoboStudio (Protocol v1.0, Profile Schema 5,
 * and binary-first TypedArray telemetry).
 */

export type CommandKind =
  | 'acquire'
  | 'renew'
  | 'release'
  | 'reset'
  | 'arm'
  | 'disable'
  | 'emergency_stop'
  | 'motion'
  | 'task'
  | 'cancel';

export type OperatingMode = 'ROS' | 'ELRS';
export type InputSource = 'PHYSICAL' | 'VIRTUAL';

export type RobotType = 'QUADRUPED' | 'ARM' | 'CUSTOM';
export type RosVersion = 'ROS1' | 'ROS2';
export type ControlLinkKind = 'ROS_GATEWAY' | 'LCM_UDP' | 'ELRS';
export type TelemetrySourceKind = 'ROS' | 'LCM' | 'FOXGLOVE_WS';
export type VideoProtocol = 'AUTO' | 'RTSP_HTTP' | 'WEBRTC_WHEP';

export type TelemetryKind =
  | 'battery'
  | 'odom'
  | 'diagnostics'
  | 'joints'
  | 'tf'
  | 'tf_static'
  | 'map'
  | 'points'
  | 'scan'
  | 'depth'
  | 'fix';

export type ControlAction =
  | 'NONE'
  | 'LINEAR_X'
  | 'LINEAR_Y'
  | 'ANGULAR_Z'
  | 'ARM_X'
  | 'ARM_Y'
  | 'ARM_Z'
  | 'ARM_ROLL'
  | 'ARM_PITCH'
  | 'ARM_YAW'
  | 'EMERGENCY_STOP'
  | 'ENABLE'
  | 'DISABLE'
  | 'STAND'
  | 'SIT'
  | 'GAIT_NEXT'
  | 'GRIPPER_OPEN'
  | 'GRIPPER_CLOSE'
  | 'HOME'
  | 'CUSTOM';

export interface TwistValues {
  linearX: number;
  linearY: number;
  linearZ: number;
  angularX: number;
  angularY: number;
  angularZ: number;
}

export interface TaskRequest {
  action: string;
  parameters: Record<string, unknown>;
}

export interface ControlCommand {
  protocol: 1;
  kind: CommandKind;
  robot: string;
  session: string;
  request: string;
  sequence: number;
  lease: string;
  challenge: string;
  inputFresh: boolean;
  inputCentered: boolean;
  motion?: TwistValues;
  validForMs?: number;
  task?: TaskRequest;
}

export interface CommandReceipt {
  session: string;
  request: string;
  accepted: boolean;
  detail: string;
}

export interface TaskFeedback {
  action: string;
  state: 'idle' | 'accepted' | 'running' | 'completed' | 'succeeded' | 'cancelled' | 'failed';
  progress: number;
  detail: string;
}

export interface GatewayStatus {
  protocol: 1;
  robot: string;
  epoch: string;
  statusSequence: number;
  challenge: string;
  owner: string;
  lease: string;
  leaseRemainingMs: number;
  emergency: boolean;
  armed: boolean;
  reason: string;
  capabilities: string[];
  receipts: CommandReceipt[];
  task?: TaskFeedback;
}

export interface SafetyState {
  latched: boolean;
  armed: boolean;
  reason: string;
}

export interface ControlLease {
  id: string;
  owner: string;
  validUntilMs: number;
}

export interface RobotCapabilities {
  actions: string[];
  protocol: number;
}

export interface RcInputEvent {
  id: string;
  value: number;
  pressed?: boolean;
  timestampMs: number;
  source?: string;
  receivedAtMs?: number;
}

export interface SessionState {
  mode: OperatingMode;
  source: InputSource;
  connected: boolean;
  telemetryConnected: boolean;
  connection: string;
  gatewayStatus: GatewayStatus | null;
  rcOnline: boolean;
  safety: SafetyState;
  gatewayReady: boolean;
  transportDiagnostic: string;
  lease: ControlLease;
  centered: boolean;
  centeredDwellMs: number;
  fresh: boolean;
  inputs: Record<string, number>;
  inputTimes: Record<string, number>;
  controlOwned: boolean;
  capabilities: RobotCapabilities;
  task: string;
  taskRunning: boolean;
  taskHistory: string[];
  events: string[];
  switching: boolean;
  speed: number;
  callbackAgeMs: number;
  controlDelayMs: number;
  replayActive: boolean;
}

export interface InputMapping {
  action: ControlAction;
  scale: number;
  customPayload: string;
  topicOverride: string;
}

export interface ElrsChannel {
  channel: number;
  inputId: string;
  reversed: boolean;
  limit: number;
  deadzone: number;
  failsafe: number;
}

export interface RosConfig {
  version: RosVersion;
  webSocketUrl: string;
  driveTopic: string;
  armTopic: string;
  actionTopic: string;
  rawInputTopic: string;
  publishRateHz: number;
  deadzone: number;
  maxLinear: number;
  maxAngular: number;
  autoReconnect: boolean;
}

export interface ExtensionConfig {
  mapTopic: string;
  pointCloudTopic: string;
  laserScanTopic: string | null;
  depthImageTopic: string | null;
  rtkFixTopic: string | null;
}

export interface WorkbenchConfig {
  robotId: string;
  commandTopic: string;
  statusTopic: string;
  batteryTopic: string;
  odometryTopic: string;
  diagnosticsTopic: string;
  jointsTopic: string;
  tfTopic: string;
  tfStaticTopic: string;
  baseFrame: string;
  mapFrame: string;
  inputTimeoutMs: number;
  elrs: ElrsChannel[];
  rtkAccuracyThresholdM: number;
}

export interface LcmConfig {
  robotId: string;
  multicastAddress: string;
  port: number;
  ttl: number;
  controlChannel: string;
  statusChannel: string;
  batteryChannel: string;
  odometryChannel: string;
  diagnosticsChannel: string;
  jointsChannel: string;
  tfChannel: string;
  mapInfoChannel: string;
  mapChunkChannel: string;
  pointCloudInfoChannel: string;
  pointCloudChunkChannel: string;
}

export interface TelemetrySources {
  battery: TelemetrySourceKind;
  odometry: TelemetrySourceKind;
  diagnostics: TelemetrySourceKind;
  joints: TelemetrySourceKind;
  tf: TelemetrySourceKind;
  map: TelemetrySourceKind;
  pointCloud: TelemetrySourceKind;
  laserScan: Exclude<TelemetrySourceKind, 'LCM'>;
  depth: Exclude<TelemetrySourceKind, 'LCM'>;
  rtk: Exclude<TelemetrySourceKind, 'LCM'>;
}

export interface VideoConfig {
  url: string;
  protocol: VideoProtocol;
  iceServers: string[];
}

export interface FoxgloveConfig {
  url: string;
  autoReconnect: boolean;
  maxPointSamples: number;
}

export interface RobotProfile {
  id: string;
  name: string;
  type: RobotType;
  controlLink: ControlLinkKind;
  ros: RosConfig;
  extensions: ExtensionConfig;
  mappings: Record<string, InputMapping>;
  workbench: WorkbenchConfig;
  lcm: LcmConfig;
  telemetry: TelemetrySources;
  video: VideoConfig;
  foxglove: FoxgloveConfig;
}

export interface ProfileStore {
  schemaVersion: 5;
  activeProfileId: string;
  profiles: RobotProfile[];
}

export interface Pose2 {
  x: number;
  y: number;
  yaw: number;
}

export interface Pose3 {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

export interface Transform3Sample {
  parent: string;
  child: string;
  pose: Pose3;
  stampSec: number;
  isStatic: boolean;
}

export interface DiagnosticItem {
  name: string;
  level: 0 | 1 | 2 | 3;
  message: string;
}

export interface PointCloudPayload {
  type: 'points';
  points: Float32Array;
  intensities: Float32Array | null;
  sourcePointCount: number;
  sampledPointCount: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface OccupancyGridPayload {
  type: 'map';
  width: number;
  height: number;
  resolution: number;
  origin: Pose3;
  cells: Int8Array;
}

export interface LaserScanPayload {
  type: 'scan';
  points: Float32Array;
  rangeCount: number;
}

export interface DepthImagePayload {
  type: 'depth';
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  minMeters: number;
  maxMeters: number;
}

export interface NavSatFixPayload {
  type: 'fix';
  status: number;
  serviceBitmask: number;
  latitude: number;
  longitude: number;
  altitude: number;
  horizontalAccuracyM: number | null;
  verticalAccuracyM: number | null;
  covarianceType: number;
}

export interface BatteryPayload {
  type: 'battery';
  voltage: number;
  current: number;
  percentage: number;
  temperature: number;
}

export interface OdometryPayload {
  type: 'odom';
  childFrameId: string;
  pose: Pose3;
  linearX: number;
  linearY: number;
  angularZ: number;
}

export interface DiagnosticsPayload {
  type: 'diagnostics';
  entries: DiagnosticItem[];
}

export interface JointStatePayload {
  type: 'joints';
  names: string[];
  positions: Float64Array;
  velocities: Float64Array;
  efforts: Float64Array;
}

export interface TfPayload {
  type: 'tf';
  transforms: Transform3Sample[];
  isStatic: boolean;
}

export interface TelemetryErrorPayload {
  type: 'error';
  message: string;
}

export type TelemetryPayload =
  | PointCloudPayload
  | OccupancyGridPayload
  | LaserScanPayload
  | DepthImagePayload
  | NavSatFixPayload
  | BatteryPayload
  | OdometryPayload
  | DiagnosticsPayload
  | JointStatePayload
  | TfPayload
  | TelemetryErrorPayload;

export interface TelemetryEnvelope {
  kind: TelemetryKind;
  topic: string;
  source: TelemetrySourceKind;
  sequence: number;
  receivedAtMs: number;
  stampSec: number;
  frameId: string;
  payload: TelemetryPayload;
}

export interface RtkSnapshot {
  status: number;
  fixLabel: string;
  latitude: number;
  longitude: number;
  altitude: number;
  horizontalAccuracyM: number | null;
  verticalAccuracyM: number | null;
  enuX: number;
  enuY: number;
  enuZ: number;
  originLat: number;
  originLon: number;
  originAlt: number;
  accuracyOk: boolean;
}

export type ControlLinkState = 'DISCONNECTED' | 'CONNECTING' | 'WAITING_FOR_ROBOT' | 'CONNECTED' | 'ERROR';

export interface RobotTransportListener {
  onStateChanged(state: ControlLinkState, detail: string): void;
  onStatus(status: GatewayStatus, receivedAtMs: number): void;
  onDiagnostic(detail: string): void;
}

export interface RobotTransport {
  readonly isConnected: boolean;
  setListener(listener: RobotTransportListener | null): void;
  connect(token?: string): void;
  disconnect(): void;
  send(command: ControlCommand): boolean;
  close(): void;
}

export interface RawTelemetryMessage {
  kind: TelemetryKind;
  topic: string;
  source: TelemetrySourceKind;
  encoding: 'cdr' | 'json' | 'typed';
  stampSec: number;
  frameId?: string;
  payload: ArrayBuffer | Uint8Array | string | TelemetryPayload;
}

export interface TelemetryTransportListener {
  onConnectionChanged(connected: boolean, detail: string): void;
  onRawMessage?(message: RawTelemetryMessage): void;
  onEnvelope?(envelope: TelemetryEnvelope): void;
  onError?(kind: TelemetryKind, message: string): void;
}

export interface TelemetryTransport {
  readonly isConnected: boolean;
  connect(profile: RobotProfile, token?: string): void;
  disconnect(): void;
  setListener(listener: TelemetryTransportListener | null): void;
  isFresh(nowMs?: number): boolean;
}

export type McapSourceDescriptor =
  | { kind: 'oss-url'; url: string; label?: string }
  | { kind: 'file'; file: File }
  | { kind: 'buffer'; data: Uint8Array; label?: string };

export interface ReplayControllerState {
  active: boolean;
  loading: boolean;
  playing: boolean;
  rate: number;
  sourceLabel: string;
  startTimeNs: bigint;
  endTimeNs: bigint;
  currentTimeNs: bigint;
  messageCount: number;
  chunkCount: number;
  bytesFetched: number;
  topics: string[];
  error: string | null;
}

export const IDENTITY_POSE3: Pose3 = {
  x: 0,
  y: 0,
  z: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
};

export const TELEMETRY_LIMITS = {
  MAX_POINT_CLOUD_BYTES: 16 * 1024 * 1024,
  MAX_POINT_SAMPLES: 250_000,
  MAX_GRID_CELLS: 4 * 1024 * 1024,
  MAX_SCAN_RANGES: 200_000,
  MAX_DEPTH_BYTES: 16 * 1024 * 1024,
  MAX_STATUS_BYTES: 262_144,
} as const;
