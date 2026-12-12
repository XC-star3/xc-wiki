import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  IDENTITY_POSE3,
  TELEMETRY_LIMITS,
  type JointStatePayload,
  type LaserScanPayload,
  type NavSatFixPayload,
  type OccupancyGridPayload,
  type OdometryPayload,
  type PointCloudPayload,
  type Pose3,
  type TelemetryEnvelope,
  type TfPayload,
} from '@xc-wiki/xc-core';
import { GeoEnuProjector } from './GeoEnuProjector';
import { TransformTree, composePose3 } from './TransformTree';
import { UrdfModelLayer, type UrdfModel } from './UrdfModelLayer';

export type CameraPreset = 'perspective' | 'top' | 'follow';
export type UrdfPreset = 'quadruped' | 'arm';

export interface PerceptionLayers {
  grid: boolean;
  pointCloud: boolean;
  occupancyGrid: boolean;
  laserScan: boolean;
  tf: boolean;
  odomTrail: boolean;
  rtkTrail: boolean;
  urdf: boolean;
}

export const DEFAULT_PERCEPTION_LAYERS: PerceptionLayers = {
  grid: true,
  pointCloud: true,
  occupancyGrid: true,
  laserScan: true,
  tf: true,
  odomTrail: true,
  rtkTrail: true,
  urdf: true,
};

export interface PerceptionStats {
  fps: number;
  pointCount: number;
  tfCount: number;
}

export interface Perception3DEngineOptions {
  layers?: Partial<PerceptionLayers>;
  cameraPreset?: CameraPreset;
  urdfPreset?: UrdfPreset;
  urdfXml?: string;
  baseFrame?: string;
  mapFrame?: string;
  onStats?: (stats: PerceptionStats) => void;
}

const MAX_POINT_CLOUD = TELEMETRY_LIMITS.MAX_POINT_SAMPLES; // 250,000
const MAX_LASER_POINTS = 32_000;
const MAX_RTK_TRAIL = 10_000;
const MAX_ODOM_TRAIL = 5_000;
const MAX_TF_FRAMES = 256;

function appendTrailPoint(
  buffer: Float32Array,
  currentCount: number,
  maxPoints: number,
  x: number,
  y: number,
  z: number,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return currentCount;
  }
  if (currentCount > 0) {
    const prevBase = (currentCount - 1) * 3;
    const dx = x - buffer[prevBase]!;
    const dy = y - buffer[prevBase + 1]!;
    const dz = z - buffer[prevBase + 2]!;
    if (dx * dx + dy * dy + dz * dz < 1e-6) {
      return currentCount;
    }
  }
  if (currentCount < maxPoints) {
    const base = currentCount * 3;
    buffer[base] = x;
    buffer[base + 1] = y;
    buffer[base + 2] = z;
    return currentCount + 1;
  }
  // Ring shift left by 1 point when pool is full
  buffer.copyWithin(0, 3, maxPoints * 3);
  const lastBase = (maxPoints - 1) * 3;
  buffer[lastBase] = x;
  buffer[lastBase + 1] = y;
  buffer[lastBase + 2] = z;
  return maxPoints;
}

function applyPoseToObject3D(obj: THREE.Object3D, pose: Pose3): void {
  obj.position.set(pose.x, pose.y, pose.z);
  obj.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
}

/**
 * Imperative WebGL2 Three.js perception renderer decoupled from React state.
 * Pre-allocates GPU BufferGeometry pools and updates in-place with needsUpdate + setDrawRange.
 */
export class Perception3DEngine {
  readonly tfTree = new TransformTree({ maxStalenessSec: 5.0 });
  readonly enuProjector = new GeoEnuProjector();
  readonly urdfLayer: UrdfModelLayer;

  private readonly container: HTMLElement;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly controls: OrbitControls | null;
  private readonly resizeObserver: ResizeObserver | null = null;

  private layers: PerceptionLayers;
  private cameraPreset: CameraPreset;
  private baseFrame: string;
  private mapFrame: string;
  private onStats?: (stats: PerceptionStats) => void;

  // Grid
  private readonly gridHelper: THREE.GridHelper;

