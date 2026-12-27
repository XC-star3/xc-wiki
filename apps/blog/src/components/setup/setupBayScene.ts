/**
 * SetupBay3D Scene Engine — Procedural 3D Aerospace Payload Bay + Articulated Arm + Blueprint Models
 *
 * Interaction choreography inspired by Koimsurai/sora-to-ki (`src/components/about/setupBay.ts`, AGPL-3.0).
 * All 3D geometry, spacecraft hull, robotic arm, crates, and equipment wireframe models are
 * 100% procedurally generated in Three.js (no copyrighted raster artwork copied).
 *
 * Collision-free layout rules (no interpenetration / 穿模):
 * - The robotic arm is mounted on the port longeron BELOW the closed bay doors (so door swing never
 *   sweeps through it) and stows perfectly straight along the sill, outboard of every crate.
 * - Arm motions are staged (unstow → hover → vertical grapple → lift → back-off → restow) so booms
 *   never sweep through crates, and the arm fully retracts BEFORE the blueprint unfolds.
 * - The inspection point floats high above the bay so the rotating blueprint clears doors, crates and arm.
 * - Every blueprint part is laid out with explicit clearances; parts only touch, never overlap.
 *
 * Lifecycle:
 * - Shares the single browser-cached `three` chunk with Homepage and XC-RoboStudio.
 * - Supports real-time Earth Dawn / Earth Sunset / Rigel theme switching and deterministic `dispose()`
 *   for WebGL context handoff (`blog:webgl-release` / `blog:webgl-restore`).
 */

import * as THREE from 'three';
import type { ThemeVariant } from '@xc-wiki/toolbar-core';

export type SchematicKind = 'laptop' | 'quadruped' | 'arm' | 'workstation';

export interface BaySpecAnchor {
  partNo: string;
  region: string;
}

export interface BaySceneItem {
  id: string;
  schematic: SchematicKind;
  specs: BaySpecAnchor[];
}

export interface ProjectedBayTag {
  index: number;
  x: number;
  y: number;
  visible: boolean;
}

export interface ProjectedCallout {
  partNo: string;
  region: string;
  x: number;
  y: number;
  visible: boolean;
}

export interface SetupBaySceneOptions {
  container: HTMLElement;
  items: BaySceneItem[];
  initialVariant: ThemeVariant;
  /** A selection from the list, consumed when the doors finish opening. */
  initialBay?: number;
  onPhaseChange?: (state: { selected: number; unfolded: boolean; busy: boolean }) => void;
  onProject?: (payload: { tags: ProjectedBayTag[]; callouts: ProjectedCallout[] }) => void;
}

export interface SetupBaySceneHandle {
  selectBay: (index: number) => void;
  closeBay: () => void;
  setHoverBay: (index: number) => void;
  setHotRegion: (region: string | null) => void;
  nudgeRotation: (dYaw: number, dPitch?: number) => void;
  skipAnimation: () => void;
  setTheme: (variant: ThemeVariant) => void;
  dispose: () => void;
}

interface BayPalette {
  ground: THREE.Color;
  ink: THREE.Color;
  inkMuted: THREE.Color;
  signal: THREE.Color;
}

