import { CdrReader, CdrWriter, EncapsulationKind } from '@foxglove/cdr';
import {
  TELEMETRY_LIMITS,
  type BatteryPayload,
  type DepthImagePayload,
  type DiagnosticItem,
  type DiagnosticsPayload,
  type JointStatePayload,
  type LaserScanPayload,
  type NavSatFixPayload,
  type OccupancyGridPayload,
  type OdometryPayload,
  type PointCloudPayload,
  type Pose3,
  type TelemetryEnvelope,
  type TelemetryKind,
  type TelemetryPayload,
  type TelemetrySourceKind,
  type TfPayload,
  type Transform3Sample,
} from '../contracts.js';

const UINT8_TYPE = 2;
const UINT16_TYPE = 4;
const FLOAT32_TYPE = 7;
const FLOAT64_TYPE = 8;

const MAX_FIELDS = 64;
const MAX_DIAG_ENTRIES = 64;
const MAX_JOINTS = 256;
const MAX_TF_ENTRIES = 256;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function normalizeFrameId(raw: string): string {
  return raw.replace(/^\/+/, '');
}

function normalizePose3(p: Pose3): Pose3 {
  const norm = Math.hypot(p.qx, p.qy, p.qz, p.qw);
  if (norm > 1e-12 && Number.isFinite(norm)) {
    return {
      x: p.x,
      y: p.y,
      z: p.z,
      qx: p.qx / norm,
      qy: p.qy / norm,
      qz: p.qz / norm,
      qw: p.qw / norm,
    };
  }
  return { x: p.x, y: p.y, z: p.z, qx: 0, qy: 0, qz: 0, qw: 1 };
}

function readBoundedString(reader: CdrReader, maxBytes = 65_536): string {
  const len = reader.uint32();
  if (len > maxBytes) {
    throw new Error(`CDR string length ${len} exceeds limit ${maxBytes}`);
  }
  if (len <= 1) {
    if (len === 1) reader.uint8();
    return '';
  }
  const bytes = reader.uint8Array(len);
  const end = bytes[len - 1] === 0 ? len - 1 : len;
  return textDecoder.decode(bytes.subarray(0, end));
}

function writeUtf8String(writer: CdrWriter, value: string): void {
  const utf8 = textEncoder.encode(value);
  writer.uint32(utf8.length + 1);
  if (utf8.length > 0) {
    writer.uint8Array(utf8, false);
  }
  writer.uint8(0);
}

function readTime(reader: CdrReader): number {
  const sec = reader.int32();
  const nsec = reader.uint32();
  const stamp = sec + nsec / 1e9;
  if (!Number.isFinite(stamp) || stamp < 0) {
    throw new Error(`Invalid CDR timestamp: ${sec}.${nsec}`);
  }
  return stamp;
}

function writeTime(writer: CdrWriter, stampSec: number): void {
  const clamped = Number.isFinite(stampSec) && stampSec >= 0 ? stampSec : 0;
  const sec = Math.floor(clamped);
  const nsec = Math.min(999_999_999, Math.max(0, Math.round((clamped - sec) * 1e9)));
  writer.int32(sec);
  writer.uint32(nsec);
}

function readHeader(reader: CdrReader): { stampSec: number; frameId: string } {
  const stampSec = readTime(reader);
  const frameId = normalizeFrameId(readBoundedString(reader, 256));
  return { stampSec, frameId };
}

function writeHeader(writer: CdrWriter, stampSec: number, frameId: string): void {
  writeTime(writer, stampSec);
  writeUtf8String(writer, frameId);
}

function readPose3(reader: CdrReader): Pose3 {
  const x = reader.float64();
  const y = reader.float64();
  const z = reader.float64();
  const qx = reader.float64();
  const qy = reader.float64();
  const qz = reader.float64();
  const qw = reader.float64();
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    !Number.isFinite(qx) ||
    !Number.isFinite(qy) ||
    !Number.isFinite(qz) ||
    !Number.isFinite(qw)
  ) {
    throw new Error('CDR Pose3 contains non-finite value');
  }
  return normalizePose3({ x, y, z, qx, qy, qz, qw });
}

function writePose3(writer: CdrWriter, pose: Pose3): void {
  writer.float64(pose.x);
  writer.float64(pose.y);
  writer.float64(pose.z);
  writer.float64(pose.qx);
  writer.float64(pose.qy);
  writer.float64(pose.qz);
  writer.float64(pose.qw);
}

