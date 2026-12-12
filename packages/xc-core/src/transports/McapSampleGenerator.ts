import { McapWriter, TempBuffer } from '@mcap/core';
import {
  IDENTITY_POSE3,
  type BatteryPayload,
  type DiagnosticsPayload,
  type JointStatePayload,
  type LaserScanPayload,
  type NavSatFixPayload,
  type OccupancyGridPayload,
  type OdometryPayload,
  type PointCloudPayload,
  type TelemetryEnvelope,
  type TelemetryKind,
  type TfPayload,
} from '../contracts.js';
import { CdrTelemetryCodec, schemaNameForTelemetryKind } from './CdrTelemetryCodec.js';
import { ARM_6DOF_JOINT_NAMES, QUADRUPED_JOINT_NAMES } from './MockSimTransport.js';

export interface McapSampleOptions {
  durationSec?: number;
  rateHz?: number;
  chunkSize?: number;
  robotType?: 'QUADRUPED' | 'ARM';
  baseTimeNs?: bigint;
}

const ROS2_SCHEMA_DEFINITIONS: Record<string, string> = {
  'nav_msgs/msg/Odometry':
    'std_msgs/Header header\nstring child_frame_id\ngeometry_msgs/PoseWithCovariance pose\ngeometry_msgs/TwistWithCovariance twist\n',
  'sensor_msgs/msg/BatteryState':
    'std_msgs/Header header\nfloat32 voltage\nfloat32 temperature\nfloat32 current\nfloat32 charge\nfloat32 capacity\nfloat32 design_capacity\nfloat32 percentage\nuint8 power_supply_status\nuint8 power_supply_health\nuint8 power_supply_technology\nbool present\nfloat32[] cell_voltage\nfloat32[] cell_temperature\nstring location\nstring serial_number\n',
  'diagnostic_msgs/msg/DiagnosticArray':
    'std_msgs/Header header\ndiagnostic_msgs/DiagnosticStatus[] status\n',
  'sensor_msgs/msg/JointState':
    'std_msgs/Header header\nstring[] name\nfloat64[] position\nfloat64[] velocity\nfloat64[] effort\n',
  'tf2_msgs/msg/TFMessage': 'geometry_msgs/TransformStamped[] transforms\n',
  'nav_msgs/msg/OccupancyGrid':
    'std_msgs/Header header\nnav_msgs/MapMetaData info\nint8[] data\n',
  'sensor_msgs/msg/PointCloud2':
    'std_msgs/Header header\nuint32 height\nuint32 width\nsensor_msgs/PointField[] fields\nbool is_bigendian\nuint32 point_step\nuint32 row_step\nuint8[] data\nbool is_dense\n',
  'sensor_msgs/msg/LaserScan':
    'std_msgs/Header header\nfloat32 angle_min\nfloat32 angle_max\nfloat32 angle_increment\nfloat32 time_increment\nfloat32 scan_time\nfloat32 range_min\nfloat32 range_max\nfloat32[] ranges\nfloat32[] intensities\n',
  'sensor_msgs/msg/Image':
    'std_msgs/Header header\nuint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data\n',
  'sensor_msgs/msg/NavSatFix':
    'std_msgs/Header header\nsensor_msgs/NavSatStatus status\nfloat64 latitude\nfloat64 longitude\nfloat64 altitude\nfloat64[9] position_covariance\nuint8 position_covariance_type\n',
};

const textEncoder = new TextEncoder();

/**
 * Generates a valid chunked + indexed MCAP buffer containing ROS 2 CDR frames
 * across multiple chunks (for unit tests, offline replay demo, and OSS Range tests).
 */
