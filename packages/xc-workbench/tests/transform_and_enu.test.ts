import { describe, expect, it } from 'vitest';
import { GeoEnuProjector } from '../src/perception3d/GeoEnuProjector';
import { TransformTree } from '../src/perception3d/TransformTree';

describe('TransformTree & GeoEnuProjector', () => {
  it('resolves multi-hop SE(3) forward and inverse paths with cycle protection', () => {
    const tf = new TransformTree({ maxStalenessSec: 10 });

    // map -> odom (translate x=10)
    // odom -> base_link (90 deg yaw around Z, translate x=2)
    // base_link -> lidar_link (static, translate z=0.3)
    // plus a cycle edge lidar_link -> map-alt and map-alt -> map to ensure cycle protection!
    const s = Math.SQRT1_2;
    tf.accept([
      {
        parent: 'map',
        child: 'odom',
        pose: { x: 10, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        stampSec: 1.0,
        isStatic: false,
      },
      {
        parent: 'odom',
        child: 'base_link',
        pose: { x: 2, y: 0, z: 0, qx: 0, qy: 0, qz: s, qw: s },
        stampSec: 1.0,
        isStatic: false,
      },
      {
        parent: 'base_link',
        child: 'lidar_link',
        pose: { x: 0.1, y: 0, z: 0.3, qx: 0, qy: 0, qz: 0, qw: 1 },
        stampSec: 0,
        isStatic: true,
      },
      {
        parent: 'lidar_link',
        child: 'aux_frame',
        pose: { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        stampSec: 0,
        isStatic: true,
      },
      {
        parent: 'odom',
        child: 'aux_frame',
        pose: { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        stampSec: 1.0,
        isStatic: false,
      },
    ]);

    const res = tf.resolve('map', 'lidar_link', 1.0);
    expect(res).not.toBeNull();
    // odom->base rotated 90deg yaw maps local (+0.1, 0, +0.3) to (0, +0.1, +0.3) in odom
    expect(res!.pose.x).toBeCloseTo(12.0, 5);
    expect(res!.pose.y).toBeCloseTo(0.1, 5);
    expect(res!.pose.z).toBeCloseTo(0.3, 5);

    // Reverse transform lidar_link -> map
    const inv = tf.resolve('lidar_link', 'map', 1.0);
    expect(inv).not.toBeNull();
    // Point (12.0, 0.1, 0.3) is origin of lidar_link in map; origin of map in lidar_link is rotated -90deg:
    expect(inv!.pose.x).toBeCloseTo(-0.1, 5);
    expect(inv!.pose.y).toBeCloseTo(12.0, 5);
    expect(inv!.pose.z).toBeCloseTo(-0.3, 5);

    // Unreachable frame returns null without hanging on cycles
    expect(tf.resolve('map', 'unknown_frame', 1.0)).toBeNull();
  });

  it('interpolates dynamic transforms with linear translation and shortest-arc SLERP', () => {
    const tf = new TransformTree({ maxStalenessSec: 5 });
    // t=1.0: x=0, yaw=0
    // t=2.0: x=4, yaw=90deg (negated quaternion to test shortest-arc hemisphere flip!)
    const s = Math.SQRT1_2;
    tf.accept([
      {
        parent: 'odom',
        child: 'base_link',
        pose: { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        stampSec: 1.0,
        isStatic: false,
      },
      {
        parent: 'odom',
        child: 'base_link',
        pose: { x: 4, y: 2, z: 0, qx: 0, qy: 0, qz: -s, qw: -s },
        stampSec: 2.0,
        isStatic: false,
      },
    ]);

    const mid = tf.resolve('odom', 'base_link', 1.5);
    expect(mid).not.toBeNull();
    expect(mid!.pose.x).toBeCloseTo(2.0, 5);
    expect(mid!.pose.y).toBeCloseTo(1.0, 5);
    // Midpoint of 0 deg and 90 deg is 45 deg around Z
    const expectedZ = Math.sin(Math.PI / 8);
    const expectedW = Math.cos(Math.PI / 8);
    expect(Math.abs(mid!.pose.qz)).toBeCloseTo(expectedZ, 5);
    expect(Math.abs(mid!.pose.qw)).toBeCloseTo(expectedW, 5);

    // Staleness check rejects dynamic edge when query time exceeds maxStalenessSec
    expect(tf.resolve('odom', 'base_link', 8.0)).toBeNull();
  });

  it('projects WGS-84 RTK coordinates to local ENU with < 1mm Float32Array precision', () => {
    const proj = new GeoEnuProjector();
    const originLat = 22.5431;
    const originLon = 114.0579;
    const originAlt = 18.5;

    const first = proj.project(originLat, originLon, originAlt);
    expect(first).toEqual({ east: 0, north: 0, up: 0 });

    // Move ~100m North, ~50m East, and ~1000m NE
    // At 22.5431 deg lat, 1 deg lat ~ 110,736 m, 1 deg lon ~ 102,882 m
    const dLat = 100 / 110_736;
    const dLon = 50 / 102_882;
    const p1 = proj.project(originLat + dLat, originLon + dLon, originAlt + 2.5);
    const pFar = proj.project(originLat + 1000 / 110_736, originLon + 1000 / 102_882, originAlt);

    // Store in Float32Array (as WebGL GPU buffer does) and verify < 1mm precision vs float64
    const gpuBuf = new Float32Array([p1.east, p1.north, p1.up, pFar.east, pFar.north, pFar.up]);
    expect(Math.abs(gpuBuf[0]! - p1.east)).toBeLessThan(0.001);
    expect(Math.abs(gpuBuf[1]! - p1.north)).toBeLessThan(0.001);
    expect(Math.abs(gpuBuf[2]! - p1.up)).toBeLessThan(0.001);
    expect(Math.abs(gpuBuf[3]! - pFar.east)).toBeLessThan(0.001);
    expect(Math.abs(gpuBuf[4]! - pFar.north)).toBeLessThan(0.001);

    // Sanity check physical scale (~50m E, ~100m N, ~2.5m U)
    expect(p1.east).toBeGreaterThan(48);
    expect(p1.east).toBeLessThan(52);
    expect(p1.north).toBeGreaterThan(98);
    expect(p1.north).toBeLessThan(102);
    expect(p1.up).toBeCloseTo(2.5, 1);

    // Reset clears origin
    proj.reset();
    expect(proj.hasOrigin).toBe(false);
  });
});
