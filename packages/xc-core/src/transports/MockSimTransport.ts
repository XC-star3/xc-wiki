import {
  IDENTITY_POSE3,
  type BatteryPayload,
  type ControlCommand,
  type DepthImagePayload,
  type DiagnosticsPayload,
  type JointStatePayload,
  type LaserScanPayload,
  type NavSatFixPayload,
  type OccupancyGridPayload,
  type OdometryPayload,
  type PointCloudPayload,
  type Pose3,
  type RobotProfile,
  type RobotTransport,
  type RobotTransportListener,
  type TelemetryEnvelope,
  type TelemetryKind,
  type TelemetryPayload,
  type TelemetryTransport,
  type TelemetryTransportListener,
  type TfPayload,
} from '../contracts.js';
import { ReferenceGateway } from '../control/ReferenceGateway.js';

export const QUADRUPED_JOINT_NAMES: readonly string[] = [
  'fl_hip_joint',
  'fl_thigh_joint',
  'fl_calf_joint',
  'fr_hip_joint',
  'fr_thigh_joint',
  'fr_calf_joint',
  'rl_hip_joint',
  'rl_thigh_joint',
  'rl_calf_joint',
  'rr_hip_joint',
  'rr_thigh_joint',
  'rr_calf_joint',
];

export const ARM_6DOF_JOINT_NAMES: readonly string[] = [
  'joint_1',
  'joint_2',
  'joint_3',
  'joint_4',
  'joint_5',
  'joint_6',
];

const SHENZHEN_ORIGIN_LAT = 22.5431;
const SHENZHEN_ORIGIN_LON = 114.0579;
const SHENZHEN_ORIGIN_ALT = 18.5;
const METERS_PER_DEG_LAT = 111_132.92;

function yawToQuat(yaw: number): { qx: number; qy: number; qz: number; qw: number } {
  return {
    qx: 0,
    qy: 0,
    qz: Math.sin(yaw * 0.5),
    qw: Math.cos(yaw * 0.5),
  };
}

export interface MockSimTransportOptions {
  clock?: () => number;
  tickRateHz?: number;
  pointCount?: number;
  autoStartTimer?: boolean;
}

/**
 * Full-stack local simulation transport implementing both `RobotTransport`
 * (backed by `ReferenceGateway`) and `TelemetryTransport` (emitting 20 Hz
 * Odometry, Battery, Diagnostics, 12-DOF Quadruped / 6-DOF Arm JointState,
 * TF tree, 128x128 OccupancyGrid, 6000+ animated PointCloud2 with intensity,
 * 360° LaserScan, 64x48 DepthImage, and RTK NavSatFix near 22.5431°N, 114.0579°E).
 */
export class MockSimTransport implements RobotTransport, TelemetryTransport {
  private readonly clock: () => number;
  private readonly tickRateHz: number;
  private readonly pointCount: number;
  private readonly autoStartTimer: boolean;

  private profile: RobotProfile;
  public readonly gateway: ReferenceGateway;

  private robotListener: RobotTransportListener | null = null;
  private telemetryListener: TelemetryTransportListener | null = null;

  private _controlConnected = false;
  private _telemetryConnected = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  private seq = 0;
  private simTimeSec = 0;
  private lastStepAtMs = 0;
  private lastTelemetryAtMs = 0;
  private tickCounter = 0;

  private posX = 0;
  private posY = 0;
  private yaw = 0;
  private batteryPct = 0.94;
  private cachedMap: OccupancyGridPayload | null = null;

