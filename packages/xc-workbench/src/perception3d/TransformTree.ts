import { IDENTITY_POSE3, type Pose3, type Transform3Sample } from '@xc-wiki/xc-core';

export interface TransformTreeOptions {
  /** Maximum age (in seconds) before a dynamic transform is considered stale. Default: 5.0s. */
  maxStalenessSec?: number;
  /** Maximum buffered samples retained per dynamic edge. Default: 64. */
  maxBufferPerEdge?: number;
}

export interface ResolvedTransform {
  pose: Pose3;
  stampSec: number;
  isStatic: boolean;
}

export interface TfEdgeSnapshot {
  parent: string;
  child: string;
  pose: Pose3;
  stampSec: number;
  isStatic: boolean;
}

interface AdjacencyLink {
  neighbor: string;
  edgeKey: string;
  forward: boolean; // true = parent->child, false = child->parent
}

function edgeKey(parent: string, child: string): string {
  return `${parent}\0${child}`;
}

export function normalizeQuaternion(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
): [number, number, number, number] {
  const n = Math.hypot(qx, qy, qz, qw);
  if (!Number.isFinite(n) || n <= 1e-12) return [0, 0, 0, 1];
  const inv = 1 / n;
  return [qx * inv, qy * inv, qz * inv, qw * inv];
}

export function composePose3(a: Pose3, b: Pose3): Pose3 {
  // Rotate b.translation by a.quaternion: q * v * q^-1
  const qx = a.qx;
  const qy = a.qy;
  const qz = a.qz;
  const qw = a.qw;

  const vx = b.x;
  const vy = b.y;
  const vz = b.z;

  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);

  const rx = vx + qw * tx + (qy * tz - qz * ty);
  const ry = vy + qw * ty + (qz * tx - qx * tz);
  const rz = vz + qw * tz + (qx * ty - qy * tx);

  // Quaternion product a.q * b.q
  const nx = qw * b.qx + qx * b.qw + qy * b.qz - qz * b.qy;
  const ny = qw * b.qy - qx * b.qz + qy * b.qw + qz * b.qx;
  const nz = qw * b.qz + qx * b.qy - qy * b.qx + qz * b.qw;
  const nw = qw * b.qw - qx * b.qx - qy * b.qy - qz * b.qz;
  const [rqx, rqy, rqz, rqw] = normalizeQuaternion(nx, ny, nz, nw);

  return {
    x: a.x + rx,
    y: a.y + ry,
    z: a.z + rz,
    qx: rqx,
    qy: rqy,
    qz: rqz,
    qw: rqw,
  };
}

export function invertPose3(p: Pose3): Pose3 {
  const [qx, qy, qz, qw] = normalizeQuaternion(-p.qx, -p.qy, -p.qz, p.qw);
  const vx = -p.x;
  const vy = -p.y;
  const vz = -p.z;

  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);

  return {
    x: vx + qw * tx + (qy * tz - qz * ty),
    y: vy + qw * ty + (qz * tx - qx * tz),
    z: vz + qw * tz + (qx * ty - qy * tx),
    qx,
    qy,
    qz,
    qw,
  };
}

/**
 * Linear translation + shortest-arc quaternion SLERP interpolation between two Pose3 values.
 */
export function interpolatePose3(a: Pose3, b: Pose3, t: number): Pose3 {
  const u = Math.max(0, Math.min(1, t));
  if (u === 0) return a;
  if (u === 1) return b;

  const x = a.x + (b.x - a.x) * u;
  const y = a.y + (b.y - a.y) * u;
  const z = a.z + (b.z - a.z) * u;

  let bqx = b.qx;
  let bqy = b.qy;
  let bqz = b.qz;
  let bqw = b.qw;

  let dot = a.qx * bqx + a.qy * bqy + a.qz * bqz + a.qw * bqw;
  if (dot < 0) {
    bqx = -bqx;
    bqy = -bqy;
    bqz = -bqz;
    bqw = -bqw;
    dot = -dot;
  }

  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;

  if (dot > 0.9995) {
    [qx, qy, qz, qw] = normalizeQuaternion(
      a.qx + (bqx - a.qx) * u,
      a.qy + (bqy - a.qy) * u,
      a.qz + (bqz - a.qz) * u,
      a.qw + (bqw - a.qw) * u,
    );
  } else {
    const theta0 = Math.acos(Math.max(-1, Math.min(1, dot)));
    const sin0 = Math.sin(theta0);
    const w0 = Math.sin((1 - u) * theta0) / sin0;
    const w1 = Math.sin(u * theta0) / sin0;
    [qx, qy, qz, qw] = normalizeQuaternion(
      w0 * a.qx + w1 * bqx,
      w0 * a.qy + w1 * bqy,
      w0 * a.qz + w1 * bqz,
      w0 * a.qw + w1 * bqw,
    );
  }

  return { x, y, z, qx, qy, qz, qw };
}

