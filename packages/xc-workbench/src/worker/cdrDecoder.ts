import {
  IDENTITY_POSE3,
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
  type RawTelemetryMessage,
  type TelemetryEnvelope,
  type TelemetryErrorPayload,
  type TelemetryKind,
  type TelemetryPayload,
  type TelemetrySourceKind,
  type TfPayload,
  type Transform3Sample,
} from '@xc-wiki/xc-core';

const textDecoder = new TextDecoder('utf-8');

const DATATYPE_INT8 = 1;
const DATATYPE_UINT8 = 2;
const DATATYPE_INT16 = 3;
const DATATYPE_UINT16 = 4;
const DATATYPE_INT32 = 5;
const DATATYPE_UINT32 = 6;
const DATATYPE_FLOAT32 = 7;
const DATATYPE_FLOAT64 = 8;

const MAX_FIELDS = 64;
const MAX_DIAG_ENTRIES = 64;
const MAX_JOINTS = 256;
const MAX_TF_ENTRIES = 256;
const MAX_LASER_OUTPUT_POINTS = 32_000;

export const LOOPBACK_KIND_BY_CODE: readonly TelemetryKind[] = [
  'battery',
  'odom',
  'diagnostics',
  'joints',
  'tf',
  'tf_static',
  'map',
  'points',
  'scan',
  'depth',
  'fix',
] as const;

export const LOOPBACK_CODE_BY_KIND: Record<TelemetryKind, number> = {
  battery: 0,
  odom: 1,
  diagnostics: 2,
  joints: 3,
  tf: 4,
  tf_static: 5,
  map: 6,
  points: 7,
  scan: 8,
  depth: 9,
  fix: 10,
};

export const LOOPBACK_ENCODING_CDR = 0;
export const LOOPBACK_ENCODING_JSON = 1;
export const LOOPBACK_ENCODING_ERROR = 2;

function normalizePose3(p: Pose3): Pose3 {
  const norm = Math.hypot(p.qx, p.qy, p.qz, p.qw);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    return {
      x: p.x,
      y: p.y,
      z: p.z,
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
    };
  }
  const inv = 1 / norm;
  return {
    x: p.x,
    y: p.y,
    z: p.z,
    qx: p.qx * inv,
    qy: p.qy * inv,
    qz: p.qz * inv,
    qw: p.qw * inv,
  };
}

function stripLeadingSlash(value: string): string {
  let i = 0;
  while (i < value.length && value.charCodeAt(i) === 47) {
    i++;
  }
  return i === 0 ? value : value.slice(i);
}

/**
 * Pure-TS OMG CDR / ROS 2 RMW CDR binary reader backed by DataView.
 * Alignment is computed relative to payload origin (offset 4, after the 4-byte encapsulation header).
 */
export class CdrReader {
  readonly littleEndian: boolean;
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private readonly origin = 4;
  private pos = 4;

  constructor(data: Uint8Array) {
    if (data.byteLength < 4) {
      throw new Error(`CDR frame too short: ${data.byteLength} bytes`);
    }
    this.bytes = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const kindLo = data[1]! & 0xff;
    if (kindLo === 0x00 || kindLo === 0x02) {
      this.littleEndian = false;
    } else if (kindLo === 0x01 || kindLo === 0x03) {
      this.littleEndian = true;
    } else {
      throw new Error(`Unsupported CDR encapsulation id: 0x${kindLo.toString(16)}`);
    }
  }

  get remaining(): number {
    return this.bytes.byteLength - this.pos;
  }

  rawBytes(): Uint8Array {
    return this.bytes;
  }

  rawView(): DataView {
    return this.view;
  }

  align(alignment: number): void {
    const mod = (this.pos - this.origin) % alignment;
    if (mod !== 0) {
      const pad = alignment - mod;
      if (pad > this.remaining) {
        throw new Error(`CDR alignment out of bounds (need ${pad}, remaining ${this.remaining})`);
      }
      this.pos += pad;
    }
  }

  readBool(): boolean {
    const v = this.readUint8();
    if (v > 1) {
      throw new Error(`Invalid CDR boolean value: ${v}`);
    }
    return v === 1;
  }

  readInt8(): number {
    if (this.remaining < 1) {
      throw new Error('CDR int8 truncated');
    }
    return this.view.getInt8(this.pos++);
  }

  readUint8(): number {
    if (this.remaining < 1) {
      throw new Error('CDR uint8 truncated');
    }
    return this.view.getUint8(this.pos++);
  }

  readInt16(): number {
    this.align(2);
    if (this.remaining < 2) {
      throw new Error('CDR int16 truncated');
    }
    const v = this.view.getInt16(this.pos, this.littleEndian);
    this.pos += 2;
    return v;
  }

  readUint16(): number {
    this.align(2);
    if (this.remaining < 2) {
      throw new Error('CDR uint16 truncated');
    }
    const v = this.view.getUint16(this.pos, this.littleEndian);
    this.pos += 2;
    return v;
  }

  readInt32(): number {
    this.align(4);
    if (this.remaining < 4) {
      throw new Error('CDR int32 truncated');
    }
    const v = this.view.getInt32(this.pos, this.littleEndian);
    this.pos += 4;
    return v;
  }

  readUint32(): number {
    this.align(4);
    if (this.remaining < 4) {
      throw new Error('CDR uint32 truncated');
    }
    const v = this.view.getUint32(this.pos, this.littleEndian);
    this.pos += 4;
    return v;
  }

  readFloat32(): number {
    this.align(4);
    if (this.remaining < 4) {
      throw new Error('CDR float32 truncated');
    }
    const v = this.view.getFloat32(this.pos, this.littleEndian);
    this.pos += 4;
    return v;
  }

  readFloat64(): number {
    this.align(8);
    if (this.remaining < 8) {
      throw new Error('CDR float64 truncated');
    }
    const v = this.view.getFloat64(this.pos, this.littleEndian);
    this.pos += 8;
    return v;
  }

  readSequenceLength(maxCount: number): number {
    const len = this.readUint32();
    if (len > maxCount) {
      throw new Error(`CDR sequence length ${len} exceeds limit ${maxCount}`);
    }
    return len;
  }