  constructor(profile: RobotProfile, options: MockSimTransportOptions = {}) {
    this.profile = profile;
    this.clock = options.clock ?? (() => Date.now());
    this.tickRateHz = options.tickRateHz ?? 20;
    this.pointCount = Math.max(6000, options.pointCount ?? 6400);
    this.autoStartTimer = options.autoStartTimer ?? true;

    const robotId =
      profile.controlLink === 'LCM_UDP' ? profile.lcm.robotId : profile.workbench.robotId;

    this.gateway = new ReferenceGateway({
      robotId,
      clock: this.clock,
      actions: {
        stand: (task) => {
          task.state = 'succeeded';
          task.progress = 1;
          task.detail = '四足已站立';
        },
        sit: (task) => {
          task.state = 'succeeded';
          task.progress = 1;
          task.detail = '四足已趴下';
        },
        gait_next: (task) => {
          task.state = 'succeeded';
          task.progress = 1;
          task.detail = '步态已切换';
        },
        home: (task) => {
          this.posX = 0;
          this.posY = 0;
          this.yaw = 0;
          task.state = 'succeeded';
          task.progress = 1;
          task.detail = '已回零位';
        },
        gripper_open: (task) => {
          task.state = 'succeeded';
          task.progress = 1;
          task.detail = '夹爪已张开';
        },
        gripper_close: (task) => {
          task.state = 'succeeded';
          task.progress = 1;
          task.detail = '夹爪已闭合';
        },
        navigate: (task) => {
          task.state = 'running';
          task.progress = 0.5;
          task.detail = '导航执行中';
        },
      },
    });
  }

  get isConnected(): boolean {
    return this._controlConnected || this._telemetryConnected;
  }

  setListener(listener: RobotTransportListener | TelemetryTransportListener | null): void {
    if (listener === null) {
      this.robotListener = null;
      this.telemetryListener = null;
      return;
    }
    if ('onStatus' in listener) {
      this.robotListener = listener;
    } else {
      this.telemetryListener = listener;
    }
  }

  setControlListener(listener: RobotTransportListener | null): void {
    this.robotListener = listener;
  }

  setTelemetryListener(listener: TelemetryTransportListener | null): void {
    this.telemetryListener = listener;
  }

  isFresh(nowMs: number = this.clock()): boolean {
    return this._telemetryConnected && this.lastTelemetryAtMs > 0 && nowMs - this.lastTelemetryAtMs <= 2000;
  }

  connect(profileOrToken?: RobotProfile | string): void {
    if (profileOrToken && typeof profileOrToken === 'object') {
      this.profile = profileOrToken;
      this._telemetryConnected = true;
      this.telemetryListener?.onConnectionChanged(true, 'MockSim 遥测已启动 (20 Hz)');
    } else {
      this._controlConnected = true;
      this.robotListener?.onStateChanged('CONNECTED', 'MockSim 网关已连接');
      this.robotListener?.onStatus(this.gateway.status(), this.clock());
    }
    this.lastStepAtMs = this.clock();
    this.ensureTimer();
    this.step();
  }

  disconnect(): void {
    this._controlConnected = false;
    this._telemetryConnected = false;
    this.stopTimer();
    this.robotListener?.onStateChanged('DISCONNECTED', 'MockSim 控制已断开');
    this.telemetryListener?.onConnectionChanged(false, 'MockSim 遥测已断开');
  }

  close(): void {
    this.disconnect();
    this.robotListener = null;
    this.telemetryListener = null;
  }

  send(command: ControlCommand): boolean {
    if (!this._controlConnected) return false;
    this.gateway.command(command);
    this.robotListener?.onStatus(this.gateway.status(), this.clock());
    return true;
  }