  // PointCloud2 pre-allocated pool (250k points)
  private readonly pcPositions = new Float32Array(MAX_POINT_CLOUD * 3);
  private readonly pcColors = new Float32Array(MAX_POINT_CLOUD * 3);
  private readonly pcPosAttr: THREE.BufferAttribute;
  private readonly pcColorAttr: THREE.BufferAttribute;
  private readonly pcGeometry: THREE.BufferGeometry;
  private readonly pcMaterial: THREE.PointsMaterial;
  private readonly pcPoints: THREE.Points;
  private lastPointCount = 0;

  // LaserScan pre-allocated pool (32k points)
  private readonly laserPositions = new Float32Array(MAX_LASER_POINTS * 3);
  private readonly laserPosAttr: THREE.BufferAttribute;
  private readonly laserGeometry: THREE.BufferGeometry;
  private readonly laserMaterial: THREE.PointsMaterial;
  private readonly laserPoints: THREE.Points;

  // RTK ENU trail pre-allocated pool (10k points)
  private readonly rtkPositions = new Float32Array(MAX_RTK_TRAIL * 3);
  private readonly rtkPosAttr: THREE.BufferAttribute;
  private readonly rtkGeometry: THREE.BufferGeometry;
  private readonly rtkMaterial: THREE.LineBasicMaterial;
  private readonly rtkLine: THREE.Line;
  private rtkCount = 0;

  // Odometry trail pre-allocated pool (5k points)
  private readonly odomPositions = new Float32Array(MAX_ODOM_TRAIL * 3);
  private readonly odomPosAttr: THREE.BufferAttribute;
  private readonly odomGeometry: THREE.BufferGeometry;
  private readonly odomMaterial: THREE.LineBasicMaterial;
  private readonly odomLine: THREE.Line;
  private odomCount = 0;

  // OccupancyGrid
  private readonly mapGroup = new THREE.Group();
  private readonly mapGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly mapMaterial: THREE.MeshBasicMaterial;
  private readonly mapMesh: THREE.Mesh;
  private mapTexture: THREE.DataTexture | null = null;
  private mapRgbaBuffer: Uint8Array<ArrayBuffer> | null = null;
  private mapWidth = 0;
  private mapHeight = 0;

  // TF tree lines & RGB axis triads (pre-allocated)
  private readonly tfLinkPositions = new Float32Array(MAX_TF_FRAMES * 2 * 3);
  private readonly tfLinkPosAttr: THREE.BufferAttribute;
  private readonly tfLinkGeometry: THREE.BufferGeometry;
  private readonly tfLinkMaterial: THREE.LineBasicMaterial;
  private readonly tfLinkLines: THREE.LineSegments;

  private readonly tfAxisPositions = new Float32Array(MAX_TF_FRAMES * 6 * 3);
  private readonly tfAxisColors = new Float32Array(MAX_TF_FRAMES * 6 * 3);
  private readonly tfAxisPosAttr: THREE.BufferAttribute;
  private readonly tfAxisColorAttr: THREE.BufferAttribute;
  private readonly tfAxisGeometry: THREE.BufferGeometry;
  private readonly tfAxisMaterial: THREE.LineBasicMaterial;
  private readonly tfAxisLines: THREE.LineSegments;

  // Follow camera tracking
  private lastRobotPose: Pose3 = { ...IDENTITY_POSE3 };
  private lastFollowAnchor = new THREE.Vector3(0, 0, 0);

  // Render loop & stats
  private rafId: number | null = null;
  private paused = false;
  private disposed = false;
  private framesSinceStat = 0;
  private lastStatTimeMs = 0;
  private currentFps = 0;

  constructor(container: HTMLElement, options: Perception3DEngineOptions = {}) {
    this.container = container;
    this.layers = { ...DEFAULT_PERCEPTION_LAYERS, ...options.layers };
    this.cameraPreset = options.cameraPreset ?? 'perspective';
    this.baseFrame = (options.baseFrame ?? 'base_link').replace(/^\/+/, '');
    this.mapFrame = (options.mapFrame ?? 'map').replace(/^\/+/, '');
    this.onStats = options.onStats;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x171a20);