function extractNavSatAccuracy(
  covType: number,
  cov: Float64Array,
): { horizontalAccuracyM: number | null; verticalAccuracyM: number | null } {
  if (covType === 0 || cov.length < 9) {
    return { horizontalAccuracyM: null, verticalAccuracyM: null };
  }
  const vx = cov[0] ?? 0;
  const vy = cov[4] ?? 0;
  const vz = cov[8] ?? 0;
  const hAcc = vx > 0 || vy > 0 ? Math.sqrt(Math.max(0, vx) + Math.max(0, vy)) : null;
  const vAcc = vz > 0 ? Math.sqrt(vz) : null;
  return {
    horizontalAccuracyM: hAcc !== null && Number.isFinite(hAcc) ? hAcc : null,
    verticalAccuracyM: vAcc !== null && Number.isFinite(vAcc) ? vAcc : null,
  };
}

function depthValueToRgba(t: number): [number, number, number] {
  // Smooth blue -> cyan -> yellow -> red thermal/turbo ramp
  const clamped = Math.min(1, Math.max(0, t));
  const r = Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * clamped - 3))));
  const g = Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * clamped - 2))));
  const b = Math.round(255 * Math.min(1, Math.max(0, 1.5 - Math.abs(4 * clamped - 1))));
  return [r, g, b];
}