/**
 * SE(3) TF tree supporting static transforms, timestamped dynamic transform interpolation
 * (linear translation + SLERP), BFS path resolution with cycle protection, and staleness checks.
 */
export class TransformTree {
  private readonly maxStalenessSec: number;
  private readonly maxBufferPerEdge: number;

  private readonly staticEdges = new Map<string, Transform3Sample>();
  private readonly dynamicBuffers = new Map<string, Transform3Sample[]>();
  private readonly adjacency = new Map<string, AdjacencyLink[]>();
  private latestStampSec = 0;

  constructor(options: TransformTreeOptions = {}) {
    this.maxStalenessSec = options.maxStalenessSec ?? 5.0;
    this.maxBufferPerEdge = Math.max(2, options.maxBufferPerEdge ?? 64);
  }

  clear(): void {
    this.staticEdges.clear();
    this.dynamicBuffers.clear();
    this.adjacency.clear();
    this.latestStampSec = 0;
  }

  accept(samples: readonly Transform3Sample[]): void {
    for (const sample of samples) {
      const parent = sample.parent.replace(/^\/+/, '');
      const child = sample.child.replace(/^\/+/, '');
      if (!parent || !child || parent === child) continue;

      const key = edgeKey(parent, child);
      const normalized: Transform3Sample = {
        parent,
        child,
        pose: composePose3(IDENTITY_POSE3, sample.pose), // normalizes quaternion
        stampSec: Number.isFinite(sample.stampSec) && sample.stampSec >= 0 ? sample.stampSec : 0,
        isStatic: sample.isStatic,
      };

      this.registerAdjacency(parent, child, key);

      if (normalized.isStatic) {
        this.staticEdges.set(key, normalized);
        continue;
      }

      if (normalized.stampSec > this.latestStampSec) {
        this.latestStampSec = normalized.stampSec;
      }

      let buf = this.dynamicBuffers.get(key);
      if (!buf) {
        buf = [normalized];
        this.dynamicBuffers.set(key, buf);
      } else {
        // Insert sorted by stampSec (most common case: append at end)
        const last = buf[buf.length - 1]!;
        if (normalized.stampSec > last.stampSec) {
          buf.push(normalized);
        } else if (normalized.stampSec === last.stampSec) {
          buf[buf.length - 1] = normalized;
        } else {
          let insertIdx = buf.length - 1;
          while (insertIdx > 0 && buf[insertIdx - 1]!.stampSec > normalized.stampSec) {
            insertIdx--;
          }
          if (buf[insertIdx]?.stampSec === normalized.stampSec) {
            buf[insertIdx] = normalized;
          } else {
            buf.splice(insertIdx, 0, normalized);
          }
        }
        if (buf.length > this.maxBufferPerEdge) {
          buf.splice(0, buf.length - this.maxBufferPerEdge);
        }
      }
    }
  }

  knownFrames(): string[] {
    return Array.from(this.adjacency.keys()).sort();
  }

  /**
   * Resolves the SE(3) transform of `sourceFrame` expressed in `targetFrame` (`T_target_source`).
   * If `atStampSec` is omitted, uses the latest dynamic timestamp.
   */
  resolve(
    targetFrame: string,
    sourceFrame: string,
    atStampSec?: number,
  ): ResolvedTransform | null {
    const target = targetFrame.replace(/^\/+/, '');
    const source = sourceFrame.replace(/^\/+/, '');
    if (!target || !source) return null;
    if (target === source) {
      return {
        pose: { ...IDENTITY_POSE3 },
        stampSec: atStampSec ?? this.latestStampSec,
        isStatic: true,
      };
    }
    if (!this.adjacency.has(target) || !this.adjacency.has(source)) {
      return null;
    }

    const queryStamp = atStampSec ?? this.latestStampSec;
    const visited = new Set<string>([target]);
    const queue: Array<{
      frame: string;
      pose: Pose3;
      minStampSec: number;
      allStatic: boolean;
    }> = [
      {
        frame: target,
        pose: { ...IDENTITY_POSE3 },
        minStampSec: Number.POSITIVE_INFINITY,
        allStatic: true,
      },
    ];

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++]!;
      const neighbors = this.adjacency.get(curr.frame);
      if (!neighbors) continue;