  private ensureTimer(): void {
    if (!this.autoStartTimer || this.timer !== null) return;
    const intervalMs = Math.max(10, Math.round(1000 / this.tickRateHz));
    this.timer = setInterval(() => {
      this.step();
    }, intervalMs);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Advances physics & emits status + telemetry frames. Public for deterministic tests. */
  step(): void {
    const now = this.clock();
    const dtSec = this.lastStepAtMs > 0 ? Math.min(0.2, Math.max(0.001, (now - this.lastStepAtMs) / 1000)) : 1 / this.tickRateHz;
    this.lastStepAtMs = now;
    this.simTimeSec += dtSec;
    this.tickCounter += 1;

    const status = this.gateway.status();
    if (this._controlConnected) {
      this.robotListener?.onStatus(status, now);
    }

    const [vx, vy, , , , wz] = this.gateway.armed ? this.gateway.lastOutput : [0, 0, 0, 0, 0, 0];
    this.yaw += wz * dtSec;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    this.posX += (vx * cosY - vy * sinY) * dtSec;
    this.posY += (vx * sinY + vy * cosY) * dtSec;

    this.batteryPct = Math.max(0.15, this.batteryPct - dtSec * 0.0002);

    if (!this._telemetryConnected || !this.telemetryListener) return;
    this.lastTelemetryAtMs = now;

    // 20 Hz high-rate streams: Odometry, TF, JointState, Battery, Diagnostics
    this.emitTelemetry('odom', this.profile.workbench.odometryTopic, 'odom', this.buildOdometry(vx, vy, wz), now);
    this.emitTelemetry('tf', this.profile.workbench.tfTopic, 'map', this.buildTf(), now);
    this.emitTelemetry('joints', this.profile.workbench.jointsTopic, 'base_link', this.buildJointState(), now);
    this.emitTelemetry('battery', this.profile.workbench.batteryTopic, 'base_link', this.buildBattery(vx, vy, wz), now);
    this.emitTelemetry('diagnostics', this.profile.workbench.diagnosticsTopic, 'base_link', this.buildDiagnostics(status.armed, status.emergency), now);

    // 10 Hz perception streams (every 2 ticks at 20 Hz)
    if (this.tickCounter % 2 === 1) {
      this.emitTelemetry('points', this.profile.extensions.pointCloudTopic, 'lidar_link', this.buildPointCloud(), now);
      if (this.profile.extensions.laserScanTopic) {
        this.emitTelemetry('scan', this.profile.extensions.laserScanTopic, 'lidar_link', this.buildLaserScan(), now);
      }
      if (this.profile.extensions.depthImageTopic) {
        this.emitTelemetry('depth', this.profile.extensions.depthImageTopic, 'camera_depth_optical_frame', this.buildDepthImage(), now);
      }
      if (this.profile.extensions.rtkFixTopic) {
        this.emitTelemetry('fix', this.profile.extensions.rtkFixTopic, 'gps_link', this.buildNavSatFix(), now);
      }
    }

    // 2 Hz OccupancyGrid map (or first tick)
    if (this.tickCounter === 1 || this.tickCounter % 10 === 0) {
      this.emitTelemetry('map', this.profile.extensions.mapTopic, 'map', this.buildOccupancyGrid(), now);
    }
  }

  private emitTelemetry(
    kind: TelemetryKind,
    topic: string,
    frameId: string,
    payload: TelemetryPayload,
    nowMs: number,
  ): void {
    if (!this.telemetryListener) return;
    const envelope: TelemetryEnvelope = {
      kind,
      topic,
      source: 'ROS',
      sequence: ++this.seq,
      receivedAtMs: nowMs,
      stampSec: this.simTimeSec,
      frameId,
      payload,
    };
    if (this.telemetryListener.onEnvelope) {
      this.telemetryListener.onEnvelope(envelope);
    } else if (this.telemetryListener.onRawMessage) {
      this.telemetryListener.onRawMessage({
        kind,
        topic,
        source: 'ROS',
        encoding: 'typed',
        stampSec: this.simTimeSec,
        frameId,
        payload,
      });
    }
  }

  private buildOdometry(vx: number, vy: number, wz: number): OdometryPayload {
    const q = yawToQuat(this.yaw);
    return {
      type: 'odom',
      childFrameId: 'base_link',
      pose: {
        x: this.posX,
        y: this.posY,
        z: 0.32,
        ...q,
      },
      linearX: vx,
      linearY: vy,
      angularZ: wz,
    };
  }

  private buildTf(): TfPayload {
    const q = yawToQuat(this.yaw);
    const odomToBase: Pose3 = { x: this.posX, y: this.posY, z: 0.32, ...q };
    const baseToLidar: Pose3 = { x: 0.21, y: 0, z: 0.14, qx: 0, qy: 0, qz: 0, qw: 1 };
    return {
      type: 'tf',
      isStatic: false,
      transforms: [
        { parent: 'map', child: 'odom', pose: IDENTITY_POSE3, stampSec: this.simTimeSec, isStatic: false },
        { parent: 'odom', child: 'base_link', pose: odomToBase, stampSec: this.simTimeSec, isStatic: false },
        { parent: 'base_link', child: 'lidar_link', pose: baseToLidar, stampSec: this.simTimeSec, isStatic: false },
      ],
    };
  }

  private buildJointState(): JointStatePayload {
    const t = this.simTimeSec;
    const speedMag = Math.hypot(this.gateway.lastOutput[0], this.gateway.lastOutput[1], this.gateway.lastOutput[5]);
    const gaitAmp = this.gateway.armed ? Math.min(0.45, 0.12 + speedMag * 0.35) : 0.04;

    if (this.profile.type === 'ARM') {
      const names = [...ARM_6DOF_JOINT_NAMES];
      const positions = new Float64Array([
        0.5 * Math.sin(t * 0.7),
        0.35 * Math.sin(t * 0.9 + 0.5),
        -0.45 * Math.cos(t * 0.8),
        0.4 * Math.sin(t * 1.1),
        0.3 * Math.cos(t * 1.3),
        t * 0.6,
      ]);
      const velocities = new Float64Array(6).fill(0.15);
      const efforts = new Float64Array(6).fill(1.2);
      return { type: 'joints', names, positions, velocities, efforts };
    }

    const names = [...QUADRUPED_JOINT_NAMES];
    const positions = new Float64Array(12);
    const velocities = new Float64Array(12);
    const efforts = new Float64Array(12);
    const phases = [0, Math.PI, Math.PI, 0]; // trot diagonal pairs (FL, FR, RL, RR)

    for (let leg = 0; leg < 4; leg++) {
      const phase = t * 5.0 + phases[leg]!;
      const hip = 0.05 * Math.sin(phase * 0.5);
      const thigh = 0.45 + gaitAmp * Math.sin(phase);
      const calf = -0.9 - gaitAmp * 1.2 * Math.max(0, Math.cos(phase));
      positions[leg * 3] = hip;
      positions[leg * 3 + 1] = thigh;
      positions[leg * 3 + 2] = calf;
      velocities[leg * 3 + 1] = gaitAmp * 5.0 * Math.cos(phase);
      efforts[leg * 3 + 1] = 12.0 + 3.0 * Math.abs(Math.sin(phase));
    }

    return { type: 'joints', names, positions, velocities, efforts };
  }

  private buildBattery(vx: number, vy: number, wz: number): BatteryPayload {
    const load = Math.hypot(vx, vy, wz);
    return {
      type: 'battery',
      voltage: 47.6 - load * 0.45,
      current: 3.2 + load * 6.5,
      percentage: this.batteryPct,
      temperature: 34.5 + load * 2.1,
    };
  }

  private buildDiagnostics(armed: boolean, emergency: boolean): DiagnosticsPayload {
    return {
      type: 'diagnostics',
      entries: [
        {
          name: 'xc_gateway/safety',
          level: emergency ? 1 : 0,
          message: emergency ? `LATCHED (${this.gateway.reason})` : armed ? 'ARMED OK' : 'DISARMED READY',
        },
        {
          name: 'xc_lidar/mid360',
          level: 0,
          message: `${this.pointCount} pts @ 10 Hz`,
        },
        {
          name: 'xc_rtk/ublox',
          level: 0,
          message: 'RTK_FIXED H=0.014m',
        },
      ],
    };
  }

  private buildOccupancyGrid(): OccupancyGridPayload {
    if (this.cachedMap) return this.cachedMap;
    const width = 128;
    const height = 128;
    const cells = new Int8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        const pillar1 = (x - 42) ** 2 + (y - 50) ** 2 < 25;
        const pillar2 = (x - 86) ** 2 + (y - 78) ** 2 < 36;
        const corridorWall = y === 96 && x > 24 && x < 104;
        if (border || pillar1 || pillar2 || corridorWall) {
          cells[idx] = 100;
        } else if (x < 4 || y < 4) {
          cells[idx] = -1;
        } else {
          cells[idx] = 0;
        }
      }
    }
    this.cachedMap = {
      type: 'map',
      width,
      height,
      resolution: 0.1,
      origin: { x: -6.4, y: -6.4, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
      cells,
    };
    return this.cachedMap;
  }