function rasterizeDepthImage(
  width: number,
  height: number,
  step: number,
  encoding: string,
  bytes: Uint8Array,
  isBigEndian: boolean,
): DepthImagePayload {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = !isBigEndian;
  const meters = new Float32Array(width * height);
  let minMeters = Number.POSITIVE_INFINITY;
  let maxMeters = 0;

  for (let y = 0; y < height; y++) {
    const rowBase = y * step;
    for (let x = 0; x < width; x++) {
      let d = 0;
      if (encoding === '16UC1') {
        d = view.getUint16(rowBase + x * 2, littleEndian) / 1000;
      } else {
        d = view.getFloat32(rowBase + x * 4, littleEndian);
      }
      const idx = y * width + x;
      if (Number.isFinite(d) && d > 0) {
        meters[idx] = d;
        if (d < minMeters) minMeters = d;
        if (d > maxMeters) maxMeters = d;
      } else {
        meters[idx] = Number.NaN;
      }
    }
  }

  if (!Number.isFinite(minMeters) || maxMeters <= minMeters) {
    minMeters = 0;
    maxMeters = Math.max(1, maxMeters);
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const span = Math.max(1e-4, maxMeters - minMeters);
  for (let i = 0; i < width * height; i++) {
    const d = meters[i]!;
    const out = i * 4;
    if (!Number.isFinite(d)) {
      rgba[out] = 0;
      rgba[out + 1] = 0;
      rgba[out + 2] = 0;
      rgba[out + 3] = 255;
    } else {
      const t = (d - minMeters) / span;
      const [r, g, b] = depthValueToRgba(1 - t);
      rgba[out] = r;
      rgba[out + 1] = g;
      rgba[out + 2] = b;
      rgba[out + 3] = 255;
    }
  }

  return {
    type: 'depth',
    width,
    height,
    rgba,
    minMeters,
    maxMeters,
  };
}

interface FieldSpec {
  offset: number;
  datatype: number;
  byteSize: number;
}

function readPointField(
  view: DataView,
  offset: number,
  datatype: number,
  littleEndian: boolean,
): number {
  switch (datatype) {
    case UINT8_TYPE:
      return view.getUint8(offset);
    case UINT16_TYPE:
      return view.getUint16(offset, littleEndian);
    case FLOAT32_TYPE:
      return view.getFloat32(offset, littleEndian);
    case FLOAT64_TYPE:
      return view.getFloat64(offset, littleEndian);
    default:
      return Number.NaN;
  }
}

function decodePointCloud2(reader: CdrReader, maxPointSamples: number): PointCloudPayload {
  const height = reader.uint32();
  const width = reader.uint32();
  if (height < 1) throw new Error('Invalid PointCloud2 height');

  const fieldCount = reader.sequenceLength();
  if (fieldCount > MAX_FIELDS) throw new Error('PointCloud2 fields exceed limit');

  let fx: FieldSpec | null = null;
  let fy: FieldSpec | null = null;
  let fz: FieldSpec | null = null;
  let fi: FieldSpec | null = null;

  for (let i = 0; i < fieldCount; i++) {
    const name = readBoundedString(reader, 64);
    const offset = reader.uint32();
    const datatype = reader.uint8();
    const count = reader.uint32();
    if (count < 1) throw new Error('PointField count must be >= 1');
    const byteSize =
      datatype === UINT8_TYPE
        ? 1
        : datatype === UINT16_TYPE
          ? 2
          : datatype === FLOAT32_TYPE
            ? 4
            : datatype === FLOAT64_TYPE
              ? 8
              : 0;
    if (name === 'x') fx = { offset, datatype, byteSize };
    else if (name === 'y') fy = { offset, datatype, byteSize };
    else if (name === 'z') fz = { offset, datatype, byteSize };
    else if (name === 'intensity' && byteSize > 0) fi = { offset, datatype, byteSize };
  }

  const isBigEndian = reader.uint8() !== 0;
  const pointStep = reader.uint32();
  const rowStep = reader.uint32();
  if (pointStep < 1 || rowStep < width * pointStep) {
    throw new Error('Invalid PointCloud2 step');
  }
  if (!fx || !fy || !fz) {
    throw new Error('PointCloud2 missing x/y/z fields');
  }
  if (
    (fx.datatype !== FLOAT32_TYPE && fx.datatype !== FLOAT64_TYPE) ||
    (fy.datatype !== FLOAT32_TYPE && fy.datatype !== FLOAT64_TYPE) ||
    (fz.datatype !== FLOAT32_TYPE && fz.datatype !== FLOAT64_TYPE)
  ) {
    throw new Error('PointCloud2 x/y/z must be FLOAT32 or FLOAT64');
  }
  if (
    fx.offset + fx.byteSize > pointStep ||
    fy.offset + fy.byteSize > pointStep ||
    fz.offset + fz.byteSize > pointStep
  ) {
    throw new Error('PointCloud2 field offsets exceed point_step');
  }
  const validIntensity = fi && fi.offset + fi.byteSize <= pointStep ? fi : null;

  const expectedBytes = rowStep * height;
  if (expectedBytes > TELEMETRY_LIMITS.MAX_POINT_CLOUD_BYTES) {
    throw new Error('PointCloud2 payload exceeds MAX_POINT_CLOUD_BYTES');
  }
  const dataLen = reader.sequenceLength();
  if (dataLen !== expectedBytes) {
    throw new Error(`PointCloud2 byte length mismatch: ${dataLen} !== ${expectedBytes}`);
  }
  const raw = reader.uint8Array(dataLen);

  const sourcePointCount = width * height;
  if (sourcePointCount === 0) {
    return {
      type: 'points',
      points: new Float32Array(0),
      intensities: null,
      sourcePointCount: 0,
      sampledPointCount: 0,
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      minZ: 0,
      maxZ: 0,
    };
  }

  const limit = Math.min(TELEMETRY_LIMITS.MAX_POINT_SAMPLES, Math.max(1, maxPointSamples));
  const selected = Math.min(sourcePointCount, limit);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const littleEndian = !isBigEndian;

  const outPoints = new Float32Array(selected * 3);
  const outIntensities = validIntensity ? new Float32Array(selected) : null;

  let pIdx = 0;
  let iIdx = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let s = 0; s < selected; s++) {
    const pt =
      selected === sourcePointCount
        ? s
        : selected === 1
          ? 0
          : Math.floor((s * (sourcePointCount - 1)) / (selected - 1));
    const row = Math.floor(pt / width);
    const col = pt % width;
    const base = row * rowStep + col * pointStep;

    const x = readPointField(view, base + fx.offset, fx.datatype, littleEndian);
    const y = readPointField(view, base + fy.offset, fy.datatype, littleEndian);
    const z = readPointField(view, base + fz.offset, fz.datatype, littleEndian);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    outPoints[pIdx++] = x;
    outPoints[pIdx++] = y;
    outPoints[pIdx++] = z;
    if (outIntensities && validIntensity) {
      const iv = readPointField(view, base + validIntensity.offset, validIntensity.datatype, littleEndian);
      outIntensities[iIdx++] = Number.isFinite(iv) ? iv : 0;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  if (pIdx === 0) {
    return {
      type: 'points',
      points: new Float32Array(0),
      intensities: null,
      sourcePointCount,
      sampledPointCount: 0,
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      minZ: 0,
      maxZ: 0,
    };
  }

  return {
    type: 'points',
    points: outPoints.subarray(0, pIdx),
    intensities: outIntensities ? outIntensities.subarray(0, iIdx) : null,
    sourcePointCount,
    sampledPointCount: pIdx / 3,
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
  };
}

export function schemaNameForTelemetryKind(kind: TelemetryKind): string {
  switch (kind) {
    case 'map':
      return 'nav_msgs/msg/OccupancyGrid';
    case 'points':
      return 'sensor_msgs/msg/PointCloud2';
    case 'scan':
      return 'sensor_msgs/msg/LaserScan';
    case 'depth':
      return 'sensor_msgs/msg/Image';
    case 'fix':
      return 'sensor_msgs/msg/NavSatFix';
    case 'battery':
      return 'sensor_msgs/msg/BatteryState';
    case 'odom':
      return 'nav_msgs/msg/Odometry';
    case 'diagnostics':
      return 'diagnostic_msgs/msg/DiagnosticArray';
    case 'joints':
      return 'sensor_msgs/msg/JointState';
    case 'tf':
    case 'tf_static':
      return 'tf2_msgs/msg/TFMessage';
  }
}

export function telemetryKindForSchemaName(schemaName: string, topic = ''): TelemetryKind | null {
  switch (schemaName) {
    case 'nav_msgs/msg/OccupancyGrid':
    case 'nav_msgs/OccupancyGrid':
      return 'map';
    case 'sensor_msgs/msg/PointCloud2':
    case 'sensor_msgs/PointCloud2':
      return 'points';
    case 'sensor_msgs/msg/LaserScan':
    case 'sensor_msgs/LaserScan':
      return 'scan';
    case 'sensor_msgs/msg/Image':
    case 'sensor_msgs/Image':
      return 'depth';
    case 'sensor_msgs/msg/NavSatFix':
    case 'sensor_msgs/NavSatFix':
      return 'fix';
    case 'sensor_msgs/msg/BatteryState':
    case 'sensor_msgs/BatteryState':
      return 'battery';
    case 'nav_msgs/msg/Odometry':
    case 'nav_msgs/Odometry':
      return 'odom';
    case 'diagnostic_msgs/msg/DiagnosticArray':
    case 'diagnostic_msgs/DiagnosticArray':
      return 'diagnostics';
    case 'sensor_msgs/msg/JointState':
    case 'sensor_msgs/JointState':
      return 'joints';
    case 'tf2_msgs/msg/TFMessage':
    case 'tf2_msgs/TFMessage':
      return topic.includes('static') ? 'tf_static' : 'tf';
    default:
      return null;
  }
}

export interface DecodeCdrOptions {
  kind: TelemetryKind;
  topic: string;
  cdrBytes: Uint8Array;
  source?: TelemetrySourceKind;
  maxPointSamples?: number;
  receivedAtMs?: number;
  sequence?: number;
}

export const CdrTelemetryCodec = {
  schemaNameFor: schemaNameForTelemetryKind,
  kindForSchema: telemetryKindForSchemaName,

  decode(opts: DecodeCdrOptions): TelemetryEnvelope {
    const reader = new CdrReader(opts.cdrBytes);
    let frameId = '';
    let stampSec = 0;
    let payload: TelemetryPayload;

    switch (opts.kind) {
      case 'map': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        if (!frameId) throw new Error('CDR OccupancyGrid missing frame_id');
        readTime(reader); // map_load_time
        const resolution = reader.float32();
        if (!Number.isFinite(resolution) || resolution <= 0) {
          throw new Error('CDR OccupancyGrid invalid resolution');
        }
        const width = reader.uint32();
        const height = reader.uint32();
        const cellCount = width * height;
        if (width <= 0 || height <= 0 || cellCount > TELEMETRY_LIMITS.MAX_GRID_CELLS) {
          throw new Error('CDR OccupancyGrid dimensions out of bounds');
        }
        const origin = readPose3(reader);
        const len = reader.sequenceLength();
        if (len !== cellCount) {
          throw new Error('CDR OccupancyGrid cell length mismatch');
        }
        const rawCells = reader.int8Array(len);
        const cells = new Int8Array(rawCells);
        for (let i = 0; i < cells.length; i++) {
          const v = cells[i]!;
          if (v < -1 || v > 100) {
            throw new Error(`CDR OccupancyGrid cell out of range [-1..100]: ${v}`);
          }
        }
        const mapPayload: OccupancyGridPayload = {
          type: 'map',
          width,
          height,
          resolution,
          origin,
          cells,
        };
        payload = mapPayload;
        break;
      }

      case 'points': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        if (!frameId) throw new Error('CDR PointCloud2 missing frame_id');
        payload = decodePointCloud2(reader, opts.maxPointSamples ?? 100_000);
        break;
      }

      case 'scan': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        if (!frameId) throw new Error('CDR LaserScan missing frame_id');
        const angleMin = reader.float32();
        reader.float32(); // angle_max
        const angleInc = reader.float32();
        reader.float32(); // time_increment
        reader.float32(); // scan_time
        const rangeMin = reader.float32();
        const rangeMax = reader.float32();
        if (
          !Number.isFinite(angleMin) ||
          !Number.isFinite(angleInc) ||
          angleInc === 0 ||
          !Number.isFinite(rangeMin) ||
          !Number.isFinite(rangeMax) ||
          rangeMax <= rangeMin
        ) {
          throw new Error('CDR LaserScan header bounds invalid');
        }
        const rangeCount = reader.sequenceLength();
        if (rangeCount > TELEMETRY_LIMITS.MAX_SCAN_RANGES) {
          throw new Error('CDR LaserScan ranges exceed limit');
        }
        const ranges = reader.float32Array(rangeCount);
        const stride = Math.max(1, Math.floor(ranges.length / 24_000));
        const points = new Float32Array((Math.floor(ranges.length / stride) + 1) * 3);
        let out = 0;
        for (let i = 0; i < ranges.length; i += stride) {
          const r = ranges[i]!;
          if (!Number.isFinite(r) || r < rangeMin || r > rangeMax) continue;
          const angle = angleMin + i * angleInc;
          points[out++] = Math.cos(angle) * r;
          points[out++] = Math.sin(angle) * r;
          points[out++] = 0;
        }
        const scanPayload: LaserScanPayload = {
          type: 'scan',
          points: points.subarray(0, out),
          rangeCount: ranges.length,
        };
        payload = scanPayload;
        break;
      }

      case 'depth': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        const height = reader.uint32();
        const width = reader.uint32();
        if (width < 1 || width > 4096 || height < 1 || height > 4096 || width * height > 4_194_304) {
          throw new Error('CDR DepthImage dimensions invalid');
        }
        const encoding = readBoundedString(reader, 64);
        if (encoding !== '16UC1' && encoding !== '32FC1') {
          throw new Error(`Unsupported depth encoding: ${encoding}`);
        }
        const isBigEndian = reader.uint8() !== 0;
        const step = reader.uint32();
        const bpp = encoding === '16UC1' ? 2 : 4;
        if (step < width * bpp || step * height > TELEMETRY_LIMITS.MAX_DEPTH_BYTES) {
          throw new Error('CDR DepthImage step invalid');
        }
        const byteCount = reader.sequenceLength();
        if (byteCount !== step * height) {
          throw new Error('CDR DepthImage byte length mismatch');
        }
        const bytes = reader.uint8Array(byteCount);
        payload = rasterizeDepthImage(width, height, step, encoding, bytes, isBigEndian);
        break;
      }

      case 'fix': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        const status = reader.int8();
        const serviceBitmask = reader.uint16();
        const latitude = reader.float64();
        const longitude = reader.float64();
        const altitude = reader.float64();
        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          latitude < -90 ||
          latitude > 90 ||
          longitude < -180 ||
          longitude > 180
        ) {
          throw new Error('CDR NavSatFix invalid lat/lon');
        }
        const cov = reader.float64Array(9);
        const covarianceType = reader.uint8();
        const { horizontalAccuracyM, verticalAccuracyM } = extractNavSatAccuracy(
          covarianceType,
          cov,
        );
        const fixPayload: NavSatFixPayload = {
          type: 'fix',
          status,
          serviceBitmask,
          latitude,
          longitude,
          altitude: Number.isFinite(altitude) ? altitude : 0,
          horizontalAccuracyM,
          verticalAccuracyM,
          covarianceType,
        };
        payload = fixPayload;
        break;
      }

      case 'battery': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        const voltage = reader.float32();
        const temperature = reader.float32();
        const current = reader.float32();
        reader.float32(); // charge
        reader.float32(); // capacity
        reader.float32(); // design_capacity
        const percentage = reader.float32();
        const batteryPayload: BatteryPayload = {
          type: 'battery',
          voltage,
          current,
          percentage,
          temperature,
        };
        payload = batteryPayload;
        break;
      }

      case 'odom': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        if (!frameId) throw new Error('CDR Odometry missing frame_id');
        const childFrameId = normalizeFrameId(readBoundedString(reader, 256));
        if (!childFrameId) throw new Error('CDR Odometry missing child_frame_id');
        const pose = readPose3(reader);
        reader.float64Array(36); // pose covariance
        const lx = reader.float64();
        const ly = reader.float64();
        reader.float64(); // lz
        reader.float64(); // ax
        reader.float64(); // ay
        const az = reader.float64();
        const odomPayload: OdometryPayload = {
          type: 'odom',
          childFrameId,
          pose,
          linearX: Number.isFinite(lx) ? lx : 0,
          linearY: Number.isFinite(ly) ? ly : 0,
          angularZ: Number.isFinite(az) ? az : 0,
        };
        payload = odomPayload;
        break;
      }

      case 'diagnostics': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        const count = reader.sequenceLength();
        if (count > MAX_DIAG_ENTRIES) {
          throw new Error('CDR DiagnosticArray exceeds limit');
        }
        const entries: DiagnosticItem[] = [];
        for (let i = 0; i < count; i++) {
          const rawLevel = reader.uint8();
          const level = (rawLevel <= 3 ? rawLevel : 3) as 0 | 1 | 2 | 3;
          const name = readBoundedString(reader, 512);
          const message = readBoundedString(reader, 2048);
          readBoundedString(reader, 512); // hardware_id
          const kvCount = reader.sequenceLength();
          if (kvCount > 256) throw new Error('Diagnostic kv exceeds limit');
          for (let j = 0; j < kvCount; j++) {
            readBoundedString(reader, 512);
            readBoundedString(reader, 2048);
          }
          entries.push({ name, level, message });
        }
        const diagPayload: DiagnosticsPayload = { type: 'diagnostics', entries };
        payload = diagPayload;
        break;
      }

      case 'joints': {
        const h = readHeader(reader);
        frameId = h.frameId;
        stampSec = h.stampSec;
        const nameCount = reader.sequenceLength();
        if (nameCount > MAX_JOINTS) throw new Error('JointState exceeds limit');
        const names: string[] = [];
        for (let i = 0; i < nameCount; i++) {
          names.push(readBoundedString(reader, 256));
        }
        const posCount = reader.sequenceLength();
        if (posCount !== nameCount) throw new Error('JointState position length mismatch');
        const positions = new Float64Array(reader.float64Array(posCount));
        for (let i = 0; i < positions.length; i++) {
          if (!Number.isFinite(positions[i]!)) {
            throw new Error('JointState contains non-finite position');
          }
        }
        let velocities = new Float64Array(0);
        let efforts = new Float64Array(0);
        if (opts.cdrBytes.byteLength - reader.offset >= 4) {
          const velCount = reader.sequenceLength();
          if (velCount > MAX_JOINTS) throw new Error('JointState velocity exceeds limit');
          velocities = new Float64Array(reader.float64Array(velCount));
        }
        if (opts.cdrBytes.byteLength - reader.offset >= 4) {
          const effCount = reader.sequenceLength();
          if (effCount > MAX_JOINTS) throw new Error('JointState effort exceeds limit');
          efforts = new Float64Array(reader.float64Array(effCount));
        }
        const jointPayload: JointStatePayload = {
          type: 'joints',
          names,
          positions,
          velocities,
          efforts,
        };
        payload = jointPayload;
        break;
      }

      case 'tf':
      case 'tf_static': {
        const isStatic = opts.kind === 'tf_static';
        const count = reader.sequenceLength();
        if (count > MAX_TF_ENTRIES) throw new Error('TFMessage exceeds limit');
        const transforms: Transform3Sample[] = [];
        let maxStamp = 0;
        for (let i = 0; i < count; i++) {
          const h = readHeader(reader);
          const child = normalizeFrameId(readBoundedString(reader, 256));
          if (!h.frameId || !child || h.frameId === child) {
            throw new Error('Invalid TF parent/child frame');
          }
          const pose = readPose3(reader);
          if (h.stampSec > maxStamp) maxStamp = h.stampSec;
          transforms.push({
            parent: h.frameId,
            child,
            pose,
            stampSec: h.stampSec,
            isStatic,
          });
        }
        stampSec = maxStamp;
        const tfPayload: TfPayload = { type: 'tf', transforms, isStatic };
        payload = tfPayload;
        break;
      }
    }

    return {
      kind: opts.kind,
      topic: opts.topic,
      source: opts.source ?? 'FOXGLOVE_WS',
      sequence: opts.sequence ?? 0,
      receivedAtMs: opts.receivedAtMs ?? 0,
      stampSec,
      frameId,
      payload,
    };
  },

  encode(envelope: TelemetryEnvelope): Uint8Array | null {
    const w = new CdrWriter({ kind: EncapsulationKind.CDR_LE, size: 512 });
    const p = envelope.payload;

    switch (p.type) {
      case 'map': {
        writeHeader(w, envelope.stampSec, envelope.frameId || 'map');
        writeTime(w, envelope.stampSec);
        w.float32(p.resolution);
        w.uint32(p.width);
        w.uint32(p.height);
        writePose3(w, p.origin);
        w.int8Array(p.cells, true);
        break;
      }

      case 'points': {
        writeHeader(w, envelope.stampSec, envelope.frameId || 'base_link');
        const count = p.sampledPointCount;
        const hasIntensity = p.intensities !== null && p.intensities.length === count;
        const step = hasIntensity ? 16 : 12;
        w.uint32(1); // height
        w.uint32(count); // width
        w.sequenceLength(hasIntensity ? 4 : 3);
        writePointField(w, 'x', 0, FLOAT32_TYPE, 1);
        writePointField(w, 'y', 4, FLOAT32_TYPE, 1);
        writePointField(w, 'z', 8, FLOAT32_TYPE, 1);
        if (hasIntensity) writePointField(w, 'intensity', 12, FLOAT32_TYPE, 1);
        w.uint8(0); // is_bigendian = false
        w.uint32(step); // point_step
        w.uint32(count * step); // row_step
        const data = new Uint8Array(count * step);
        const view = new DataView(data.buffer);
        for (let i = 0; i < count; i++) {
          const base = i * step;
          view.setFloat32(base, p.points[i * 3]!, true);
          view.setFloat32(base + 4, p.points[i * 3 + 1]!, true);
          view.setFloat32(base + 8, p.points[i * 3 + 2]!, true);
          if (hasIntensity) {
            view.setFloat32(base + 12, p.intensities![i]!, true);
          }
        }
        w.uint8Array(data, true);
        w.uint8(1); // is_dense = true
        break;
      }

      case 'scan': {
        writeHeader(w, envelope.stampSec, envelope.frameId || 'laser');
        const count = Math.floor(p.points.length / 3);
        const angles = new Float32Array(count);
        const ranges = new Float32Array(count);
        let minA = count > 0 ? Number.POSITIVE_INFINITY : -Math.PI;
        let maxA = count > 0 ? Number.NEGATIVE_INFINITY : Math.PI;
        for (let i = 0; i < count; i++) {
          const x = p.points[i * 3]!;
          const y = p.points[i * 3 + 1]!;
          const a = Math.atan2(y, x);
          angles[i] = a;
          ranges[i] = Math.hypot(x, y);
          if (a < minA) minA = a;
          if (a > maxA) maxA = a;
        }
        const inc = count > 1 && maxA !== minA ? (maxA - minA) / (count - 1) : 0.01;
        w.float32(minA);
        w.float32(maxA);
        w.float32(inc);
        w.float32(0);
        w.float32(0);
        w.float32(0.01);
        w.float32(100);
        w.float32Array(ranges, true);
        w.float32Array([], true);
        break;
      }

      case 'depth': {
        // Encode synthetic 16UC1 depth buffer from luminance of RGBA preview
        writeHeader(w, envelope.stampSec, envelope.frameId || 'camera_depth_optical_frame');
        w.uint32(p.height);
        w.uint32(p.width);
        writeUtf8String(w, '16UC1');
        w.uint8(0); // is_bigendian = false
        const step = p.width * 2;
        w.uint32(step);
        const buf = new Uint8Array(step * p.height);
        const view = new DataView(buf.buffer);
        const span = Math.max(0.01, p.maxMeters - p.minMeters);
        for (let i = 0; i < p.width * p.height; i++) {
          const r = p.rgba[i * 4]!;
          const g = p.rgba[i * 4 + 1]!;
          const b = p.rgba[i * 4 + 2]!;
          const norm = (r + g + b) === 0 ? 0 : 0.5;
          const meters = norm === 0 ? 0 : p.minMeters + span * norm;
          view.setUint16(i * 2, Math.min(65535, Math.max(0, Math.round(meters * 1000))), true);
        }
        w.uint8Array(buf, true);
        break;
      }

      case 'fix': {
        writeHeader(w, envelope.stampSec, envelope.frameId || 'gps');
        w.int8(p.status);
        w.uint16(p.serviceBitmask);
        w.float64(p.latitude);
        w.float64(p.longitude);
        w.float64(Number.isFinite(p.altitude) ? p.altitude : 0);
        const cov = new Float64Array(9);
        const hVar = p.horizontalAccuracyM !== null ? (p.horizontalAccuracyM * p.horizontalAccuracyM) / 2 : 0;
        const vVar = p.verticalAccuracyM !== null ? p.verticalAccuracyM * p.verticalAccuracyM : 0;
        cov[0] = hVar;
        cov[4] = hVar;
        cov[8] = vVar;
        w.float64Array(cov, false);
        w.uint8(p.covarianceType);
        break;
      }

      case 'battery': {
        writeHeader(w, envelope.stampSec, envelope.frameId);
        w.float32(p.voltage);
        w.float32(p.temperature);
        w.float32(p.current);
        w.float32(Number.NaN);
        w.float32(Number.NaN);
        w.float32(Number.NaN);
        w.float32(p.percentage);
        w.uint8(0);
        w.uint8(0);
        w.uint8(0);
        w.uint8(1); // present = true
        w.float32Array([], true);
        w.float32Array([], true);
        writeUtf8String(w, '');
        writeUtf8String(w, '');
        break;
      }

      case 'odom': {
        writeHeader(w, envelope.stampSec, envelope.frameId || 'odom');
        writeUtf8String(w, p.childFrameId);
        writePose3(w, p.pose);
        w.float64Array(new Float64Array(36), false);
        w.float64(p.linearX);
        w.float64(p.linearY);
        w.float64(0);
        w.float64(0);
        w.float64(0);
        w.float64(p.angularZ);
        w.float64Array(new Float64Array(36), false);
        break;
      }

      case 'diagnostics': {
        writeHeader(w, envelope.stampSec, envelope.frameId);
        w.sequenceLength(p.entries.length);
        for (const entry of p.entries) {
          w.uint8(entry.level);
          writeUtf8String(w, entry.name);
          writeUtf8String(w, entry.message);
          writeUtf8String(w, '');
          w.sequenceLength(0);
        }
        break;
      }

      case 'joints': {
        writeHeader(w, envelope.stampSec, envelope.frameId);
        w.sequenceLength(p.names.length);
        for (const name of p.names) {
          writeUtf8String(w, name);
        }
        w.float64Array(p.positions, true);
        w.float64Array(p.velocities, true);
        w.float64Array(p.efforts, true);
        break;
      }

      case 'tf': {
        w.sequenceLength(p.transforms.length);
        for (const sample of p.transforms) {
          writeHeader(w, sample.stampSec, sample.parent);
          writeUtf8String(w, sample.child);
          writePose3(w, sample.pose);
        }
        break;
      }

      case 'error':
        return null;
    }

    return new Uint8Array(w.data);
  },

  /** Encodes a raw sensor_msgs/Image 16UC1 or 32FC1 depth frame from millimeter or meter array. */
  encodeDepthImage(opts: {
    stampSec: number;
    frameId: string;
    width: number;
    height: number;
    encoding: '16UC1' | '32FC1';
    values: Uint16Array | Float32Array;
  }): Uint8Array {
    const w = new CdrWriter({ kind: EncapsulationKind.CDR_LE, size: 256 + opts.width * opts.height * 4 });
    writeHeader(w, opts.stampSec, opts.frameId);
    w.uint32(opts.height);
    w.uint32(opts.width);
    writeUtf8String(w, opts.encoding);
    w.uint8(0);
    const bpp = opts.encoding === '16UC1' ? 2 : 4;
    const step = opts.width * bpp;
    w.uint32(step);
    const buf = new Uint8Array(step * opts.height);
    const view = new DataView(buf.buffer);
    const count = Math.min(opts.width * opts.height, opts.values.length);
    for (let i = 0; i < count; i++) {
      if (opts.encoding === '16UC1') {
        view.setUint16(i * 2, opts.values[i]!, true);
      } else {
        view.setFloat32(i * 4, opts.values[i]!, true);
      }
    }
    w.uint8Array(buf, true);
    return new Uint8Array(w.data);
  },
};

function writePointField(
  w: CdrWriter,
  name: string,
  offset: number,
  datatype: number,
  count: number,
): void {
  writeUtf8String(w, name);
  w.uint32(offset);
  w.uint8(datatype);
  w.uint32(count);
}