    // ROS Z-up coordinate frame
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(52, width / height, 0.05, 500);
    this.camera.up.set(0, 0, 1);

    // Lighting for URDF meshes
    const ambient = new THREE.AmbientLight(0xffffff, 0.72);
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
    keyLight.position.set(6, -6, 10);
    const fillLight = new THREE.DirectionalLight(0x88b4ff, 0.35);
    fillLight.position.set(-6, 6, 4);
    this.scene.add(ambient, keyLight, fillLight);

    // Grid in ROS XY plane
    this.gridHelper = new THREE.GridHelper(40, 40, 0x002ea6, 0x2b3039);
    this.gridHelper.rotation.x = Math.PI / 2;
    this.scene.add(this.gridHelper);

    // PointCloud2 pool
    this.pcGeometry = new THREE.BufferGeometry();
    this.pcPosAttr = new THREE.BufferAttribute(this.pcPositions, 3);
    this.pcPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.pcColorAttr = new THREE.BufferAttribute(this.pcColors, 3);
    this.pcColorAttr.setUsage(THREE.DynamicDrawUsage);
    this.pcGeometry.setAttribute('position', this.pcPosAttr);
    this.pcGeometry.setAttribute('color', this.pcColorAttr);
    this.pcGeometry.setDrawRange(0, 0);
    this.pcMaterial = new THREE.PointsMaterial({
      size: 0.045,
      vertexColors: true,
      sizeAttenuation: true,
    });
    this.pcPoints = new THREE.Points(this.pcGeometry, this.pcMaterial);
    this.pcPoints.frustumCulled = false;
    this.scene.add(this.pcPoints);

    // LaserScan pool
    this.laserGeometry = new THREE.BufferGeometry();
    this.laserPosAttr = new THREE.BufferAttribute(this.laserPositions, 3);
    this.laserPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.laserGeometry.setAttribute('position', this.laserPosAttr);
    this.laserGeometry.setDrawRange(0, 0);
    this.laserMaterial = new THREE.PointsMaterial({
      color: 0x00e5ff,
      size: 0.06,
      sizeAttenuation: true,
    });
    this.laserPoints = new THREE.Points(this.laserGeometry, this.laserMaterial);
    this.laserPoints.frustumCulled = false;
    this.scene.add(this.laserPoints);

    // RTK ENU trail pool
    this.rtkGeometry = new THREE.BufferGeometry();
    this.rtkPosAttr = new THREE.BufferAttribute(this.rtkPositions, 3);
    this.rtkPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.rtkGeometry.setAttribute('position', this.rtkPosAttr);
    this.rtkGeometry.setDrawRange(0, 0);
    this.rtkMaterial = new THREE.LineBasicMaterial({ color: 0x00e676 });
    this.rtkLine = new THREE.Line(this.rtkGeometry, this.rtkMaterial);
    this.rtkLine.frustumCulled = false;
    this.scene.add(this.rtkLine);

    // Odom trail pool
    this.odomGeometry = new THREE.BufferGeometry();
    this.odomPosAttr = new THREE.BufferAttribute(this.odomPositions, 3);
    this.odomPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.odomGeometry.setAttribute('position', this.odomPosAttr);
    this.odomGeometry.setDrawRange(0, 0);
    this.odomMaterial = new THREE.LineBasicMaterial({ color: 0x4d82ff });
    this.odomLine = new THREE.Line(this.odomGeometry, this.odomMaterial);
    this.odomLine.frustumCulled = false;
    this.scene.add(this.odomLine);

    // OccupancyGrid
    this.mapMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.mapMesh = new THREE.Mesh(this.mapGeometry, this.mapMaterial);
    this.mapMesh.visible = false;
    this.mapGroup.add(this.mapMesh);
    this.scene.add(this.mapGroup);