  readString(maxBytes = 65_536): string {
    const len = this.readSequenceLength(maxBytes);
    if (len === 0) return '';
    if (this.remaining < len) {
      throw new Error('CDR string truncated');
    }
    const end = this.bytes[this.pos + len - 1] === 0 ? len - 1 : len;
    const out = textDecoder.decode(this.bytes.subarray(this.pos, this.pos + end));
    this.pos += len;
    return out;
  }

  readByteSlice(maxBytes: number): { offset: number; length: number } {
    const length = this.readSequenceLength(maxBytes);
    if (this.remaining < length) {
      throw new Error('CDR byte sequence truncated');
    }
    const offset = this.pos;
    this.pos += length;
    return { offset, length };
  }

  readInt8Array(maxBytes: number): Int8Array {
    const length = this.readSequenceLength(maxBytes);
    if (this.remaining < length) {
      throw new Error('CDR int8[] truncated');
    }
    const out = new Int8Array(length);
    for (let i = 0; i < length; i++) {
      out[i] = this.view.getInt8(this.pos + i);
    }
    this.pos += length;
    return out;
  }

  readFloat32Array(maxCount: number): Float32Array {
    const len = this.readSequenceLength(maxCount);
    if (len === 0) return new Float32Array(0);
    this.align(4);
    if (this.remaining < len * 4) {
      throw new Error('CDR float32[] truncated');
    }
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = this.view.getFloat32(this.pos + i * 4, this.littleEndian);
    }
    this.pos += len * 4;
    return out;
  }

  readFloat64Array(maxCount: number): Float64Array {
    const len = this.readSequenceLength(maxCount);
    if (len === 0) return new Float64Array(0);
    this.align(8);
    if (this.remaining < len * 8) {
      throw new Error('CDR float64[] truncated');
    }
    const out = new Float64Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = this.view.getFloat64(this.pos + i * 8, this.littleEndian);
    }
    this.pos += len * 8;
    return out;
  }

  readFixedFloat64Array(count: number): Float64Array {
    this.align(8);
    if (this.remaining < count * 8) {
      throw new Error(`CDR fixed float64[${count}] truncated`);
    }
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = this.view.getFloat64(this.pos + i * 8, this.littleEndian);
    }
    this.pos += count * 8;
    return out;
  }

  skipFixedFloat64(count: number): void {
    this.align(8);
    const bytes = count * 8;
    if (this.remaining < bytes) {
      throw new Error(`CDR skip float64[${count}] out of bounds`);
    }
    this.pos += bytes;
  }
}

function readTime(reader: CdrReader): number {
  const sec = reader.readInt32();
  const nsec = reader.readUint32();
  const stamp = sec + nsec / 1e9;
  if (!Number.isFinite(stamp) || stamp < 0) {
    throw new Error(`Invalid CDR timestamp: ${sec}.${nsec}`);
  }
  return stamp;
}

function readHeader(reader: CdrReader): { stampSec: number; frameId: string } {
  const stampSec = readTime(reader);
  const frameId = stripLeadingSlash(reader.readString(256));
  return { stampSec, frameId };
}