export async function generateSampleMcap(options: McapSampleOptions = {}): Promise<Uint8Array> {
  const durationSec = options.durationSec ?? 4;
  const rateHz = options.rateHz ?? 10;
  const chunkSize = options.chunkSize ?? 4096;
  const robotType = options.robotType ?? 'QUADRUPED';
  const baseTimeNs = options.baseTimeNs ?? 1_700_000_000_000_000_000n;

  const buffer = new TempBuffer();
  const writer = new McapWriter({
    writable: buffer,
    useChunks: true,
    useChunkIndex: true,
    useMessageIndex: true,
    useStatistics: true,
    useSummaryOffsets: true,
    chunkSize,
  });

  await writer.start({
    profile: 'ros2',
    library: 'xc-robostudio-sample-generator',
  });

  const schemaIds = new Map<string, number>();
  const ensureSchema = async (schemaName: string): Promise<number> => {
    const existing = schemaIds.get(schemaName);
    if (existing !== undefined) return existing;
    const def = ROS2_SCHEMA_DEFINITIONS[schemaName] ?? '';
    const id = await writer.registerSchema({
      name: schemaName,
      encoding: 'ros2msg',
      data: textEncoder.encode(def),
    });
    schemaIds.set(schemaName, id);
    return id;
  };

  const registerChannel = async (topic: string, kind: TelemetryKind): Promise<number> => {
    const schemaName = schemaNameForTelemetryKind(kind);
    const schemaId = await ensureSchema(schemaName);
    return writer.registerChannel({
      schemaId,
      topic,
      messageEncoding: 'cdr',
      metadata: new Map([['offered_qos_profiles', '']]),
    });
  };

  const chOdom = await registerChannel('/odom', 'odom');
  const chBattery = await registerChannel('/battery_state', 'battery');
  const chDiag = await registerChannel('/diagnostics', 'diagnostics');
  const chJoints = await registerChannel('/joint_states', 'joints');
  const chTf = await registerChannel('/tf', 'tf');
  const chMap = await registerChannel('/map', 'map');
  const chPoints = await registerChannel('/points', 'points');
  const chScan = await registerChannel('/scan', 'scan');
  const chDepth = await registerChannel('/depth/image_raw', 'depth');
  const chFix = await registerChannel('/fix', 'fix');

  const totalSteps = Math.max(2, Math.round(durationSec * rateHz));
  const stepNs = BigInt(Math.round(1_000_000_000 / rateHz));
  let seq = 0;

  const writeEnvelope = async (
    channelId: number,
    logTimeNs: bigint,
    envelope: TelemetryEnvelope,
  ): Promise<void> => {
    const cdr = CdrTelemetryCodec.encode(envelope);
    if (!cdr) return;
    await writer.addMessage({
      channelId,
      sequence: ++seq,
      logTime: logTimeNs,
      publishTime: logTimeNs,
      data: cdr,
    });
  };

  // Prebuild static 64x64 map for compact sample MCAP
  const mapWidth = 64;
  const mapHeight = 64;
  const mapCells = new Int8Array(mapWidth * mapHeight);
  for (let y = 0; y < mapHeight; y++) {
    for (let x = 0; x < mapWidth; x++) {
      const border = x === 0 || y === 0 || x === mapWidth - 1 || y === mapHeight - 1;
      mapCells[y * mapWidth + x] = border ? 100 : 0;
    }
  }

  for (let i = 0; i < totalSteps; i++) {
    const tSec = i / rateHz;
    const logTimeNs = baseTimeNs + BigInt(i) * stepNs;
    const yaw = tSec * 0.4;
    const px = Math.cos(yaw) * 1.2;
    const py = Math.sin(yaw) * 1.2;
    const qz = Math.sin(yaw * 0.5);
    const qw = Math.cos(yaw * 0.5);

    const odom: OdometryPayload = {
      type: 'odom',
      childFrameId: 'base_link',
      pose: { x: px, y: py, z: 0.32, qx: 0, qy: 0, qz, qw },
      linearX: 0.5,
      linearY: 0,
      angularZ: 0.4,
    };
    await writeEnvelope(chOdom, logTimeNs, {
      kind: 'odom',
      topic: '/odom',
      source: 'ROS',
      sequence: seq,
      receivedAtMs: 0,
      stampSec: tSec,
      frameId: 'odom',
      payload: odom,
    });

    const tf: TfPayload = {
      type: 'tf',
      isStatic: false,
      transforms: [
        { parent: 'map', child: 'odom', pose: IDENTITY_POSE3, stampSec: tSec, isStatic: false },
        {
          parent: 'odom',
          child: 'base_link',
          pose: { x: px, y: py, z: 0.32, qx: 0, qy: 0, qz, qw },
          stampSec: tSec,
          isStatic: false,
        },
        {
          parent: 'base_link',
          child: 'lidar_link',
          pose: { x: 0.21, y: 0, z: 0.14, qx: 0, qy: 0, qz: 0, qw: 1 },
          stampSec: tSec,
          isStatic: false,
        },
      ],
    };
    await writeEnvelope(chTf, logTimeNs, {
      kind: 'tf',
      topic: '/tf',
      source: 'ROS',
      sequence: seq,
      receivedAtMs: 0,
      stampSec: tSec,
      frameId: 'map',
      payload: tf,
    });

    const jointNames = robotType === 'ARM' ? [...ARM_6DOF_JOINT_NAMES] : [...QUADRUPED_JOINT_NAMES];
    const positions = new Float64Array(jointNames.length);
    for (let j = 0; j < jointNames.length; j++) {
      positions[j] = 0.35 * Math.sin(tSec * 2 + j * 0.5);
    }
    const joints: JointStatePayload = {
      type: 'joints',
      names: jointNames,
      positions,
      velocities: new Float64Array(jointNames.length),
      efforts: new Float64Array(jointNames.length),
    };
    await writeEnvelope(chJoints, logTimeNs, {
      kind: 'joints',
      topic: '/joint_states',
      source: 'ROS',
      sequence: seq,
      receivedAtMs: 0,
      stampSec: tSec,
      frameId: 'base_link',
      payload: joints,
    });

    const battery: BatteryPayload = {
      type: 'battery',
      voltage: 47.4 - tSec * 0.05,
      current: 4.1,
      percentage: 0.92 - tSec * 0.002,
      temperature: 34.2,
    };
    await writeEnvelope(chBattery, logTimeNs, {
      kind: 'battery',
      topic: '/battery_state',
      source: 'ROS',
      sequence: seq,
      receivedAtMs: 0,
      stampSec: tSec,
      frameId: 'base_link',
      payload: battery,
    });

    if (i % 5 === 0) {
      const diag: DiagnosticsPayload = {
        type: 'diagnostics',
        entries: [{ name: 'xc_replay/sim', level: 0, message: `frame=${i}` }],
      };
      await writeEnvelope(chDiag, logTimeNs, {
        kind: 'diagnostics',
        topic: '/diagnostics',
        source: 'ROS',
        sequence: seq,
        receivedAtMs: 0,
        stampSec: tSec,
        frameId: 'base_link',
        payload: diag,
      });

      const fix: NavSatFixPayload = {
        type: 'fix',
        status: 2,
        serviceBitmask: 15,
        latitude: 22.5431 + py / 111_132.92,
        longitude: 114.0579 + px / 102_600,
        altitude: 18.5,
        horizontalAccuracyM: 0.015,
        verticalAccuracyM: 0.025,
        covarianceType: 2,
      };
      await writeEnvelope(chFix, logTimeNs, {
        kind: 'fix',
        topic: '/fix',
        source: 'ROS',
        sequence: seq,
        receivedAtMs: 0,
        stampSec: tSec,
        frameId: 'gps_link',
        payload: fix,
      });
    }

    if (i % 4 === 0) {
      const ptCount = 360;
      const pts = new Float32Array(ptCount * 3);
      const inten = new Float32Array(ptCount);
      for (let p = 0; p < ptCount; p++) {
        const a = (p / ptCount) * Math.PI * 2;
        const r = 3.0 + 0.5 * Math.sin(a * 4 + tSec);
        pts[p * 3] = Math.cos(a) * r;
        pts[p * 3 + 1] = Math.sin(a) * r;
        pts[p * 3 + 2] = 0.2 * Math.sin(a * 3 + tSec);
        inten[p] = 120 + (p % 100);
      }
      const cloud: PointCloudPayload = {
        type: 'points',
        points: pts,
        intensities: inten,
        sourcePointCount: ptCount,
        sampledPointCount: ptCount,
        minX: -3.5,
        maxX: 3.5,
        minY: -3.5,
        maxY: 3.5,
        minZ: -0.2,
        maxZ: 0.2,
      };
      await writeEnvelope(chPoints, logTimeNs, {
        kind: 'points',
        topic: '/points',
        source: 'ROS',
        sequence: seq,
        receivedAtMs: 0,
        stampSec: tSec,
        frameId: 'lidar_link',
        payload: cloud,
      });

      const scan: LaserScanPayload = {
        type: 'scan',
        points: pts.slice(0, 180 * 3),
        rangeCount: 180,
      };
      await writeEnvelope(chScan, logTimeNs, {
        kind: 'scan',
        topic: '/scan',
        source: 'ROS',
        sequence: seq,
        receivedAtMs: 0,
        stampSec: tSec,
        frameId: 'lidar_link',
        payload: scan,
      });
    }

    if (i === 0 || i === Math.floor(totalSteps / 2)) {
      const map: OccupancyGridPayload = {
        type: 'map',
        width: mapWidth,
        height: mapHeight,
        resolution: 0.1,
        origin: { x: -3.2, y: -3.2, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        cells: mapCells,
      };
      await writeEnvelope(chMap, logTimeNs, {
        kind: 'map',
        topic: '/map',
        source: 'ROS',
        sequence: seq,
        receivedAtMs: 0,
        stampSec: tSec,
        frameId: 'map',
        payload: map,
      });

      const depthValues = new Uint16Array(32 * 24).fill(1800);
      const depthCdr = CdrTelemetryCodec.encodeDepthImage({
        stampSec: tSec,
        frameId: 'camera_depth_optical_frame',
        width: 32,
        height: 24,
        encoding: '16UC1',
        values: depthValues,
      });
      await writer.addMessage({
        channelId: chDepth,
        sequence: ++seq,
        logTime: logTimeNs,
        publishTime: logTimeNs,
        data: depthCdr,
      });
    }
  }

  await writer.end();
  return new Uint8Array(buffer.get());
}

export const McapSampleGenerator = {
  generateSampleMcap,
};