    // TF Links & Axes
    this.tfLinkGeometry = new THREE.BufferGeometry();
    this.tfLinkPosAttr = new THREE.BufferAttribute(this.tfLinkPositions, 3);
    this.tfLinkPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.tfLinkGeometry.setAttribute('position', this.tfLinkPosAttr);
    this.tfLinkGeometry.setDrawRange(0, 0);
    this.tfLinkMaterial = new THREE.LineBasicMaterial({ color: 0x9aa4b8 });
    this.tfLinkLines = new THREE.LineSegments(this.tfLinkGeometry, this.tfLinkMaterial);
    this.tfLinkLines.frustumCulled = false;
    this.scene.add(this.tfLinkLines);

    this.tfAxisGeometry = new THREE.BufferGeometry();
    this.tfAxisPosAttr = new THREE.BufferAttribute(this.tfAxisPositions, 3);
    this.tfAxisPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.tfAxisColorAttr = new THREE.BufferAttribute(this.tfAxisColors, 3);
    this.tfAxisColorAttr.setUsage(THREE.DynamicDrawUsage);
    this.tfAxisGeometry.setAttribute('position', this.tfAxisPosAttr);
    this.tfAxisGeometry.setAttribute('color', this.tfAxisColorAttr);
    this.tfAxisGeometry.setDrawRange(0, 0);
    this.tfAxisMaterial = new THREE.LineBasicMaterial({ vertexColors: true });
    this.tfAxisLines = new THREE.LineSegments(this.tfAxisGeometry, this.tfAxisMaterial);
    this.tfAxisLines.frustumCulled = false;
    this.scene.add(this.tfAxisLines);

    // URDF Model Layer
    this.urdfLayer = new UrdfModelLayer();
    if (options.urdfXml) {
      this.urdfLayer.loadXml(options.urdfXml);
    } else {
      this.urdfLayer.loadPreset(options.urdfPreset ?? 'quadruped');
    }
    this.scene.add(this.urdfLayer.root);