  private buildPointCloud(): PointCloudPayload {
    const count = this.pointCount;
    const points = new Float32Array(count * 3);
    const intensities = new Float32Array(count);
    const t = this.simTimeSec;

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    const rings = 16;
    const perRing = Math.ceil(count / rings);

    for (let i = 0; i < count; i++) {
      const ring = Math.floor(i / perRing);
      const azIdx = i % perRing;
      const theta = (azIdx / perRing) * Math.PI * 2 + t * 0.25;
      const elev = -0.22 + (ring / (rings - 1)) * 0.55;

      // Synthetic room + pillars + undulating ground surface
      const obstacleWave = 1.6 * Math.sin(theta * 3 + t * 0.8) + 0.9 * Math.cos(theta * 5 - t * 0.4);
      const radius = ring < 5 ? 1.8 + ring * 0.9 : 5.2 + obstacleWave;
      const x = Math.cos(theta) * Math.cos(elev) * radius;
      const y = Math.sin(theta) * Math.cos(elev) * radius;
      const z = Math.sin(elev) * radius + 0.15 * Math.sin(radius * 0.7 - t * 1.5);

      points[i * 3] = x;
      points[i * 3 + 1] = y;
      points[i * 3 + 2] = z;
      intensities[i] = Math.min(255, Math.max(10, 60 + (z + 1.5) * 65 + (ring % 4) * 18));

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    return {
      type: 'points',
      points,
      intensities,
      sourcePointCount: count,
      sampledPointCount: count,
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
    };
  }

  private buildLaserScan(): LaserScanPayload {
    const rangeCount = 360;
    const points = new Float32Array(rangeCount * 3);
    const t = this.simTimeSec;
    for (let i = 0; i < rangeCount; i++) {
      const angle = -Math.PI + (i / rangeCount) * Math.PI * 2;
      const r = 3.8 + 1.1 * Math.sin(angle * 4 + t * 0.7) + 0.4 * Math.cos(angle * 7);
      points[i * 3] = Math.cos(angle) * r;
      points[i * 3 + 1] = Math.sin(angle) * r;
      points[i * 3 + 2] = 0;
    }
    return {
      type: 'scan',
      points,
      rangeCount,
    };
  }

  private buildDepthImage(): DepthImagePayload {
    const width = 64;
    const height = 48;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const t = this.simTimeSec;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const u = x / width;
        const v = y / height;
        const blob = Math.exp(-((u - 0.5 - 0.15 * Math.sin(t)) ** 2 + (v - 0.45) ** 2) * 18);
        const depthNorm = Math.min(1, Math.max(0, 0.25 + 0.5 * v + 0.35 * blob));
        rgba[idx] = Math.round(255 * depthNorm);
        rgba[idx + 1] = Math.round(255 * (1 - Math.abs(depthNorm - 0.5) * 1.6));
        rgba[idx + 2] = Math.round(255 * (1 - depthNorm));
        rgba[idx + 3] = 255;
      }
    }
    return {
      type: 'depth',
      width,
      height,
      rgba,
      minMeters: 0.4,
      maxMeters: 6.5,
    };
  }

  private buildNavSatFix(): NavSatFixPayload {
    const cosOrigin = Math.cos((SHENZHEN_ORIGIN_LAT * Math.PI) / 180);
    const lat = SHENZHEN_ORIGIN_LAT + this.posY / METERS_PER_DEG_LAT;
    const lon = SHENZHEN_ORIGIN_LON + this.posX / (METERS_PER_DEG_LAT * cosOrigin);
    return {
      type: 'fix',
      status: 2, // STATUS_GBAS_FIX / RTK Fixed
      serviceBitmask: 15,
      latitude: lat,
      longitude: lon,
      altitude: SHENZHEN_ORIGIN_ALT + 0.05 * Math.sin(this.simTimeSec),
      horizontalAccuracyM: 0.015,
      verticalAccuracyM: 0.025,
      covarianceType: 2,
    };
  }
}