      for (const link of neighbors) {
        if (visited.has(link.neighbor)) continue;

        const sampled = this.sampleEdge(link.edgeKey, queryStamp, atStampSec !== undefined);
        if (!sampled) continue;

        const edgePose = link.forward ? sampled.pose : invertPose3(sampled.pose);
        const nextPose = composePose3(curr.pose, edgePose);
        const nextStatic = curr.allStatic && sampled.isStatic;
        const nextMinStamp = sampled.isStatic
          ? curr.minStampSec
          : Math.min(curr.minStampSec, sampled.stampSec);

        if (link.neighbor === source) {
          return {
            pose: nextPose,
            stampSec: Number.isFinite(nextMinStamp) ? nextMinStamp : queryStamp,
            isStatic: nextStatic,
          };
        }

        visited.add(link.neighbor);
        queue.push({
          frame: link.neighbor,
          pose: nextPose,
          minStampSec: nextMinStamp,
          allStatic: nextStatic,
        });
      }
    }

    return null;
  }

  snapshotEdges(atStampSec?: number): TfEdgeSnapshot[] {
    const queryStamp = atStampSec ?? this.latestStampSec;
    const out: TfEdgeSnapshot[] = [];

    for (const sample of this.staticEdges.values()) {
      out.push({
        parent: sample.parent,
        child: sample.child,
        pose: sample.pose,
        stampSec: sample.stampSec,
        isStatic: true,
      });
    }

    for (const [key, buf] of this.dynamicBuffers.entries()) {
      if (this.staticEdges.has(key) || buf.length === 0) continue;
      const sampled = this.sampleEdge(key, queryStamp, atStampSec !== undefined);
      if (!sampled) continue;
      const sample0 = buf[0]!;
      out.push({
        parent: sample0.parent,
        child: sample0.child,
        pose: sampled.pose,
        stampSec: sampled.stampSec,
        isStatic: false,
      });
    }

    return out;
  }

  private sampleEdge(
    key: string,
    queryStampSec: number,
    interpolateRequested: boolean,
  ): { pose: Pose3; stampSec: number; isStatic: boolean } | null {
    const staticSample = this.staticEdges.get(key);
    const buf = this.dynamicBuffers.get(key);

    if (!buf || buf.length === 0) {
      return staticSample
        ? { pose: staticSample.pose, stampSec: staticSample.stampSec, isStatic: true }
        : null;
    }

    const latest = buf[buf.length - 1]!;
    if (
      Number.isFinite(this.maxStalenessSec) &&
      this.maxStalenessSec > 0 &&
      queryStampSec - latest.stampSec > this.maxStalenessSec
    ) {
      return staticSample
        ? { pose: staticSample.pose, stampSec: staticSample.stampSec, isStatic: true }
        : null;
    }

    if (!interpolateRequested || buf.length === 1 || queryStampSec >= latest.stampSec) {
      return { pose: latest.pose, stampSec: latest.stampSec, isStatic: false };
    }

    const oldest = buf[0]!;
    if (queryStampSec <= oldest.stampSec) {
      if (oldest.stampSec - queryStampSec > this.maxStalenessSec) {
        return null;
      }
      return { pose: oldest.pose, stampSec: oldest.stampSec, isStatic: false };
    }

    // Binary search for bracketing samples
    let lo = 0;
    let hi = buf.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (buf[mid]!.stampSec <= queryStampSec) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const s0 = buf[lo]!;
    const s1 = buf[hi]!;
    const dt = s1.stampSec - s0.stampSec;
    if (dt <= 1e-12) {
      return { pose: s1.pose, stampSec: s1.stampSec, isStatic: false };
    }
    const alpha = (queryStampSec - s0.stampSec) / dt;
    return {
      pose: interpolatePose3(s0.pose, s1.pose, alpha),
      stampSec: queryStampSec,
      isStatic: false,
    };
  }

  private registerAdjacency(parent: string, child: string, key: string): void {
    const addLink = (from: string, to: string, forward: boolean) => {
      let list = this.adjacency.get(from);
      if (!list) {
        list = [];
        this.adjacency.set(from, list);
      }
      if (!list.some((l) => l.edgeKey === key && l.forward === forward)) {
        list.push({ neighbor: to, edgeKey: key, forward });
      }
    };
    addLink(parent, child, true);
    addLink(child, parent, false);
  }
}