function readPose3(reader: CdrReader): Pose3 {
  const x = reader.readFloat64();
  const y = reader.readFloat64();
  const z = reader.readFloat64();
  const qx = reader.readFloat64();
  const qy = reader.readFloat64();
  const qz = reader.readFloat64();
  const qw = reader.readFloat64();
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

function fieldDatatypeByteSize(datatype: number): number {
  switch (datatype) {
    case DATATYPE_INT8:
    case DATATYPE_UINT8:
      return 1;
    case DATATYPE_INT16:
    case DATATYPE_UINT16:
      return 2;
    case DATATYPE_INT32:
    case DATATYPE_UINT32:
    case DATATYPE_FLOAT32:
      return 4;
    case DATATYPE_FLOAT64:
      return 8;
    default:
      return 0;
  }
}

function readPointFieldValue(
  view: DataView,
  offset: number,
  datatype: number,
  littleEndian: boolean,
): number {
  switch (datatype) {
    case DATATYPE_INT8:
      return view.getInt8(offset);
    case DATATYPE_UINT8:
      return view.getUint8(offset);
    case DATATYPE_INT16:
      return view.getInt16(offset, littleEndian);
    case DATATYPE_UINT16:
      return view.getUint16(offset, littleEndian);
    case DATATYPE_INT32:
      return view.getInt32(offset, littleEndian);
    case DATATYPE_UINT32:
      return view.getUint32(offset, littleEndian);
    case DATATYPE_FLOAT32:
      return view.getFloat32(offset, littleEndian);
    case DATATYPE_FLOAT64:
      return view.getFloat64(offset, littleEndian);
    default:
      return Number.NaN;
  }
}

interface ParsedFieldSpec {
  offset: number;
  datatype: number;
  byteSize: number;
}

function extractPointCloud2(
  width: number,
  height: number,
  fields: Array<{ name: string; offset: number; datatype: number; count: number }>,
  isBigEndian: boolean,
  pointStep: number,
  rowStep: number,
  view: DataView,
  dataOffset: number,
  dataLength: number,
  maxPointSamples: number,
): PointCloudPayload {
  if (height < 1 || width < 0) {
    throw new Error(`Invalid PointCloud2 dimensions: ${width}x${height}`);
  }
  if (pointStep < 1 || rowStep < width * pointStep) {
    throw new Error(`Invalid PointCloud2 steps: pointStep=${pointStep}, rowStep=${rowStep}`);
  }

  let fx: ParsedFieldSpec | null = null;
  let fy: ParsedFieldSpec | null = null;
  let fz: ParsedFieldSpec | null = null;
  let fi: ParsedFieldSpec | null = null;

  for (const field of fields) {
    if (field.offset < 0 || field.count < 1) {
      throw new Error(`Invalid PointField: ${field.name}`);
    }
    const byteSize = fieldDatatypeByteSize(field.datatype);
    const spec: ParsedFieldSpec = { offset: field.offset, datatype: field.datatype, byteSize };
    if (field.name === 'x') fx = spec;
    else if (field.name === 'y') fy = spec;
    else if (field.name === 'z') fz = spec;
    else if (field.name === 'intensity' && byteSize > 0) fi = spec;
  }

  if (!fx || !fy || !fz) {
    throw new Error('PointCloud2 missing x, y, or z field');
  }
  const isFloatType = (dt: number) => dt === DATATYPE_FLOAT32 || dt === DATATYPE_FLOAT64;
  if (!isFloatType(fx.datatype) || !isFloatType(fy.datatype) || !isFloatType(fz.datatype)) {
    throw new Error('PointCloud2 x/y/z fields must be FLOAT32 or FLOAT64');
  }
  if (
    fx.offset + fx.byteSize > pointStep ||
    fy.offset + fy.byteSize > pointStep ||
    fz.offset + fz.byteSize > pointStep
  ) {
    throw new Error('PointCloud2 x/y/z field offset exceeds point_step');
  }
  const validIntensity = fi && fi.offset + fi.byteSize <= pointStep ? fi : null;

  const expectedSize = rowStep * height;
  if (expectedSize > TELEMETRY_LIMITS.MAX_POINT_CLOUD_BYTES || dataLength > TELEMETRY_LIMITS.MAX_POINT_CLOUD_BYTES) {
    throw new Error(
      `PointCloud2 payload exceeds ${TELEMETRY_LIMITS.MAX_POINT_CLOUD_BYTES} bytes (got ${Math.max(expectedSize, dataLength)})`,
    );
  }
  if (dataLength !== expectedSize) {
    throw new Error(`PointCloud2 byte length mismatch: expected ${expectedSize}, got ${dataLength}`);
  }

  const sourceCount = width * height;
  if (sourceCount === 0) {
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

  const limit = Math.max(1, Math.min(maxPointSamples, TELEMETRY_LIMITS.MAX_POINT_SAMPLES));
  const stride = sourceCount <= limit ? 1 : Math.ceil(sourceCount / limit);
  const maxOutCount = Math.ceil(sourceCount / stride);

  const outPoints = new Float32Array(maxOutCount * 3);
  const outIntensities = validIntensity ? new Float32Array(maxOutCount) : null;
  const littleEndian = !isBigEndian;

  let pIdx = 0;
  let iIdx = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let pt = 0; pt < sourceCount; pt += stride) {
    const row = Math.floor(pt / width);
    const col = pt - row * width;
    const base = dataOffset + row * rowStep + col * pointStep;

    const x = readPointFieldValue(view, base + fx.offset, fx.datatype, littleEndian);
    const y = readPointFieldValue(view, base + fy.offset, fy.datatype, littleEndian);
    const z = readPointFieldValue(view, base + fz.offset, fz.datatype, littleEndian);

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }

    outPoints[pIdx++] = x;
    outPoints[pIdx++] = y;
    outPoints[pIdx++] = z;

    if (outIntensities && validIntensity) {
      const iv = readPointFieldValue(view, base + validIntensity.offset, validIntensity.datatype, littleEndian);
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
      sourcePointCount: sourceCount,
      sampledPointCount: 0,
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      minZ: 0,
      maxZ: 0,
    };
  }

  const sampledPointCount = pIdx / 3;
  const finalPoints = pIdx === outPoints.length ? outPoints : outPoints.slice(0, pIdx);
  const finalIntensities =
    outIntensities === null ? null : iIdx === outIntensities.length ? outIntensities : outIntensities.slice(0, iIdx);

  return {
    type: 'points',
    points: finalPoints,
    intensities: finalIntensities,
    sourcePointCount: sourceCount,
    sampledPointCount,
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
  };
}