function readBayPalette(variant: ThemeVariant): BayPalette {
  if (variant === 'rigel') {
    return {
      ground: new THREE.Color('#0B0F17'),
      ink: new THREE.Color('#E2E8F0'),
      inkMuted: new THREE.Color('#64748B'),
      signal: new THREE.Color('#60A5FA'),
    };
  }
  if (variant === 'earth-sunset') {
    return {
      ground: new THREE.Color('#FBF7F0'),
      ink: new THREE.Color('#292524'),
      inkMuted: new THREE.Color('#A8A29E'),
      signal: new THREE.Color('#C2410C'),
    };
  }
  return {
    ground: new THREE.Color('#F8FAFC'),
    ink: new THREE.Color('#0F172A'),
    inkMuted: new THREE.Color('#94A3B8'),
    signal: new THREE.Color('#002FA7'),
  };
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Arm pose as two unit directions: shoulder→elbow (e) and elbow→wrist (w). Keeps boom lengths rigid. */
interface ArmPose {
  e: THREE.Vector3;
  w: THREE.Vector3;
}

export function createSetupBayScene(options: SetupBaySceneOptions): SetupBaySceneHandle | null {
  const { container, items, onPhaseChange, onProject } = options;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }

  let width = Math.max(container.clientWidth, 320);
  let height = Math.max(container.clientHeight, 320);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(width, height);
  renderer.setClearColor(0x000000, 0);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 100);

  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  let palette = readBayPalette(options.initialVariant);

  // Shared materials (updated dynamically when theme changes)
  const coreFillMat = track(
    new THREE.MeshBasicMaterial({
      color: palette.ground,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    }),
  );
  const shuttleLineMat = track(new THREE.LineBasicMaterial({ color: palette.ink, transparent: true, opacity: 0.55 }));
  const shuttleDimLineMat = track(
    new THREE.LineBasicMaterial({ color: palette.inkMuted, transparent: true, opacity: 0.32 }),
  );
  const armLineMat = track(new THREE.LineBasicMaterial({ color: palette.ink, transparent: true, opacity: 0.85 }));
  const signalLineMat = track(new THREE.LineBasicMaterial({ color: palette.signal, transparent: true, opacity: 0 }));
  const signalSolidMat = track(
    new THREE.MeshBasicMaterial({ color: palette.signal, transparent: true, opacity: 0.95 }),
  );
  const gridLineMat = track(new THREE.LineBasicMaterial({ color: palette.inkMuted, transparent: true, opacity: 0.22 }));

  function addWireBox(
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    lineMat: THREE.LineBasicMaterial,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    occlude = true,
  ): THREE.Group {
    const g = new THREE.Group();
    g.position.set(...pos);
    g.rotation.set(...rot);
    const geo = track(new THREE.BoxGeometry(w, h, d));
    if (occlude) g.add(new THREE.Mesh(geo, coreFillMat));
    g.add(new THREE.LineSegments(track(new THREE.EdgesGeometry(geo)), lineMat));
    parent.add(g);
    return g;
  }

  function addWireCylinder(
    parent: THREE.Object3D,
    rt: number,
    rb: number,
    h: number,
    segs: number,
    lineMat: THREE.LineBasicMaterial,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    occlude = true,
  ): THREE.Group {
    const g = new THREE.Group();
    g.position.set(...pos);
    g.rotation.set(...rot);
    const geo = track(new THREE.CylinderGeometry(rt, rb, h, segs));
    if (occlude) g.add(new THREE.Mesh(geo, coreFillMat));
    g.add(new THREE.LineSegments(track(new THREE.EdgesGeometry(geo, 18)), lineMat));
    parent.add(g);
    return g;
  }

  function addLine(parent: THREE.Object3D, pts: THREE.Vector3[], mat: THREE.LineBasicMaterial) {
    const geo = track(new THREE.BufferGeometry().setFromPoints(pts));
    parent.add(new THREE.Line(geo, mat));
  }

  // ── 1. SPACECRAFT PAYLOAD BAY (Aerospace Orbiter Frame) ──
  const shuttleRoot = new THREE.Group();
  scene.add(shuttleRoot);

  // Bay floor (top y = -0.47) + port/starboard sill longerons (top y = 0.18, z = ±1.13..±1.27)
  addWireBox(shuttleRoot, 6.2, 0.22, 2.5, shuttleLineMat, [0, -0.58, 0]);
  addWireBox(shuttleRoot, 6.2, 0.72, 0.14, shuttleLineMat, [0, -0.18, -1.2]);
  addWireBox(shuttleRoot, 6.2, 0.72, 0.14, shuttleLineMat, [0, -0.18, 1.2]);
  // Forward crew cabin (x -4.95..-3.1) & nose cone
  addWireBox(shuttleRoot, 1.85, 1.12, 2.32, shuttleLineMat, [-4.02, -0.12, 0]);
  addWireBox(shuttleRoot, 1.2, 0.68, 1.56, shuttleDimLineMat, [-5.45, -0.32, 0]);
  // Aft engine bulkhead (x 3.1..4.3) + OMS pods + vertical stabilizer
  addWireBox(shuttleRoot, 1.2, 1.15, 2.48, shuttleLineMat, [3.7, -0.1, 0]);
  addWireCylinder(shuttleRoot, 0.28, 0.36, 0.85, 12, shuttleDimLineMat, [4.72, -0.16, -0.68], [0, 0, Math.PI / 2]);
  addWireCylinder(shuttleRoot, 0.28, 0.36, 0.85, 12, shuttleDimLineMat, [4.72, -0.16, 0.68], [0, 0, Math.PI / 2]);
  addWireBox(shuttleRoot, 1.5, 1.75, 0.14, shuttleDimLineMat, [3.9, 1.33, 0], [0, 0, -0.22]);

  // Delta wing outlines (flat linework under the sills)
  addLine(
    shuttleRoot,
    [
      new THREE.Vector3(-2.6, -0.55, -1.27),
      new THREE.Vector3(3.4, -0.55, -4.3),
      new THREE.Vector3(4.2, -0.55, -4.3),
      new THREE.Vector3(4.1, -0.55, -1.27),
    ],
    shuttleDimLineMat,
  );
  addLine(
    shuttleRoot,
    [
      new THREE.Vector3(-2.6, -0.55, 1.27),
      new THREE.Vector3(3.4, -0.55, 4.3),
      new THREE.Vector3(4.2, -0.55, 4.3),
      new THREE.Vector3(4.1, -0.55, 1.27),
    ],
    shuttleDimLineMat,
  );

  // Floor ribs drawn ON the floor surface (y = -0.469), never through crates
  for (let x = -2.2; x <= 2.2; x += 1.1) {
    addLine(
      shuttleRoot,
      [new THREE.Vector3(x, -0.469, -1.12), new THREE.Vector3(x, -0.469, 1.12)],
      shuttleDimLineMat,
    );
  }

  // Aft-flight-deck window beacon (operator station) sitting on the cabin's aft face
  const cockpitBeacon = new THREE.Mesh(track(new THREE.SphereGeometry(0.08, 14, 12)), signalSolidMat);
  cockpitBeacon.position.set(-3.02, 0.25, 0);
  shuttleRoot.add(cockpitBeacon);

  // Bay doors hinged ABOVE the sills (hinge y = 0.18). Arm lives below y = 0.17, so the door sweep never hits it.
  const leftDoorPivot = new THREE.Group();
  leftDoorPivot.position.set(0, 0.18, -1.27);
  addWireBox(leftDoorPivot, 6.12, 0.08, 1.2, shuttleLineMat, [0, 0.04, 0.61]);
  shuttleRoot.add(leftDoorPivot);

  const rightDoorPivot = new THREE.Group();
  rightDoorPivot.position.set(0, 0.18, 1.27);
  addWireBox(rightDoorPivot, 6.12, 0.08, 1.2, shuttleLineMat, [0, 0.04, -0.61]);
  shuttleRoot.add(rightDoorPivot);

  // ── 2. PAYLOAD CRATES (3 cradles; empty cradles stay on standby for future equipment) ──
  // Crate: 1.26 × 0.54 × 1.48, centre y = -0.17 → bottom -0.44 (above floor -0.47), top 0.10.
  // Grapple fixture sits at y = 0.10..0.15, strictly below closed bay doors (hinge y = 0.18).
  const CRATE_HALF_H = 0.27;
  const totalCradles = Math.max(3, items.length);
  const cradlePositions: THREE.Vector3[] = Array.from({ length: totalCradles }, (_, i) => {
    const span = 3.9;
    return new THREE.Vector3(-span / 2 + (span * i) / (totalCradles - 1), -0.17, 0);
  });

  for (let i = items.length; i < totalCradles; i++) {
    const pos = cradlePositions[i];
    // Flat standby cradle sitting on the floor (y -0.47..-0.43)
    addWireBox(shuttleRoot, 1.24, 0.04, 1.4, shuttleDimLineMat, [pos.x, -0.45, 0], [0, 0, 0], false);
  }

  const crates = items.map((_, i) => {
    const mat = track(new THREE.LineBasicMaterial({ color: palette.ink, transparent: true, opacity: 0.85 }));
    const group = new THREE.Group();
    group.position.copy(cradlePositions[i]);
    addWireBox(group, 1.26, 0.54, 1.48, mat);
    // Recessed side panels drawn on the hull faces (lines only, inside the hull envelope)
    addWireBox(group, 1.0, 0.36, 1.48, mat, [0, 0, 0], [0, 0, 0], false);
    // Trunnion pins sticking out of both long sides (z ±0.74..±0.84), well inboard of the stowed arm (z -0.98)
    addWireCylinder(group, 0.05, 0.05, 0.1, 8, mat, [0.35, -0.06, 0.79], [Math.PI / 2, 0, 0]);
    addWireCylinder(group, 0.05, 0.05, 0.1, 8, mat, [-0.35, -0.06, 0.79], [Math.PI / 2, 0, 0]);
    addWireCylinder(group, 0.05, 0.05, 0.1, 8, mat, [0.35, -0.06, -0.79], [Math.PI / 2, 0, 0]);
    addWireCylinder(group, 0.05, 0.05, 0.1, 8, mat, [-0.35, -0.06, -0.79], [Math.PI / 2, 0, 0]);
    // Grapple fixture on the crate top (y 0.10..0.15) where the end-effector latches
    addWireCylinder(group, 0.07, 0.07, 0.05, 10, mat, [0, CRATE_HALF_H + 0.025, 0]);
    shuttleRoot.add(group);
    return { group, mat, basePos: cradlePositions[i].clone() };
  });

  // ── 3. ARTICULATED CANADARM (rigid 2-boom arm, staged motions) ──
  // Shoulder on the port longeron, inboard of the door hinge and BELOW the closed doors.
  const SHOULDER = new THREE.Vector3(-2.85, 0.0, -0.98);
  const ARM_L1 = 2.75;
  const ARM_L2 = 2.65;
  const JOINT_R = 0.075;
  const WRIST_R = 0.065;
  // End-effector latches onto the grapple fixture: wrist centre sits above fixture top + radius
  const GRAB_OFFSET = CRATE_HALF_H + 0.05 + WRIST_R + 0.02;
  const HOVER_OFFSET = GRAB_OFFSET + 0.45;

  const STOW_POSE: ArmPose = { e: new THREE.Vector3(1, 0, 0), w: new THREE.Vector3(1, 0, 0) };
  const readyDir = new THREE.Vector3(0.35, 1, 0).normalize();
  const READY_POSE: ArmPose = { e: readyDir.clone(), w: readyDir.clone() };
  const arm: ArmPose = { e: STOW_POSE.e.clone(), w: STOW_POSE.w.clone() };

  const armGroup = new THREE.Group();
  shuttleRoot.add(armGroup);
  const upperBoom = addWireCylinder(armGroup, 0.05, 0.05, 1, 8, armLineMat);
  const lowerBoom = addWireCylinder(armGroup, 0.045, 0.045, 1, 8, armLineMat);
  const jointGeo = track(new THREE.SphereGeometry(JOINT_R, 12, 10));
  const jointEdges = track(new THREE.EdgesGeometry(jointGeo));
  const shoulderJoint = new THREE.Mesh(jointGeo, coreFillMat);
  shoulderJoint.add(new THREE.LineSegments(jointEdges, armLineMat));
  const elbowJoint = new THREE.Mesh(jointGeo, coreFillMat);
  elbowJoint.add(new THREE.LineSegments(jointEdges, armLineMat));
  const wristJoint = new THREE.Mesh(track(new THREE.SphereGeometry(WRIST_R, 12, 10)), signalSolidMat);
  armGroup.add(shoulderJoint, elbowJoint, wristJoint);

  const signalPathGeo = track(new THREE.BufferGeometry());
  signalPathGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
  shuttleRoot.add(new THREE.Line(signalPathGeo, signalLineMat));

  const upAxis = new THREE.Vector3(0, 1, 0);
  const elbowV = new THREE.Vector3();
  const wristV = new THREE.Vector3();
  const boomDir = new THREE.Vector3();

  function orientBoom(boom: THREE.Group, a: THREE.Vector3, b: THREE.Vector3) {
    boomDir.subVectors(b, a);
    const len = Math.max(0.05, boomDir.length());
    boom.position.copy(a).addScaledVector(boomDir, 0.5);
    boom.scale.set(1, len, 1);
    boom.quaternion.setFromUnitVectors(upAxis, boomDir.normalize());
  }

  function applyArm() {
    elbowV.copy(SHOULDER).addScaledVector(arm.e, ARM_L1);
    wristV.copy(elbowV).addScaledVector(arm.w, ARM_L2);
    shoulderJoint.position.copy(SHOULDER);
    elbowJoint.position.copy(elbowV);
    wristJoint.position.copy(wristV);
    orientBoom(upperBoom, SHOULDER, elbowV);
    orientBoom(lowerBoom, elbowV, wristV);
    const p = signalPathGeo.getAttribute('position') as THREE.BufferAttribute;
    p.setXYZ(0, cockpitBeacon.position.x, cockpitBeacon.position.y, cockpitBeacon.position.z);
    p.setXYZ(1, SHOULDER.x, SHOULDER.y, SHOULDER.z);
    p.setXYZ(2, elbowV.x, elbowV.y, elbowV.z);
    p.setXYZ(3, wristV.x, wristV.y, wristV.z);
    p.needsUpdate = true;
  }

  /** 2-boom IK with the elbow always bending UP (away from the bay floor and crates). */
  function ikPose(target: THREE.Vector3): ArmPose {
    const diff = new THREE.Vector3().subVectors(target, SHOULDER);
    const raw = diff.length() || 1;
    const d = Math.min(ARM_L1 + ARM_L2 - 0.05, Math.max(Math.abs(ARM_L1 - ARM_L2) + 0.05, raw));
    const dir = diff.divideScalar(raw);
    const hp = upAxis.clone().addScaledVector(dir, -upAxis.dot(dir));
    if (hp.lengthSq() < 1e-4) hp.set(-1, 0, 0);
    hp.normalize();
    const cosA = Math.max(-1, Math.min(1, (ARM_L1 * ARM_L1 + d * d - ARM_L2 * ARM_L2) / (2 * ARM_L1 * d)));
    const a = Math.acos(cosA);
    const e = dir.clone().multiplyScalar(Math.cos(a)).addScaledVector(hp, Math.sin(a)).normalize();
    const elbow = SHOULDER.clone().addScaledVector(e, ARM_L1);
    const wrist = SHOULDER.clone().addScaledVector(dir, d);
    return { e, w: wrist.sub(elbow).normalize() };
  }

  const qTmp = new THREE.Quaternion();
  const qPart = new THREE.Quaternion();
  function slerpDir(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3) {
    qTmp.setFromUnitVectors(a, b);
    qPart.identity().slerp(qTmp, t);
    out.copy(a).applyQuaternion(qPart);
  }

  function setArmPose(pose: ArmPose) {
    arm.e.copy(pose.e);
    arm.w.copy(pose.w);
  }

  // ── 4. UNFOLDABLE 3D ENGINEERING BLUEPRINT MODELS ──
  interface BlueprintModelRig {
    root: THREE.Group;
    regions: Map<string, { mats: THREE.LineBasicMaterial[]; anchor: THREE.Vector3 }>;
  }

  const BP_FLOOR = -1.05;
  const BP_RADIUS = 1.9;

  function buildEquipmentBlueprint(kind: SchematicKind): BlueprintModelRig {
    const root = new THREE.Group();
    const regions = new Map<string, { mats: THREE.LineBasicMaterial[]; anchor: THREE.Vector3 }>();

    const regionMat = (name: string, anchor: [number, number, number]) => {
      const mat = track(new THREE.LineBasicMaterial({ color: palette.ink, transparent: true, opacity: 0.88 }));
      const entry = regions.get(name);
      if (entry) entry.mats.push(mat);
      else regions.set(name, { mats: [mat], anchor: new THREE.Vector3(...anchor) });
      return mat;
    };

    // Circular turntable reference grid (bounded radius so it never reaches the bay doors)
    const gridVerts: number[] = [];
    for (const r of [0.65, 1.3, BP_RADIUS]) {
      const segs = 72;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        gridVerts.push(Math.cos(a0) * r, BP_FLOOR, Math.sin(a0) * r, Math.cos(a1) * r, BP_FLOOR, Math.sin(a1) * r);
      }
    }
    gridVerts.push(-BP_RADIUS, BP_FLOOR, 0, BP_RADIUS, BP_FLOOR, 0, 0, BP_FLOOR, -BP_RADIUS, 0, BP_FLOOR, BP_RADIUS);
    const gGeo = track(new THREE.BufferGeometry());
    gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridVerts, 3));
    root.add(new THREE.LineSegments(gGeo, gridLineMat));

    if (kind === 'laptop') {
      // Lenovo Legion Y7000P 2024 (83DG) exploded view + external 27" HKC G27H2Classics.
      // Clearance map (model space):
      //   Deck   x -1.42..0.18  y -0.98..-0.88  z -0.37..0.73
      //   Board  y -0.87..-0.85 (floats 0.01 above deck)
      //   Parts  y -0.835..-0.785 (float 0.015 above board), ≥0.05 apart from each other
      //   Lid    hinged at deck rear edge, fully behind z = -0.37
      //   Monitor x ≥ 0.33 (0.15 gap to the laptop), stand on the grid floor
      const DX = -0.62;

      const mMobo = regionMat('mobo', [-1.25, -0.84, 0.6]);
      addWireBox(root, 1.6, 0.1, 1.1, mMobo, [DX, -0.93, 0.18]);
      addWireBox(root, 1.44, 0.02, 0.94, mMobo, [DX, -0.86, 0.18], [0, 0, 0], false);

      // Intel Core i7-14700HX (x -0.92..-0.64)
      const mCpu = regionMat('cpu', [-0.78, -0.74, -0.08]);
      addWireBox(root, 0.28, 0.05, 0.28, mCpu, [-0.78, -0.81, -0.08]);
      addWireBox(root, 0.14, 0.02, 0.14, mCpu, [-0.78, -0.775, -0.08], [0, 0, 0], false);

      // RTX 4060 Laptop GPU (x -0.60..-0.28) + twin cooling fans at both ends (x -1.33..-0.99 / -0.25..0.09)
      const mGpu = regionMat('gpu', [-0.44, -0.74, -0.08]);
      addWireBox(root, 0.32, 0.05, 0.28, mGpu, [-0.44, -0.81, -0.08]);
      addWireBox(root, 0.16, 0.02, 0.14, mGpu, [-0.44, -0.775, -0.08], [0, 0, 0], false);
      addWireCylinder(root, 0.17, 0.17, 0.05, 18, mGpu, [-1.16, -0.81, -0.08]);
      addWireCylinder(root, 0.17, 0.17, 0.05, 18, mGpu, [-0.08, -0.81, -0.08]);

      // Samsung 32GB DDR5-5600 dual SO-DIMM (x -1.23..-0.73)
      const mMem = regionMat('memory', [-0.98, -0.75, 0.38]);
      addWireBox(root, 0.5, 0.04, 0.11, mMem, [-0.98, -0.815, 0.3]);
      addWireBox(root, 0.5, 0.04, 0.11, mMem, [-0.98, -0.815, 0.46]);

      // WD_BLACK SN7100 1TB + YMTC 1024GB NVMe (x -0.59..-0.17)
      const mStor = regionMat('storage', [-0.38, -0.75, 0.38]);
      addWireBox(root, 0.42, 0.04, 0.11, mStor, [-0.38, -0.815, 0.3]);
      addWireBox(root, 0.42, 0.04, 0.11, mStor, [-0.38, -0.815, 0.46]);

      // Network & audio: AX211 M.2 card on board + side I/O port strips touching the deck flanks
      const mIo = regionMat('io', [-1.46, -0.88, 0.22]);
      addWireBox(root, 0.16, 0.03, 0.16, mIo, [0.0, -0.82, 0.38]);
      addWireBox(root, 0.05, 0.05, 0.56, mIo, [-1.455, -0.93, 0.22]);
      addWireBox(root, 0.05, 0.05, 0.3, mIo, [0.215, -0.93, 0.3]);

      // Displays
      const mDisp = regionMat('display', [1.05, 0.28, -0.22]);
      // 15.7" BOE lid: pivot on the deck rear edge, leaning back 15°; geometry kept strictly behind the hinge
      const lidPivot = new THREE.Group();
      lidPivot.position.set(DX, -0.88, -0.37);
      lidPivot.rotation.x = -0.26;
      root.add(lidPivot);
      addWireBox(lidPivot, 1.6, 1.0, 0.04, mDisp, [0, 0.52, -0.025]);
      addWireBox(lidPivot, 1.46, 0.86, 0.01, mDisp, [0, 0.53, 0.0], [0, 0, 0], false);

      // External 27" HKC monitor angled toward the user, with VESA bracket, neck and base touching face-to-face
      const monitor = new THREE.Group();
      monitor.position.set(1.05, 0, -0.25);
      monitor.rotation.y = -0.3;
      root.add(monitor);
      addWireBox(monitor, 1.5, 0.88, 0.06, mDisp, [0, -0.05, 0]); // panel z -0.03..0.03
      addWireBox(monitor, 1.38, 0.76, 0.01, mDisp, [0, -0.05, 0.035], [0, 0, 0], false); // screen face
      addWireBox(monitor, 0.2, 0.16, 0.03, mDisp, [0, -0.12, -0.045]); // VESA bracket z -0.06..-0.03
      addWireBox(monitor, 0.1, 0.88, 0.06, mDisp, [0, -0.54, -0.09]); // neck y -0.98..-0.10, z -0.12..-0.06
      addWireBox(monitor, 0.56, 0.04, 0.4, mDisp, [0, -1.0, -0.07]); // base y -1.02..-0.98
    } else if (kind === 'quadruped') {
      const mChassis = regionMat('chassis', [0, 0.1, 0]);
      addWireBox(root, 2.2, 0.42, 0.96, mChassis, [0, 0.1, 0]);
      const mAct = regionMat('actuator', [0.85, -0.55, 0.65]);
      for (const [lx, lz] of [
        [-0.82, -0.62],
        [0.82, -0.62],
        [-0.82, 0.62],
        [0.82, 0.62],
      ] as const) {
        addWireCylinder(root, 0.15, 0.15, 0.16, 12, mAct, [lx, 0.0, lz], [Math.PI / 2, 0, 0]);
        addWireBox(root, 0.12, 0.5, 0.1, mAct, [lx - 0.1, -0.32, lz], [0, 0, -0.34]);
        addWireBox(root, 0.1, 0.5, 0.09, mAct, [lx - 0.06, -0.76, lz], [0, 0, 0.3]);
      }
      const mComp = regionMat('compute', [0, 0.45, 0]);
      addWireBox(root, 0.95, 0.16, 0.6, mComp, [0, 0.4, 0]);
      const mSens = regionMat('sensor', [-1.25, 0.2, 0]);
      addWireBox(root, 0.2, 0.24, 0.5, mSens, [-1.2, 0.1, 0]);
      const mSafe = regionMat('safety', [1.25, 0.2, 0]);
      addWireBox(root, 0.2, 0.24, 0.4, mSafe, [1.2, 0.1, 0]);
    } else if (kind === 'arm') {
      const mBase = regionMat('base', [-0.65, -0.7, 0]);
      addWireCylinder(root, 0.56, 0.64, 0.3, 16, mBase, [-0.65, -0.9, 0]);
      addWireCylinder(root, 0.32, 0.36, 0.4, 14, mBase, [-0.65, -0.55, 0]);
      const mLinks = regionMat('links', [-0.2, 0.35, 0]);
      addWireBox(root, 0.18, 0.96, 0.18, mLinks, [-0.46, 0.1, 0], [0, 0, -0.42]);
      addWireBox(root, 1.0, 0.15, 0.15, mLinks, [0.22, 0.56, 0], [0, 0, -0.2]);
      const mEff = regionMat('effector', [1.0, 0.35, 0]);
      addWireBox(root, 0.16, 0.34, 0.24, mEff, [0.95, 0.36, 0]);
      const mCtrl = regionMat('controller', [0.9, -0.75, 0.6]);
      addWireBox(root, 0.9, 0.56, 0.6, mCtrl, [0.9, -0.77, 0.6]);
    } else {
      const mDisp = regionMat('display', [-0.28, 0.38, -0.4]);
      addWireBox(root, 1.7, 1.0, 0.08, mDisp, [-0.28, 0.3, -0.4]);
      const mHost = regionMat('host', [1.2, -0.1, -0.2]);
      addWireBox(root, 0.62, 1.2, 1.0, mHost, [1.2, -0.45, -0.2]);
      const mInput = regionMat('input', [-0.3, -0.95, 0.5]);
      addWireBox(root, 1.2, 0.06, 0.36, mInput, [-0.3, -1.0, 0.5]);
      const mDebug = regionMat('debug', [-1.35, -0.7, 0.2]);
      addWireBox(root, 0.44, 0.66, 0.6, mDebug, [-1.35, -0.7, 0.2]);
    }

    return { root, regions };
  }

  // Inspection point floats high above the bay: lowest blueprint point (grid, tilted) stays above y ≈ 0.75,
  // clearing open doors (≤ 0.58 within grid radius), crates (≤ 0.34) and the stowed arm (≤ 0.08).
  const liftPos = new THREE.Vector3(-0.3, 2.4, 0);
  const blueprintHost = new THREE.Group();
  blueprintHost.position.copy(liftPos);
  blueprintHost.visible = false;
  shuttleRoot.add(blueprintHost);

  const blueprintModels = items.map((item) => {
    const rig = buildEquipmentBlueprint(item.schematic);
    rig.root.visible = false;
    blueprintHost.add(rig.root);
    return rig;
  });

  const scanRingGeo = track(new THREE.RingGeometry(BP_RADIUS - 0.05, BP_RADIUS + 0.02, 64));
  const scanRingMat = track(
    new THREE.MeshBasicMaterial({ color: palette.signal, transparent: true, opacity: 0, side: THREE.DoubleSide }),
  );
  const scanRing = new THREE.Mesh(scanRingGeo, scanRingMat);
  scanRing.rotation.x = Math.PI / 2;
  blueprintHost.add(scanRing);

  // Background starfield
  const starGeo = track(new THREE.BufferGeometry());
  const starPos = new Float32Array(260 * 3);
  for (let i = 0; i < 260; i++) {
    starPos[i * 3] = (Math.random() - 0.5) * 42;
    starPos[i * 3 + 1] = (Math.random() - 0.5) * 26;
    starPos[i * 3 + 2] = -8 - Math.random() * 18;
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = track(
    new THREE.PointsMaterial({
      color: palette.inkMuted,
      size: 0.09,
      transparent: true,
      opacity: options.initialVariant === 'rigel' ? 0.5 : 0.16,
    }),
  );
  scene.add(new THREE.Points(starGeo, starMat));

  // ── 5. INTERACTION & CHOREOGRAPHY STATE MACHINE ──
  const overviewCamPos = new THREE.Vector3(-5.8, 5.4, 8.2);
  const overviewLookAt = new THREE.Vector3(-0.3, -0.1, 0);

  let selected = -1;
  let hovered = -1;
  let hotRegion: string | null = null;
  let busy = false;
  let ready = false;
  let unfolded = false;
  let pendingBay: number | null = options.initialBay ?? null;

  let introK = 0;
  let doorsK = 0;
  let dimK = 0;
  let unfoldK = 0;
  let scanY = -1.2;
  let signalK = 0;
  let carriedIdx = -1;

  const camPos = overviewCamPos.clone();
  const camLook = overviewLookAt.clone();

  const PITCH_MIN = -0.3;
  const PITCH_MAX = 0.35;
  let modelYaw = 0.52;
  let modelPitch = 0.16;
  let targetModelYaw = 0.52;
  let targetModelPitch = 0.16;
  let dragging = false;
  let lastDragX = 0;
  let lastDragY = 0;
  let pointerX = 0;
  let pointerY = 0;

  let alive = true;
  let fastForward = false;
  // Drive every transition from the scene's single render loop. Cancelling must
  // interrupt the awaiting choreography, not advance it to the next arm pose.
  const cancelled = Symbol('scene disposed');
  const transitions = new Set<{ step(now: number): void; cancel(): void }>();

  function start(action: Promise<void>) {
    void action.catch(error => {
      if (error !== cancelled) throw error;
    });
  }

  function tween(ms: number, fn: (t: number) => void): Promise<void> {
    if (!alive) return Promise.reject(cancelled);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || fastForward || ms <= 0) {
      fn(1);
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const t0 = performance.now();
      const transition = {
        step(now: number) {
          const k = clamp01((now - t0) / ms);
          fn(k);
          if (k === 1) {
            transitions.delete(transition);
            resolve();
          }
        },
        cancel: () => reject(cancelled),
      };
      transitions.add(transition);
    });
  }

  /** Rigid joint-space motion: each boom rotates (slerp) so lengths never stretch. */
  function moveArmTo(to: ArmPose, ms: number) {
    const from: ArmPose = { e: arm.e.clone(), w: arm.w.clone() };
    return tween(ms, (t) => {
      const k = easeInOut(t);
      slerpDir(from.e, to.e, k, arm.e);
      slerpDir(from.w, to.w, k, arm.w);
    });
  }

  /** Cartesian straight-line wrist motion (used for vertical approach / back-off). */
  function moveArmLinear(fromT: THREE.Vector3, toT: THREE.Vector3, ms: number) {
    const p = new THREE.Vector3();
    return tween(ms, (t) => {
      p.lerpVectors(fromT, toT, easeInOut(t));
      setArmPose(ikPose(p));
    });
  }

  const above = (p: THREE.Vector3, off: number) => new THREE.Vector3(p.x, p.y + off, p.z);

  /** Crate path from cradle to inspection point: rises first (y leads), then translates — never grazes neighbours. */
  function liftPath(slot: THREE.Vector3, s: number, out: THREE.Vector3) {
    const kx = easeInOut(s);
    const ky = easeOut(s);
    out.set(lerp(slot.x, liftPos.x, kx), lerp(slot.y, liftPos.y, ky), lerp(slot.z, liftPos.z, kx));
  }

  function fadeSignal(to: number, ms: number) {
    const from = signalK;
    return tween(ms, (t) => {
      signalK = lerp(from, to, t);
    });
  }

  function inspectedCamPose() {
    const isWide = width >= 860;
    return {
      pos: new THREE.Vector3(isWide ? 1.15 : 0.0, 3.05, isWide ? 6.25 : 6.9),
      look: new THREE.Vector3(isWide ? 0.65 : -0.3, 2.02, 0),
    };
  }

  function drainPending() {
    if (!alive || pendingBay === null) return;
    const next = pendingBay;
    pendingBay = null;
    start(next === -1 ? runCloseBay() : runOpenBay(next));
  }

  async function runOpenBay(idx: number) {
    if (!alive || idx < 0 || idx >= items.length) return;
    if (busy || !ready) {
      pendingBay = idx;
      return;
    }
    if (selected === idx && unfolded) return;

    busy = true;
    onPhaseChange?.({ selected, unfolded: false, busy: true });
    if (selected >= 0) await stowCurrentBay();
    if (!alive) return;

    selected = idx;
    onPhaseChange?.({ selected, unfolded: false, busy: true });
    const crate = crates[idx];
    const slot = crate.basePos.clone();

    // 1. Unstow: raise the straight arm out of the bay (rotates in the z = -0.98 plane, outboard of crates)
    start(fadeSignal(0.95, 300));
    await moveArmTo(READY_POSE, 340);
    // 2. Swing above the target crate, 3. descend vertically onto the grapple fixture
    await moveArmTo(ikPose(above(slot, HOVER_OFFSET)), 420);
    await moveArmLinear(above(slot, HOVER_OFFSET), above(slot, GRAB_OFFSET), 220);
    carriedIdx = idx;

    // 4. Lift crate to the inspection point while the camera dollies in
    const fromCam = camPos.clone();
    const fromLook = camLook.clone();
    const targetCam = inspectedCamPose();
    const cratePos = new THREE.Vector3();
    await tween(660, (t) => {
      liftPath(slot, t, cratePos);
      crate.group.position.copy(cratePos);
      setArmPose(ikPose(above(cratePos, GRAB_OFFSET)));
      const k = easeInOut(t);
      camPos.lerpVectors(fromCam, targetCam.pos, k);
      camLook.lerpVectors(fromLook, targetCam.look, k);
      dimK = k;
    });

    // 5. Release: back off vertically, then fold the arm back flat onto the sill BEFORE unfolding
    await moveArmLinear(above(liftPos, GRAB_OFFSET), above(liftPos, HOVER_OFFSET), 200);
    await moveArmTo(READY_POSE, 380);
    await moveArmTo(STOW_POSE, 320);
    start(fadeSignal(0.3, 260));

    // 6. Laser-scan sweep dissolves the crate into the rotatable 3D equipment blueprint
    blueprintModels.forEach((m, i) => {
      m.root.visible = i === idx;
    });
    blueprintHost.visible = true;
    targetModelYaw = 0.52;
    targetModelPitch = 0.16;
    await tween(540, (t) => {
      const k = easeOut(t);
      unfoldK = k;
      scanY = BP_FLOOR + 1.5 * k;
      scanRingMat.opacity = Math.sin(k * Math.PI) * 0.85;
      crate.group.visible = k < 0.45;
      blueprintHost.scale.setScalar(0.35 + 0.65 * k);
    });
    if (!alive) return;
    scanRingMat.opacity = 0;

    unfolded = true;
    busy = false;
    fastForward = false;
    onPhaseChange?.({ selected, unfolded: true, busy: false });
    drainPending();
  }

  async function stowCurrentBay() {
    if (selected < 0) return;
    const idx = selected;
    const crate = crates[idx];
    const slot = crate.basePos.clone();

    unfolded = false;
    onPhaseChange?.({ selected, unfolded: false, busy: true });

    // Fold blueprint back into the floating crate (arm is stowed on the sill meanwhile)
    await tween(360, (t) => {
      const k = 1 - easeInOut(t);
      unfoldK = k;
      scanY = BP_FLOOR + 1.5 * k;
      scanRingMat.opacity = Math.sin(t * Math.PI) * 0.7;
      crate.group.visible = k < 0.55;
      blueprintHost.scale.setScalar(0.35 + 0.65 * k);
    });
    scanRingMat.opacity = 0;
    blueprintHost.visible = false;
    crate.group.visible = true;

    // Arm comes back: unstow → hover → vertical grapple
    start(fadeSignal(0.95, 260));
    await moveArmTo(READY_POSE, 320);
    await moveArmTo(ikPose(above(liftPos, HOVER_OFFSET)), 380);
    await moveArmLinear(above(liftPos, HOVER_OFFSET), above(liftPos, GRAB_OFFSET), 200);

    // Lower crate back along the reversed lift path, camera pulls back to the overview
    const fromCam = camPos.clone();
    const fromLook = camLook.clone();
    const cratePos = new THREE.Vector3();
    await tween(580, (t) => {
      liftPath(slot, 1 - t, cratePos);
      crate.group.position.copy(cratePos);
      setArmPose(ikPose(above(cratePos, GRAB_OFFSET)));
      const k = easeInOut(t);
      camPos.lerpVectors(fromCam, overviewCamPos, k);
      camLook.lerpVectors(fromLook, overviewLookAt, k);
      dimK = 1 - k;
    });
    crate.group.position.copy(slot);
    carriedIdx = -1;

    // Back off and restow straight along the sill
    await moveArmLinear(above(slot, GRAB_OFFSET), above(slot, HOVER_OFFSET), 200);
    await moveArmTo(READY_POSE, 380);
    await moveArmTo(STOW_POSE, 320);
    start(fadeSignal(0, 260));

    selected = -1;
  }

  async function runCloseBay() {
    if (!alive) return;
    if (busy || !ready) {
      pendingBay = -1;
      return;
    }
    if (selected < 0) return;
    busy = true;
    await stowCurrentBay();
    if (!alive) return;
    busy = false;
    fastForward = false;
    onPhaseChange?.({ selected: -1, unfolded: false, busy: false });
    drainPending();
  }

  // Arrival: orbiter glides in, then doors open; selection is queued until the bay is fully open
  async function arrive() {
    await tween(820, (t) => {
      introK = easeOut(t);
    });
    await tween(760, (t) => {
      doorsK = easeInOut(t);
    });
    ready = true;
    drainPending();
  }
  start(arrive());

  const onPointerDown = (e: PointerEvent) => {
    if (!unfolded) return;
    if ((e.target as HTMLElement).closest('button, a, aside')) return;
    dragging = true;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    container.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    const rect = container.getBoundingClientRect();
    pointerX = ((e.clientX - rect.left) / Math.max(rect.width, 1) - 0.5) * 2;
    pointerY = ((e.clientY - rect.top) / Math.max(rect.height, 1) - 0.5) * 2;
    if (dragging && unfolded) {
      const dx = e.clientX - lastDragX;
      const dy = e.clientY - lastDragY;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      targetModelYaw += dx * 0.0085;
      targetModelPitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, targetModelPitch + dy * 0.0065));
    }
  };
  const onPointerUp = (e: PointerEvent) => {
    dragging = false;
    if (container.hasPointerCapture?.(e.pointerId)) {
      container.releasePointerCapture?.(e.pointerId);
    }
  };
  const cancelDrag = () => {
    dragging = false;
  };

  container.addEventListener('pointerdown', onPointerDown);
  container.addEventListener('pointercancel', cancelDrag);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('blur', cancelDrag);

  const resizeObserver = new ResizeObserver(() => {
    width = Math.max(container.clientWidth, 320);
    height = Math.max(container.clientHeight, 320);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    if (unfolded && !busy) {
      const target = inspectedCamPose();
      camPos.copy(target.pos);
      camLook.copy(target.look);
    }
  });
  resizeObserver.observe(container);

  function applyPaletteColors(variant: ThemeVariant) {
    palette = readBayPalette(variant);
    coreFillMat.color.copy(palette.ground);
    shuttleLineMat.color.copy(palette.ink);
    shuttleDimLineMat.color.copy(palette.inkMuted);
    armLineMat.color.copy(palette.ink);
    signalLineMat.color.copy(palette.signal);
    signalSolidMat.color.copy(palette.signal);
    scanRingMat.color.copy(palette.signal);
    gridLineMat.color.copy(palette.inkMuted);
    starMat.color.copy(palette.inkMuted);
    starMat.opacity = variant === 'rigel' ? 0.5 : 0.16;
  }

  const projVec = new THREE.Vector3();
  let rafId = 0;
  let lastNow = performance.now();
  let simTime = 0;

  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const animate = (now: number) => {
    if (!alive) return;
    rafId = requestAnimationFrame(animate);
    for (const transition of transitions) transition.step(now);
    const dt = Math.min(0.05, (now - lastNow) / 1000);
    lastNow = now;
    if (!reduceMotion) simTime += dt;

    const driftAmt = reduceMotion ? 0 : 1 - dimK;
    shuttleRoot.position.x = (1 - introK) * 4.5 + Math.sin(simTime * 0.45) * 0.08 * driftAmt;
    shuttleRoot.position.y = Math.cos(simTime * 0.38) * 0.07 * driftAmt;
    shuttleRoot.rotation.z = Math.sin(simTime * 0.28) * 0.015 * driftAmt;

    leftDoorPivot.rotation.x = -clamp01(doorsK / 0.88) * THREE.MathUtils.degToRad(148);
    rightDoorPivot.rotation.x = clamp01((doorsK - 0.12) / 0.88) * THREE.MathUtils.degToRad(148);

    const baseOpacity = 1 - dimK * 0.78;
    shuttleLineMat.opacity = 0.58 * baseOpacity;
    shuttleDimLineMat.opacity = 0.34 * baseOpacity;
    armLineMat.opacity = 0.88 * (1 - dimK * 0.45);
    signalLineMat.opacity = signalK;

    crates.forEach((crate, idx) => {
      const isHot = idx === hovered || idx === selected || idx === carriedIdx;
      crate.mat.color.copy(isHot ? palette.signal : palette.ink);
      crate.mat.opacity = (isHot ? 0.96 : 0.72) * (idx === carriedIdx ? 1 : baseOpacity);
    });

    applyArm();

    if (unfolded && !dragging && !reduceMotion) targetModelYaw += dt * (hotRegion ? 0.05 : 0.22);
    modelYaw += (targetModelYaw - modelYaw) * Math.min(1, dt * 8);
    modelPitch += (targetModelPitch - modelPitch) * Math.min(1, dt * 8);
    blueprintHost.rotation.y = modelYaw;
    blueprintHost.rotation.x = modelPitch;
    scanRing.position.y = scanY;

    if (selected >= 0 && blueprintModels[selected]) {
      for (const [regionName, entry] of blueprintModels[selected].regions.entries()) {
        const isHot = hotRegion === regionName;
        for (const m of entry.mats) {
          m.color.copy(isHot ? palette.signal : palette.ink);
          m.opacity = hotRegion ? (isHot ? 1.0 : 0.34) : 0.88;
        }
      }
    }

    const px = reduceMotion ? 0 : pointerX * (unfolded ? 0.14 : 0.36);
    const py = reduceMotion ? 0 : pointerY * (unfolded ? 0.1 : 0.26);
    camera.position.set(camPos.x + px, camPos.y - py, camPos.z);
    camera.lookAt(camLook);

    renderer.render(scene, camera);

    if (onProject) {
      const tags: ProjectedBayTag[] = crates.map((c, idx) => {
        c.group.getWorldPosition(projVec);
        projVec.y += 0.56;
        projVec.project(camera);
        return {
          index: idx,
          x: (projVec.x * 0.5 + 0.5) * width,
          y: (-projVec.y * 0.5 + 0.5) * height,
          visible: projVec.z < 1 && selected < 0 && !busy && introK > 0.6,
        };
      });

      const callouts: ProjectedCallout[] = [];
      if (unfolded && selected >= 0 && items[selected] && blueprintModels[selected]) {
        const activeRig = blueprintModels[selected];
        for (const spec of items[selected].specs) {
          const reg = activeRig.regions.get(spec.region);
          if (!reg) continue;
          projVec.copy(reg.anchor);
          blueprintHost.localToWorld(projVec);
          projVec.project(camera);
          callouts.push({
            partNo: spec.partNo,
            region: spec.region,
            x: (projVec.x * 0.5 + 0.5) * width,
            y: (-projVec.y * 0.5 + 0.5) * height,
            visible: projVec.z < 1 && unfoldK > 0.75,
          });
        }
      }
      onProject({ tags, callouts });
    }
  };

  rafId = requestAnimationFrame(animate);

  return {
    selectBay(idx) {
      start(runOpenBay(idx));
    },
    closeBay() {
      start(runCloseBay());
    },
    setHoverBay(idx) {
      hovered = idx;
    },
    setHotRegion(region) {
      hotRegion = region;
    },
    nudgeRotation(dYaw, dPitch = 0) {
      if (!unfolded) return;
      targetModelYaw += dYaw;
      targetModelPitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, targetModelPitch + dPitch));
    },
    skipAnimation() {
      if (!busy) return;
      fastForward = true;
      for (const transition of Array.from(transitions)) {
        transition.step(Number.POSITIVE_INFINITY);
      }
    },
    setTheme(variant) {
      applyPaletteColors(variant);
    },
    dispose() {
      if (!alive) return;
      alive = false;
      cancelAnimationFrame(rafId);
      pendingBay = null;
      for (const transition of transitions) transition.cancel();
      transitions.clear();
      resizeObserver.disconnect();
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('blur', cancelDrag);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
    },
  };
}