    // WebGL2 Renderer
    let renderer: THREE.WebGLRenderer | null = null;
    let controls: OrbitControls | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height);
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      container.appendChild(renderer.domElement);

      controls = new OrbitControls(this.camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.maxDistance = 200;
      controls.minDistance = 0.4;
    } catch {
      renderer = null;
      controls = null;
    }
    this.renderer = renderer;
    this.controls = controls;

    this.applyLayerVisibility();
    this.setCameraPreset(this.cameraPreset);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.resize();
      });
      this.resizeObserver.observe(container);
    }

    this.lastStatTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.startLoop();
  }

  resize(): void {
    if (!this.renderer || this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
  }

  setFrames(mapFrame: string, baseFrame: string): void {
    this.mapFrame = mapFrame.replace(/^\/+/, '') || 'map';
    this.baseFrame = baseFrame.replace(/^\/+/, '') || 'base_link';
  }

  setLayers(next: Partial<PerceptionLayers>): void {
    this.layers = { ...this.layers, ...next };
    this.applyLayerVisibility();
  }

  getLayers(): PerceptionLayers {
    return { ...this.layers };
  }

  setCameraPreset(preset: CameraPreset): void {
    this.cameraPreset = preset;
    const target = this.lastRobotPose;
    if (preset === 'top') {
      this.camera.position.set(target.x, target.y - 0.01, 14);
      this.controls?.target.set(target.x, target.y, target.z);
    } else if (preset === 'follow') {
      this.camera.position.set(target.x - 2.6, target.y - 2.4, target.z + 1.9);
      this.controls?.target.set(target.x, target.y, target.z + 0.25);
      this.lastFollowAnchor.set(target.x, target.y, target.z);
    } else {
      this.camera.position.set(target.x + 4.5, target.y - 4.5, target.z + 3.5);
      this.controls?.target.set(target.x, target.y, target.z);
    }
    this.controls?.update();
  }

  setUrdfPreset(preset: UrdfPreset): UrdfModel {
    return this.urdfLayer.loadPreset(preset);
  }

  setUrdfXml(xml: string): UrdfModel {
    return this.urdfLayer.loadXml(xml);
  }

  setOnStats(cb: ((stats: PerceptionStats) => void) | undefined): void {
    this.onStats = cb;
  }

  resetEnuOrigin(): void {
    this.enuProjector.reset();
    this.rtkCount = 0;
    this.rtkGeometry.setDrawRange(0, 0);
  }

  resetScene(): void {
    this.tfTree.clear();
    this.enuProjector.reset();
    this.lastPointCount = 0;
    this.pcGeometry.setDrawRange(0, 0);
    this.laserGeometry.setDrawRange(0, 0);
    this.rtkCount = 0;
    this.rtkGeometry.setDrawRange(0, 0);
    this.odomCount = 0;
    this.odomGeometry.setDrawRange(0, 0);
    this.tfLinkGeometry.setDrawRange(0, 0);
    this.tfAxisGeometry.setDrawRange(0, 0);
    this.mapMesh.visible = false;
    this.lastRobotPose = { ...IDENTITY_POSE3 };
    this.urdfLayer.setRootPose(IDENTITY_POSE3);
    this.urdfLayer.resetJointState();
    if (this.cameraPreset === 'follow') this.setCameraPreset('follow');
  }

  ingestTelemetry(envelope: TelemetryEnvelope): void {
    if (this.disposed) return;

    const payload = envelope.payload;
    switch (payload.type) {
      case 'tf':
        this.ingestTf(payload);
        break;
      case 'odom':
        this.ingestOdometry(envelope.frameId || 'odom', envelope.stampSec, payload);
        break;
      case 'points':
        this.ingestPointCloud(envelope.frameId, envelope.stampSec, payload);
        break;
      case 'scan':
        this.ingestLaserScan(envelope.frameId, envelope.stampSec, payload);
        break;
      case 'map':
        this.ingestOccupancyGrid(envelope.frameId, envelope.stampSec, payload);
        break;
      case 'fix':
        this.ingestNavSatFix(payload);
        break;
      case 'joints':
        this.ingestJointState(payload);
        break;
      default:
        break;
    }
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  resume(): void {
    if (!this.paused || this.disposed) return;
    this.paused = false;
    this.lastStatTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.framesSinceStat = 0;
    this.startLoop();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pause();

    this.resizeObserver?.disconnect();
    this.controls?.dispose();
    this.urdfLayer.dispose();

    this.gridHelper.dispose();
    this.pcGeometry.dispose();
    this.pcMaterial.dispose();
    this.laserGeometry.dispose();
    this.laserMaterial.dispose();
    this.rtkGeometry.dispose();
    this.rtkMaterial.dispose();
    this.odomGeometry.dispose();
    this.odomMaterial.dispose();
    this.mapGeometry.dispose();
    this.mapMaterial.dispose();
    this.mapTexture?.dispose();
    this.tfLinkGeometry.dispose();
    this.tfLinkMaterial.dispose();
    this.tfAxisGeometry.dispose();
    this.tfAxisMaterial.dispose();

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer.domElement.remove();
    }
  }

  private applyLayerVisibility(): void {
    this.gridHelper.visible = this.layers.grid;
    this.pcPoints.visible = this.layers.pointCloud;
    this.mapGroup.visible = this.layers.occupancyGrid;
    this.laserPoints.visible = this.layers.laserScan;
    this.tfLinkLines.visible = this.layers.tf;
    this.tfAxisLines.visible = this.layers.tf;
    this.odomLine.visible = this.layers.odomTrail;
    this.rtkLine.visible = this.layers.rtkTrail;
    this.urdfLayer.root.visible = this.layers.urdf;
  }

  private ingestTf(payload: TfPayload): void {
    this.tfTree.accept(payload.transforms);
    this.refreshTfGeometry();
    this.updateRobotPose();
  }

  private ingestOdometry(parentFrame: string, stampSec: number, payload: OdometryPayload): void {
    this.tfTree.accept([
      {
        parent: parentFrame || 'odom',
        child: payload.childFrameId || this.baseFrame,
        pose: payload.pose,
        stampSec,
        isStatic: false,
      },
    ]);

    const resolved =
      this.tfTree.resolve(this.mapFrame, payload.childFrameId || this.baseFrame, stampSec)?.pose ??
      payload.pose;

    this.odomCount = appendTrailPoint(
      this.odomPositions,
      this.odomCount,
      MAX_ODOM_TRAIL,
      resolved.x,
      resolved.y,
      resolved.z,
    );
    this.odomPosAttr.needsUpdate = true;
    this.odomGeometry.setDrawRange(0, this.odomCount);

    this.refreshTfGeometry();
    this.updateRobotPose(resolved);
  }

  private ingestPointCloud(frameId: string, stampSec: number, payload: PointCloudPayload): void {
    const count = Math.min(payload.sampledPointCount, MAX_POINT_CLOUD);
    const src = payload.points;
    const intensities = payload.intensities;

    this.pcPositions.set(src.subarray(0, count * 3));

    // Compute intensity or Z-height RGB ramp into pre-allocated pcColors
    const zSpan = Math.max(0.25, payload.maxZ - payload.minZ);
    for (let i = 0; i < count; i++) {
      const cBase = i * 3;
      const t = intensities
        ? Math.max(0, Math.min(1, intensities[i]! / 255))
        : Math.max(0, Math.min(1, (src[cBase + 2]! - payload.minZ) / zSpan));

      // Deep Klein Blue -> Electric Cyan -> Crisp White/Amber gradient
      if (t < 0.5) {
        const u = t * 2;
        this.pcColors[cBase] = 0.08 + u * 0.0;
        this.pcColors[cBase + 1] = 0.28 + u * 0.62;
        this.pcColors[cBase + 2] = 0.78 + u * 0.22;
      } else {
        const u = (t - 0.5) * 2;
        this.pcColors[cBase] = 0.08 + u * 0.92;
        this.pcColors[cBase + 1] = 0.9 + u * 0.05;
        this.pcColors[cBase + 2] = 1.0 - u * 0.45;
      }
    }

    this.pcPosAttr.needsUpdate = true;
    this.pcColorAttr.needsUpdate = true;
    this.pcGeometry.setDrawRange(0, count);
    this.lastPointCount = count;

    const frame = frameId || this.baseFrame;
    const resolved = this.tfTree.resolve(this.mapFrame, frame, stampSec);
    applyPoseToObject3D(this.pcPoints, resolved?.pose ?? IDENTITY_POSE3);
  }

  private ingestLaserScan(frameId: string, stampSec: number, payload: LaserScanPayload): void {
    const count = Math.min(Math.floor(payload.points.length / 3), MAX_LASER_POINTS);
    this.laserPositions.set(payload.points.subarray(0, count * 3));
    this.laserPosAttr.needsUpdate = true;
    this.laserGeometry.setDrawRange(0, count);

    const frame = frameId || this.baseFrame;
    const resolved = this.tfTree.resolve(this.mapFrame, frame, stampSec);
    applyPoseToObject3D(this.laserPoints, resolved?.pose ?? IDENTITY_POSE3);
  }

  private ingestOccupancyGrid(frameId: string, stampSec: number, payload: OccupancyGridPayload): void {
    const { width, height, resolution, origin, cells } = payload;
    const cellCount = width * height;

    if (this.mapWidth !== width || this.mapHeight !== height || !this.mapRgbaBuffer || !this.mapTexture) {
      this.mapTexture?.dispose();
      this.mapRgbaBuffer = new Uint8Array(new ArrayBuffer(cellCount * 4));
      this.mapTexture = new THREE.DataTexture(
        this.mapRgbaBuffer,
        width,
        height,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      );
      this.mapTexture.magFilter = THREE.NearestFilter;
      this.mapTexture.minFilter = THREE.NearestFilter;
      this.mapTexture.generateMipmaps = false;
      this.mapMaterial.map = this.mapTexture;
      this.mapMaterial.needsUpdate = true;
      this.mapWidth = width;
      this.mapHeight = height;
    }

    const rgba = this.mapRgbaBuffer;
    for (let i = 0; i < cellCount; i++) {
      const v = cells[i]!;
      const px = i * 4;
      if (v < 0) {
        // Unknown
        rgba[px] = 33;
        rgba[px + 1] = 37;
        rgba[px + 2] = 45;
        rgba[px + 3] = 110;
      } else if (v === 0) {
        // Free space
        rgba[px] = 230;
        rgba[px + 1] = 232;
        rgba[px + 2] = 237;
        rgba[px + 3] = 175;
      } else {
        // Occupied / obstacle gradient toward Klein Blue / Ink
        const occ = Math.min(1, v / 100);
        rgba[px] = Math.round(24 * (1 - occ));
        rgba[px + 1] = Math.round(46 * occ + 28 * (1 - occ));
        rgba[px + 2] = Math.round(166 * occ + 36 * (1 - occ));
        rgba[px + 3] = 245;
      }
    }

    this.mapTexture.needsUpdate = true;
    this.mapMesh.scale.set(width * resolution, height * resolution, 1);
    this.mapMesh.position.set(width * resolution * 0.5, height * resolution * 0.5, -0.005);
    this.mapMesh.visible = true;

    const frame = frameId || this.mapFrame;
    const tfPose = this.tfTree.resolve(this.mapFrame, frame, stampSec)?.pose ?? IDENTITY_POSE3;
    const worldOrigin = composePose3(tfPose, origin);
    applyPoseToObject3D(this.mapGroup, worldOrigin);
  }

  private ingestNavSatFix(payload: NavSatFixPayload): void {
    if (payload.status < 0) return;
    const enu = this.enuProjector.project(payload.latitude, payload.longitude, payload.altitude);
    this.rtkCount = appendTrailPoint(
      this.rtkPositions,
      this.rtkCount,
      MAX_RTK_TRAIL,
      enu.east,
      enu.north,
      enu.up,
    );
    this.rtkPosAttr.needsUpdate = true;
    this.rtkGeometry.setDrawRange(0, this.rtkCount);
  }

  private ingestJointState(payload: JointStatePayload): void {
    this.urdfLayer.applyJointState(payload);
  }

  private refreshTfGeometry(): void {
    const frames = this.tfTree.knownFrames();
    const edges = this.tfTree.snapshotEdges();

    const frameWorldPoses = new Map<string, Pose3>();
    for (const frame of frames) {
      const res = this.tfTree.resolve(this.mapFrame, frame);
      if (res) {
        frameWorldPoses.set(frame, res.pose);
      }
    }

    let linkVerts = 0;
    for (const edge of edges) {
      if (linkVerts + 2 > MAX_TF_FRAMES * 2) break;
      const p0 = frameWorldPoses.get(edge.parent);
      const p1 = frameWorldPoses.get(edge.child);
      if (!p0 || !p1) continue;
      const base = linkVerts * 3;
      this.tfLinkPositions[base] = p0.x;
      this.tfLinkPositions[base + 1] = p0.y;
      this.tfLinkPositions[base + 2] = p0.z;
      this.tfLinkPositions[base + 3] = p1.x;
      this.tfLinkPositions[base + 4] = p1.y;
      this.tfLinkPositions[base + 5] = p1.z;
      linkVerts += 2;
    }
    this.tfLinkPosAttr.needsUpdate = true;
    this.tfLinkGeometry.setDrawRange(0, linkVerts);

    const axisLen = 0.22;
    let axisVerts = 0;
    for (const pose of frameWorldPoses.values()) {
      if (axisVerts + 6 > MAX_TF_FRAMES * 6) break;
      // Rotate local unit basis vectors by quaternion
      const { x, y, z, qx, qy, qz, qw } = pose;
      // X axis (red)
      const xx = 1 - 2 * (qy * qy + qz * qz);
      const xy = 2 * (qx * qy + qw * qz);
      const xz = 2 * (qx * qz - qw * qy);
      // Y axis (green)
      const yx = 2 * (qx * qy - qw * qz);
      const yy = 1 - 2 * (qx * qx + qz * qz);
      const yz = 2 * (qy * qz + qw * qx);
      // Z axis (blue)
      const zx = 2 * (qx * qz + qw * qy);
      const zy = 2 * (qy * qz - qw * qx);
      const zz = 1 - 2 * (qx * qx + qy * qy);

      const b = axisVerts * 3;
      // X segment
      this.tfAxisPositions[b] = x;
      this.tfAxisPositions[b + 1] = y;
      this.tfAxisPositions[b + 2] = z;
      this.tfAxisPositions[b + 3] = x + xx * axisLen;
      this.tfAxisPositions[b + 4] = y + xy * axisLen;
      this.tfAxisPositions[b + 5] = z + xz * axisLen;
      this.tfAxisColors[b] = 1;
      this.tfAxisColors[b + 1] = 0.25;
      this.tfAxisColors[b + 2] = 0.25;
      this.tfAxisColors[b + 3] = 1;
      this.tfAxisColors[b + 4] = 0.25;
      this.tfAxisColors[b + 5] = 0.25;

      // Y segment
      this.tfAxisPositions[b + 6] = x;
      this.tfAxisPositions[b + 7] = y;
      this.tfAxisPositions[b + 8] = z;
      this.tfAxisPositions[b + 9] = x + yx * axisLen;
      this.tfAxisPositions[b + 10] = y + yy * axisLen;
      this.tfAxisPositions[b + 11] = z + yz * axisLen;
      this.tfAxisColors[b + 6] = 0.2;
      this.tfAxisColors[b + 7] = 0.9;
      this.tfAxisColors[b + 8] = 0.45;
      this.tfAxisColors[b + 9] = 0.2;
      this.tfAxisColors[b + 10] = 0.9;
      this.tfAxisColors[b + 11] = 0.45;

      // Z segment
      this.tfAxisPositions[b + 12] = x;
      this.tfAxisPositions[b + 13] = y;
      this.tfAxisPositions[b + 14] = z;
      this.tfAxisPositions[b + 15] = x + zx * axisLen;
      this.tfAxisPositions[b + 16] = y + zy * axisLen;
      this.tfAxisPositions[b + 17] = z + zz * axisLen;
      this.tfAxisColors[b + 12] = 0.25;
      this.tfAxisColors[b + 13] = 0.55;
      this.tfAxisColors[b + 14] = 1;
      this.tfAxisColors[b + 15] = 0.25;
      this.tfAxisColors[b + 16] = 0.55;
      this.tfAxisColors[b + 17] = 1;

      axisVerts += 6;
    }

    this.tfAxisPosAttr.needsUpdate = true;
    this.tfAxisColorAttr.needsUpdate = true;
    this.tfAxisGeometry.setDrawRange(0, axisVerts);
  }

  private updateRobotPose(fallbackPose?: Pose3): void {
    const resolved = this.tfTree.resolve(this.mapFrame, this.baseFrame)?.pose ?? fallbackPose;
    if (!resolved) return;

    this.lastRobotPose = resolved;
    this.urdfLayer.setRootPose(resolved);

    if (this.cameraPreset === 'follow' && this.controls) {
      const dx = resolved.x - this.lastFollowAnchor.x;
      const dy = resolved.y - this.lastFollowAnchor.y;
      const dz = resolved.z - this.lastFollowAnchor.z;
      this.camera.position.x += dx;
      this.camera.position.y += dy;
      this.camera.position.z += dz;
      this.controls.target.x += dx;
      this.controls.target.y += dy;
      this.controls.target.z += dz;
      this.lastFollowAnchor.set(resolved.x, resolved.y, resolved.z);
    }
  }

  private startLoop(): void {
    if (this.rafId !== null || this.paused || this.disposed || !this.renderer) return;

    const tick = (nowMs: number) => {
      if (this.paused || this.disposed || !this.renderer) {
        this.rafId = null;
        return;
      }

      this.controls?.update();
      this.renderer.render(this.scene, this.camera);

      this.framesSinceStat++;
      const elapsed = nowMs - this.lastStatTimeMs;
      if (elapsed >= 500) {
        this.currentFps = Math.round((this.framesSinceStat * 1000) / elapsed);
        this.framesSinceStat = 0;
        this.lastStatTimeMs = nowMs;
        this.onStats?.({
          fps: this.currentFps,
          pointCount: this.lastPointCount,
          tfCount: this.tfTree.knownFrames().length,
        });
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }
}