function rasterizeDepthImage(
  width: number,
  height: number,
  step: number,
  encoding: string,
  view: DataView,
  dataOffset: number,
  dataLength: number,
  isBigEndian: boolean,
): DepthImagePayload {
  if (width < 1 || width > 4096 || height < 1 || height > 4096 || width * height > 4_194_304) {
    throw new Error(`Invalid DepthImage dimensions: ${width}x${height}`);
  }
  if (encoding !== '16UC1' && encoding !== '32FC1') {
    throw new Error(`Unsupported DepthImage encoding: ${encoding}`);
  }
  const bpp = encoding === '16UC1' ? 2 : 4;
  if (step < width * bpp || step * height > TELEMETRY_LIMITS.MAX_DEPTH_BYTES) {
    throw new Error(`Invalid DepthImage step/size: step=${step}, height=${height}`);
  }
  if (dataLength !== step * height) {
    throw new Error(`DepthImage byte length mismatch: expected ${step * height}, got ${dataLength}`);
  }

  const littleEndian = !isBigEndian;
  const is16 = encoding === '16UC1';
  let minMeters = Number.POSITIVE_INFINITY;
  let maxMeters = Number.NEGATIVE_INFINITY;

  for (let y = 0; y < height; y++) {
    const rowBase = dataOffset + y * step;
    for (let x = 0; x < width; x++) {
      const off = rowBase + x * bpp;
      const d = is16
        ? view.getUint16(off, littleEndian) * 0.001
        : view.getFloat32(off, littleEndian);
      if (Number.isFinite(d) && d > 0 && d < 100) {
        if (d < minMeters) minMeters = d;
        if (d > maxMeters) maxMeters = d;
      }
    }
  }

  if (!Number.isFinite(minMeters) || !Number.isFinite(maxMeters)) {
    minMeters = 0;
    maxMeters = 0;
  }

  const span = Math.max(0.05, maxMeters - minMeters);
  const rgba = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const rowBase = dataOffset + y * step;
    for (let x = 0; x < width; x++) {
      const off = rowBase + x * bpp;
      const d = is16
        ? view.getUint16(off, littleEndian) * 0.001
        : view.getFloat32(off, littleEndian);
      const px = (y * width + x) * 4;

      if (!Number.isFinite(d) || d <= 0 || d >= 100) {
        rgba[px] = 23;
        rgba[px + 1] = 26;
        rgba[px + 2] = 32;
        rgba[px + 3] = 255;
        continue;
      }

      const t = Math.max(0, Math.min(1, (d - minMeters) / span));
      // Near = bright cyan-white (#00E5FF), Mid = Klein Blue (#002EA6), Far = deep slate
      if (t < 0.5) {
        const u = t * 2;
        rgba[px] = Math.round(0 + u * 0);
        rgba[px + 1] = Math.round(229 - u * 183);
        rgba[px + 2] = Math.round(255 - u * 89);
      } else {
        const u = (t - 0.5) * 2;
        rgba[px] = Math.round(0 + u * 23);
        rgba[px + 1] = Math.round(46 - u * 20);
        rgba[px + 2] = Math.round(166 - u * 134);
      }
      rgba[px + 3] = 255;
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

function extractNavSatAccuracy(
  covType: number,
  cov: ArrayLike<number>,
): { horizontalAccuracyM: number | null; verticalAccuracyM: number | null } {
  if (covType <= 0 || cov.length < 9) {
    return { horizontalAccuracyM: null, verticalAccuracyM: null };
  }
  const c0 = cov[0] ?? 0;
  const c4 = cov[4] ?? 0;
  const c8 = cov[8] ?? 0;
  const horizontalAccuracyM =
    Number.isFinite(c0) && Number.isFinite(c4) && (c0 > 0 || c4 > 0)
      ? Math.sqrt(Math.max(0, c0) + Math.max(0, c4))
      : null;
  const verticalAccuracyM =
    Number.isFinite(c8) && c8 > 0 ? Math.sqrt(c8) : null;
  return { horizontalAccuracyM, verticalAccuracyM };
}

function buildLaserScanPayload(
  angleMin: number,
  angleInc: number,
  rangeMin: number,
  rangeMax: number,
  ranges: ArrayLike<number>,
): LaserScanPayload {
  if (
    !Number.isFinite(angleMin) ||
    !Number.isFinite(angleInc) ||
    angleInc === 0 ||
    !Number.isFinite(rangeMin) ||
    !Number.isFinite(rangeMax) ||
    rangeMax <= rangeMin
  ) {
    throw new Error('Invalid LaserScan metadata');
  }
  const len = ranges.length;
  if (len > TELEMETRY_LIMITS.MAX_SCAN_RANGES) {
    throw new Error(`LaserScan range count ${len} exceeds ${TELEMETRY_LIMITS.MAX_SCAN_RANGES}`);
  }
  const stride = Math.max(1, Math.ceil(len / MAX_LASER_OUTPUT_POINTS));
  const out = new Float32Array(Math.ceil(len / stride) * 3);
  let pIdx = 0;

  for (let i = 0; i < len; i += stride) {
    const r = ranges[i]!;
    if (!Number.isFinite(r) || r < rangeMin || r > rangeMax) continue;
    const angle = angleMin + i * angleInc;
    out[pIdx++] = Math.cos(angle) * r;
    out[pIdx++] = Math.sin(angle) * r;
    out[pIdx++] = 0;
  }

  return {
    type: 'scan',
    points: pIdx === out.length ? out : out.slice(0, pIdx),
    rangeCount: len,
  };
}

export function decodeCdrTelemetry(
  kind: TelemetryKind,
  topic: string,
  cdrBytes: Uint8Array,
  source: TelemetrySourceKind = 'FOXGLOVE_WS',
  maxPointSamples: number = TELEMETRY_LIMITS.MAX_POINT_SAMPLES,
  receivedAtMs: number = Date.now(),
  sequence: number = 0,
): TelemetryEnvelope {
  const reader = new CdrReader(cdrBytes);
  let frameId = '';
  let stampSec = 0;
  let payload: TelemetryPayload;

  switch (kind) {
    case 'map': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      if (!frameId) throw new Error('CDR OccupancyGrid missing frame_id');
      readTime(reader); // map_load_time
      const resolution = reader.readFloat32();
      if (!Number.isFinite(resolution) || resolution <= 0) {
        throw new Error(`CDR OccupancyGrid invalid resolution: ${resolution}`);
      }
      const width = reader.readUint32();
      const height = reader.readUint32();
      const cellCount = width * height;
      if (width <= 0 || height <= 0 || cellCount > TELEMETRY_LIMITS.MAX_GRID_CELLS) {
        throw new Error(`CDR OccupancyGrid dimensions out of bounds: ${width}x${height}`);
      }
      const origin = readPose3(reader);
      const cells = reader.readInt8Array(TELEMETRY_LIMITS.MAX_GRID_CELLS);
      if (cells.length !== cellCount) {
        throw new Error(`CDR OccupancyGrid cell length mismatch: ${cells.length} vs ${cellCount}`);
      }
      for (let i = 0; i < cells.length; i++) {
        const v = cells[i]!;
        if (v < -1 || v > 100) {
          throw new Error(`CDR OccupancyGrid cell value out of range [-1..100]: ${v}`);
        }
      }
      payload = {
        type: 'map',
        width,
        height,
        resolution,
        origin,
        cells,
      } satisfies OccupancyGridPayload;
      break;
    }

    case 'points': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      if (!frameId) throw new Error('CDR PointCloud2 missing frame_id');
      const height = reader.readUint32();
      const width = reader.readUint32();
      const fieldCount = reader.readSequenceLength(MAX_FIELDS);
      const fields: Array<{ name: string; offset: number; datatype: number; count: number }> = [];
      for (let i = 0; i < fieldCount; i++) {
        const name = reader.readString(64);
        const offset = reader.readUint32();
        const datatype = reader.readUint8();
        const count = reader.readUint32();
        fields.push({ name, offset, datatype, count });
      }
      const isBigEndian = reader.readBool();
      const pointStep = reader.readUint32();
      const rowStep = reader.readUint32();
      const { offset: dataOffset, length: dataLength } = reader.readByteSlice(
        TELEMETRY_LIMITS.MAX_POINT_CLOUD_BYTES,
      );
      if (reader.remaining >= 1) {
        reader.readBool(); // is_dense
      }
      payload = extractPointCloud2(
        width,
        height,
        fields,
        isBigEndian,
        pointStep,
        rowStep,
        reader.rawView(),
        dataOffset,
        dataLength,
        maxPointSamples,
      );
      break;
    }

    case 'scan': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      if (!frameId) throw new Error('CDR LaserScan missing frame_id');
      const angleMin = reader.readFloat32();
      reader.readFloat32(); // angle_max
      const angleInc = reader.readFloat32();
      reader.readFloat32(); // time_increment
      reader.readFloat32(); // scan_time
      const rangeMin = reader.readFloat32();
      const rangeMax = reader.readFloat32();
      const ranges = reader.readFloat32Array(TELEMETRY_LIMITS.MAX_SCAN_RANGES);
      payload = buildLaserScanPayload(angleMin, angleInc, rangeMin, rangeMax, ranges);
      break;
    }

    case 'depth': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      const height = reader.readUint32();
      const width = reader.readUint32();
      const encoding = reader.readString(64);
      const isBigEndian = reader.readUint8() !== 0;
      const step = reader.readUint32();
      const { offset: dataOffset, length: dataLength } = reader.readByteSlice(
        TELEMETRY_LIMITS.MAX_DEPTH_BYTES,
      );
      payload = rasterizeDepthImage(
        width,
        height,
        step,
        encoding,
        reader.rawView(),
        dataOffset,
        dataLength,
        isBigEndian,
      );
      break;
    }

    case 'fix': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      const status = reader.readInt8();
      const serviceBitmask = reader.readUint16();
      const latitude = reader.readFloat64();
      const longitude = reader.readFloat64();
      const altitude = reader.readFloat64();
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        throw new Error(`CDR NavSatFix invalid lat/lon: (${latitude}, ${longitude})`);
      }
      const cov = reader.readFixedFloat64Array(9);
      const covarianceType = reader.readUint8();
      const { horizontalAccuracyM, verticalAccuracyM } = extractNavSatAccuracy(covarianceType, cov);
      payload = {
        type: 'fix',
        status,
        serviceBitmask,
        latitude,
        longitude,
        altitude,
        horizontalAccuracyM,
        verticalAccuracyM,
        covarianceType,
      } satisfies NavSatFixPayload;
      break;
    }

    case 'battery': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      const voltage = reader.readFloat32();
      const temperature = reader.readFloat32();
      const current = reader.readFloat32();
      reader.readFloat32(); // charge
      reader.readFloat32(); // capacity
      reader.readFloat32(); // design_capacity
      const percentage = reader.readFloat32();
      payload = {
        type: 'battery',
        voltage,
        current,
        percentage,
        temperature,
      } satisfies BatteryPayload;
      break;
    }

    case 'odom': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      if (!frameId) throw new Error('CDR Odometry missing frame_id');
      const childFrameId = stripLeadingSlash(reader.readString(256));
      if (!childFrameId) throw new Error('CDR Odometry missing child_frame_id');
      const pose = readPose3(reader);
      reader.skipFixedFloat64(36); // pose covariance
      const lx = reader.readFloat64();
      const ly = reader.readFloat64();
      reader.readFloat64(); // lz
      reader.readFloat64(); // ax
      reader.readFloat64(); // ay
      const az = reader.readFloat64();
      payload = {
        type: 'odom',
        childFrameId,
        pose,
        linearX: Number.isFinite(lx) ? lx : 0,
        linearY: Number.isFinite(ly) ? ly : 0,
        angularZ: Number.isFinite(az) ? az : 0,
      } satisfies OdometryPayload;
      break;
    }

    case 'diagnostics': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      const count = reader.readSequenceLength(MAX_DIAG_ENTRIES);
      const entries: DiagnosticItem[] = [];
      for (let i = 0; i < count; i++) {
        const rawLevel = reader.readUint8();
        const level: 0 | 1 | 2 | 3 =
          rawLevel === 0 || rawLevel === 1 || rawLevel === 2 || rawLevel === 3 ? rawLevel : 2;
        const name = reader.readString(512);
        const message = reader.readString(2048);
        reader.readString(512); // hardware_id
        const kvCount = reader.readSequenceLength(256);
        for (let k = 0; k < kvCount; k++) {
          reader.readString(512);
          reader.readString(2048);
        }
        entries.push({ name, level, message });
      }
      payload = { type: 'diagnostics', entries } satisfies DiagnosticsPayload;
      break;
    }

    case 'joints': {
      const h = readHeader(reader);
      frameId = h.frameId;
      stampSec = h.stampSec;
      const nameCount = reader.readSequenceLength(MAX_JOINTS);
      const names: string[] = [];
      for (let i = 0; i < nameCount; i++) {
        names.push(reader.readString(256));
      }
      const positions = reader.readFloat64Array(MAX_JOINTS);
      const velocities = reader.remaining >= 4 ? reader.readFloat64Array(MAX_JOINTS) : new Float64Array(0);
      const efforts = reader.remaining >= 4 ? reader.readFloat64Array(MAX_JOINTS) : new Float64Array(0);
      if (positions.length !== names.length) {
        throw new Error(`CDR JointState position count ${positions.length} !== name count ${names.length}`);
      }
      for (let i = 0; i < positions.length; i++) {
        if (!Number.isFinite(positions[i]!)) {
          throw new Error(`CDR JointState non-finite position at index ${i}`);
        }
      }
      payload = {
        type: 'joints',
        names,
        positions,
        velocities,
        efforts,
      } satisfies JointStatePayload;
      break;
    }

    case 'tf':
    case 'tf_static': {
      const isStatic = kind === 'tf_static';
      const count = reader.readSequenceLength(MAX_TF_ENTRIES);
      const transforms: Transform3Sample[] = [];
      let maxStamp = 0;
      for (let i = 0; i < count; i++) {
        const h = readHeader(reader);
        const child = stripLeadingSlash(reader.readString(256));
        if (!h.frameId || !child || h.frameId === child) {
          throw new Error(`CDR TF invalid parent/child frames: ${h.frameId} -> ${child}`);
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
      payload = { type: 'tf', transforms, isStatic } satisfies TfPayload;
      break;
    }
  }

  return {
    kind,
    topic,
    source,
    sequence,
    receivedAtMs,
    stampSec,
    frameId,
    payload,
  };
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function parseJsonBytes(value: unknown, maxBytes: number): Uint8Array {
  if (typeof value === 'string') {
    // Estimate decoded length before allocating to reject oversized Base64 early
    if (Math.ceil((value.length * 3) / 4) > maxBytes + 4) {
      throw new Error(`Base64 payload exceeds max ${maxBytes} bytes`);
    }
    const bytes = decodeBase64ToBytes(value);
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Decoded byte payload ${bytes.byteLength} exceeds max ${maxBytes}`);
    }
    return bytes;
  }
  if (Array.isArray(value)) {
    if (value.length > maxBytes) {
      throw new Error(`Array payload length ${value.length} exceeds max ${maxBytes}`);
    }
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
      bytes[i] = Number(value[i]) & 0xff;
    }
    return bytes;
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength > maxBytes) {
      throw new Error(`Uint8Array payload length ${value.byteLength} exceeds max ${maxBytes}`);
    }
    return value;
  }
  throw new Error('Unsupported binary field encoding in JSON telemetry');
}

function parseJsonHeader(msg: Record<string, unknown>): { stampSec: number; frameId: string } {
  const header = (msg.header as Record<string, unknown> | undefined) ?? {};
  const stamp = (header.stamp as Record<string, unknown> | undefined) ?? {};
  const sec = Number(stamp.sec ?? stamp.secs ?? 0);
  const nsec = Number(stamp.nanosec ?? stamp.nsecs ?? 0);
  const stampSec = Number.isFinite(sec) && Number.isFinite(nsec) ? Math.max(0, sec + nsec / 1e9) : 0;
  const frameId = stripLeadingSlash(String(header.frame_id ?? ''));
  return { stampSec, frameId };
}

function parseJsonPose3(raw: unknown): Pose3 {
  if (!raw || typeof raw !== 'object') return { ...IDENTITY_POSE3 };
  const obj = raw as Record<string, unknown>;
  const pos = (obj.position ?? obj.translation ?? {}) as Record<string, unknown>;
  const ori = (obj.orientation ?? obj.rotation ?? {}) as Record<string, unknown>;
  return normalizePose3({
    x: Number(pos.x ?? 0),
    y: Number(pos.y ?? 0),
    z: Number(pos.z ?? 0),
    qx: Number(ori.x ?? ori.qx ?? 0),
    qy: Number(ori.y ?? ori.qy ?? 0),
    qz: Number(ori.z ?? ori.qz ?? 0),
    qw: Number(ori.w ?? ori.qw ?? 1),
  });
}

export function decodeJsonTelemetry(
  kind: TelemetryKind,
  topic: string,
  rawJson: string | Record<string, unknown>,
  source: TelemetrySourceKind = 'ROS',
  maxPointSamples: number = TELEMETRY_LIMITS.MAX_POINT_SAMPLES,
  receivedAtMs: number = Date.now(),
  sequence: number = 0,
): TelemetryEnvelope {
  const parsed = typeof rawJson === 'string' ? (JSON.parse(rawJson) as Record<string, unknown>) : rawJson;
  const msg =
    parsed && typeof parsed === 'object' && 'msg' in parsed && parsed.msg && typeof parsed.msg === 'object'
      ? (parsed.msg as Record<string, unknown>)
      : parsed;

  let { stampSec, frameId } = parseJsonHeader(msg);
  let payload: TelemetryPayload;

  switch (kind) {
    case 'map': {
      if (!frameId) throw new Error('JSON OccupancyGrid missing header.frame_id');
      const info = (msg.info ?? {}) as Record<string, unknown>;
      const resolution = Number(info.resolution ?? 0);
      const width = Number(info.width ?? 0);
      const height = Number(info.height ?? 0);
      if (!Number.isFinite(resolution) || resolution <= 0) {
        throw new Error(`JSON OccupancyGrid invalid resolution: ${resolution}`);
      }
      const cellCount = width * height;
      if (width <= 0 || height <= 0 || cellCount > TELEMETRY_LIMITS.MAX_GRID_CELLS) {
        throw new Error(`JSON OccupancyGrid dimensions out of bounds: ${width}x${height}`);
      }
      const origin = parseJsonPose3(info.origin);
      const rawData = msg.data;
      let cells: Int8Array;
      if (typeof rawData === 'string') {
        const bytes = parseJsonBytes(rawData, TELEMETRY_LIMITS.MAX_GRID_CELLS);
        cells = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
      } else if (Array.isArray(rawData)) {
        if (rawData.length !== cellCount) {
          throw new Error(`JSON OccupancyGrid data length mismatch: ${rawData.length} vs ${cellCount}`);
        }
        cells = new Int8Array(cellCount);
        for (let i = 0; i < cellCount; i++) {
          cells[i] = Number(rawData[i]);
        }
      } else {
        throw new Error('JSON OccupancyGrid missing data array');
      }
      if (cells.length !== cellCount) {
        throw new Error(`JSON OccupancyGrid cell length mismatch: ${cells.length} vs ${cellCount}`);
      }
      for (let i = 0; i < cells.length; i++) {
        const v = cells[i]!;
        if (v < -1 || v > 100) {
          throw new Error(`JSON OccupancyGrid cell out of bounds [-1..100]: ${v}`);
        }
      }
      payload = { type: 'map', width, height, resolution, origin, cells };
      break;
    }

    case 'points': {
      if (!frameId) throw new Error('JSON PointCloud2 missing header.frame_id');
      const width = Number(msg.width ?? 0);
      const height = Number(msg.height ?? 1);
      const isBigEndian = Boolean(msg.is_bigendian);
      const pointStep = Number(msg.point_step ?? 0);
      const rowStep = msg.row_step !== undefined ? Number(msg.row_step) : width * pointStep;
      const rawFields = Array.isArray(msg.fields) ? msg.fields : [];
      if (rawFields.length > MAX_FIELDS) {
        throw new Error(`JSON PointCloud2 fields exceed ${MAX_FIELDS}`);
      }
      const fields = rawFields.map((f) => {
        const fo = f as Record<string, unknown>;
        return {
          name: String(fo.name ?? ''),
          offset: Number(fo.offset ?? 0),
          datatype: Number(fo.datatype ?? 0),
          count: Number(fo.count ?? 1),
        };
      });
      const bytes = parseJsonBytes(msg.data, TELEMETRY_LIMITS.MAX_POINT_CLOUD_BYTES);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      payload = extractPointCloud2(
        width,
        height,
        fields,
        isBigEndian,
        pointStep,
        rowStep,
        view,
        0,
        bytes.byteLength,
        maxPointSamples,
      );
      break;
    }

    case 'scan': {
      if (!frameId) throw new Error('JSON LaserScan missing header.frame_id');
      const angleMin = Number(msg.angle_min ?? 0);
      const angleInc = Number(msg.angle_increment ?? 0);
      const rangeMin = Number(msg.range_min ?? 0);
      const rangeMax = Number(msg.range_max ?? 0);
      const ranges = Array.isArray(msg.ranges) ? msg.ranges.map((v) => Number(v)) : [];
      payload = buildLaserScanPayload(angleMin, angleInc, rangeMin, rangeMax, ranges);
      break;
    }

    case 'depth': {
      const width = Number(msg.width ?? 0);
      const height = Number(msg.height ?? 0);
      const encoding = String(msg.encoding ?? '');
      const isBigEndian = Boolean(msg.is_bigendian);
      const step = Number(msg.step ?? 0);
      const bytes = parseJsonBytes(msg.data, TELEMETRY_LIMITS.MAX_DEPTH_BYTES);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      payload = rasterizeDepthImage(
        width,
        height,
        step,
        encoding,
        view,
        0,
        bytes.byteLength,
        isBigEndian,
      );
      break;
    }

    case 'fix': {
      const statusObj = (msg.status ?? {}) as Record<string, unknown>;
      const status = typeof msg.status === 'number' ? msg.status : Number(statusObj.status ?? -1);
      const serviceBitmask = Number(statusObj.service ?? msg.service ?? 0);
      const latitude = Number(msg.latitude ?? NaN);
      const longitude = Number(msg.longitude ?? NaN);
      const altitude = Number(msg.altitude ?? 0);
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        throw new Error(`JSON NavSatFix invalid lat/lon: (${latitude}, ${longitude})`);
      }
      const cov = Array.isArray(msg.position_covariance) ? msg.position_covariance.map(Number) : [];
      const covarianceType = Number(msg.position_covariance_type ?? 0);
      const { horizontalAccuracyM, verticalAccuracyM } = extractNavSatAccuracy(covarianceType, cov);
      payload = {
        type: 'fix',
        status,
        serviceBitmask,
        latitude,
        longitude,
        altitude,
        horizontalAccuracyM,
        verticalAccuracyM,
        covarianceType,
      };
      break;
    }

    case 'battery': {
      payload = {
        type: 'battery',
        voltage: Number(msg.voltage ?? NaN),
        current: Number(msg.current ?? NaN),
        percentage: Number(msg.percentage ?? NaN),
        temperature: Number(msg.temperature ?? NaN),
      };
      break;
    }

    case 'odom': {
      if (!frameId) throw new Error('JSON Odometry missing header.frame_id');
      const childFrameId = stripLeadingSlash(String(msg.child_frame_id ?? ''));
      if (!childFrameId) throw new Error('JSON Odometry missing child_frame_id');
      const poseOuter = (msg.pose ?? {}) as Record<string, unknown>;
      const pose = parseJsonPose3(poseOuter.pose ?? poseOuter);
      const twistOuter = (msg.twist ?? {}) as Record<string, unknown>;
      const twist = (twistOuter.twist ?? twistOuter) as Record<string, unknown>;
      const lin = (twist.linear ?? {}) as Record<string, unknown>;
      const ang = (twist.angular ?? {}) as Record<string, unknown>;
      const lx = Number(lin.x ?? 0);
      const ly = Number(lin.y ?? 0);
      const az = Number(ang.z ?? 0);
      payload = {
        type: 'odom',
        childFrameId,
        pose,
        linearX: Number.isFinite(lx) ? lx : 0,
        linearY: Number.isFinite(ly) ? ly : 0,
        angularZ: Number.isFinite(az) ? az : 0,
      };
      break;
    }

    case 'diagnostics': {
      const rawEntries = Array.isArray(msg.status) ? msg.status.slice(0, MAX_DIAG_ENTRIES) : [];
      const entries: DiagnosticItem[] = rawEntries.map((item) => {
        const obj = item as Record<string, unknown>;
        const rawLevel = Number(obj.level ?? 2);
        const level: 0 | 1 | 2 | 3 =
          rawLevel === 0 || rawLevel === 1 || rawLevel === 2 || rawLevel === 3 ? rawLevel : 2;
        return {
          name: String(obj.name ?? ''),
          level,
          message: String(obj.message ?? ''),
        };
      });
      payload = { type: 'diagnostics', entries };
      break;
    }

    case 'joints': {
      const names = Array.isArray(msg.name) ? msg.name.slice(0, MAX_JOINTS).map(String) : [];
      const posArr = Array.isArray(msg.position) ? msg.position : [];
      const velArr = Array.isArray(msg.velocity) ? msg.velocity : [];
      const effArr = Array.isArray(msg.effort) ? msg.effort : [];
      if (posArr.length !== names.length) {
        throw new Error(`JSON JointState position count ${posArr.length} !== name count ${names.length}`);
      }
      const positions = new Float64Array(names.length);
      for (let i = 0; i < names.length; i++) {
        const v = Number(posArr[i]);
        if (!Number.isFinite(v)) throw new Error(`JSON JointState non-finite position at ${i}`);
        positions[i] = v;
      }
      const velocities = new Float64Array(velArr.length);
      for (let i = 0; i < velArr.length; i++) velocities[i] = Number(velArr[i]);
      const efforts = new Float64Array(effArr.length);
      for (let i = 0; i < effArr.length; i++) efforts[i] = Number(effArr[i]);
      payload = { type: 'joints', names, positions, velocities, efforts };
      break;
    }

    case 'tf':
    case 'tf_static': {
      const isStatic = kind === 'tf_static';
      const rawTransforms = Array.isArray(msg.transforms) ? msg.transforms.slice(0, MAX_TF_ENTRIES) : [];
      const transforms: Transform3Sample[] = [];
      let maxStamp = 0;
      for (const item of rawTransforms) {
        const obj = item as Record<string, unknown>;
        const h = parseJsonHeader(obj);
        const child = stripLeadingSlash(String(obj.child_frame_id ?? ''));
        if (!h.frameId || !child || h.frameId === child) {
          throw new Error(`JSON TF invalid parent/child frames: ${h.frameId} -> ${child}`);
        }
        const pose = parseJsonPose3(obj.transform);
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
      payload = { type: 'tf', transforms, isStatic };
      break;
    }
  }

  return {
    kind,
    topic,
    source,
    sequence,
    receivedAtMs,
    stampSec,
    frameId,
    payload,
  };
}

export function decodeRawTelemetry(
  raw: RawTelemetryMessage,
  maxPointSamples: number = TELEMETRY_LIMITS.MAX_POINT_SAMPLES,
  receivedAtMs: number = Date.now(),
  sequence: number = 0,
): TelemetryEnvelope {
  if (raw.encoding === 'typed') {
    if (typeof raw.payload === 'string' || raw.payload instanceof ArrayBuffer || raw.payload instanceof Uint8Array) {
      throw new Error('Typed RawTelemetryMessage requires TelemetryPayload object');
    }
    return {
      kind: raw.kind,
      topic: raw.topic,
      source: raw.source,
      sequence,
      receivedAtMs,
      stampSec: raw.stampSec,
      frameId: stripLeadingSlash(raw.frameId ?? ''),
      payload: raw.payload,
    };
  }

  if (raw.encoding === 'cdr') {
    const bytes =
      raw.payload instanceof Uint8Array
        ? raw.payload
        : raw.payload instanceof ArrayBuffer
          ? new Uint8Array(raw.payload)
          : (() => {
              throw new Error('CDR encoding requires ArrayBuffer or Uint8Array payload');
            })();
    return decodeCdrTelemetry(
      raw.kind,
      raw.topic,
      bytes,
      raw.source,
      maxPointSamples,
      receivedAtMs,
      sequence,
    );
  }

  // JSON encoding
  const jsonInput =
    typeof raw.payload === 'string'
      ? raw.payload
      : raw.payload instanceof Uint8Array
        ? textDecoder.decode(raw.payload)
        : raw.payload instanceof ArrayBuffer
          ? textDecoder.decode(new Uint8Array(raw.payload))
          : (raw.payload as unknown as Record<string, unknown>);

  return decodeJsonTelemetry(
    raw.kind,
    raw.topic,
    jsonInput,
    raw.source,
    maxPointSamples,
    receivedAtMs,
    sequence,
  );
}

/**
 * Decodes Loopback WS binary frame:
 * [u8 kindCode][u8 encoding][u64 stampNs LE][u32 topicLen LE][topic][payload]
 */
export function decodeLoopbackBinaryFrame(
  frame: ArrayBuffer | Uint8Array,
  maxPointSamples: number = TELEMETRY_LIMITS.MAX_POINT_SAMPLES,
  receivedAtMs: number = Date.now(),
  sequence: number = 0,
): TelemetryEnvelope {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.byteLength < 14) {
    throw new Error(`Loopback binary frame too short: ${bytes.byteLength} bytes`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kindCode = view.getUint8(0);
  const encodingCode = view.getUint8(1);
  const stampNs = view.getBigUint64(2, true);
  const topicLen = view.getUint32(10, true);

  const kind = LOOPBACK_KIND_BY_CODE[kindCode];
  if (!kind) {
    throw new Error(`Unknown loopback kindCode: ${kindCode}`);
  }
  if (14 + topicLen > bytes.byteLength) {
    throw new Error(`Loopback topic length ${topicLen} exceeds frame length ${bytes.byteLength}`);
  }

  const topic = textDecoder.decode(bytes.subarray(14, 14 + topicLen));
  const payloadBytes = bytes.subarray(14 + topicLen);
  const stampSec = Number(stampNs) / 1e9;

  if (encodingCode === LOOPBACK_ENCODING_ERROR) {
    const errPayload: TelemetryErrorPayload = {
      type: 'error',
      message: textDecoder.decode(payloadBytes),
    };
    return {
      kind,
      topic,
      source: 'LCM',
      sequence,
      receivedAtMs,
      stampSec,
      frameId: '',
      payload: errPayload,
    };
  }

  if (encodingCode === LOOPBACK_ENCODING_CDR) {
    return decodeCdrTelemetry(
      kind,
      topic,
      payloadBytes,
      'LCM',
      maxPointSamples,
      receivedAtMs,
      sequence,
    );
  }

  if (encodingCode === LOOPBACK_ENCODING_JSON) {
    return decodeJsonTelemetry(
      kind,
      topic,
      textDecoder.decode(payloadBytes),
      'LCM',
      maxPointSamples,
      receivedAtMs,
      sequence,
    );
  }

  throw new Error(`Unknown loopback encodingCode: ${encodingCode}`);
}

export function collectTransferableBuffers(payload: TelemetryPayload): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const add = (buf: ArrayBufferLike | undefined) => {
    if (buf instanceof ArrayBuffer && buf.byteLength > 0) {
      seen.add(buf);
    }
  };
  switch (payload.type) {
    case 'points':
      add(payload.points.buffer);
      if (payload.intensities) add(payload.intensities.buffer);
      break;
    case 'map':
      add(payload.cells.buffer);
      break;
    case 'scan':
      add(payload.points.buffer);
      break;
    case 'depth':
      add(payload.rgba.buffer);
      break;
    case 'joints':
      add(payload.positions.buffer);
      add(payload.velocities.buffer);
      add(payload.efforts.buffer);
      break;
    default:
      break;
  }
  return Array.from(seen);
}
