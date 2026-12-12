import * as THREE from 'three';
import type { JointStatePayload, Pose3 } from '@xc-wiki/xc-core';

export interface UrdfOrigin {
  xyz: [number, number, number];
  rpy: [number, number, number];
}

export type UrdfGeometry =
  | { kind: 'box'; size: [number, number, number] }
  | { kind: 'cylinder'; radius: number; length: number }
  | { kind: 'sphere'; radius: number };

export interface UrdfVisual {
  origin: UrdfOrigin;
  geometry: UrdfGeometry;
  color: [number, number, number, number];
}

export interface UrdfLink {
  name: string;
  visuals: UrdfVisual[];
}

export type UrdfJointType = 'revolute' | 'continuous' | 'prismatic' | 'fixed';

export interface UrdfJoint {
  name: string;
  type: UrdfJointType;
  parent: string;
  child: string;
  origin: UrdfOrigin;
  axis: [number, number, number];
  lower?: number;
  upper?: number;
}

export interface UrdfModel {
  name: string;
  rootLink: string;
  links: Map<string, UrdfLink>;
  joints: Map<string, UrdfJoint>;
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const key = match[1]!;
    const val = match[2] ?? match[3] ?? '';
    attrs[key] = val;
  }
  return attrs;
}

function parseXmlTree(xml: string): XmlNode | null {
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .trim();

  const tagRe = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)([^>]*?)(\/?)\s*>/g;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const isClosing = match[1] === '/';
    const tag = match[2]!;
    const attrStr = match[3] ?? '';
    const isSelfClosing = match[4] === '/';

    if (isClosing) {
      while (stack.length > 0) {
        const top = stack.pop()!;
        if (top.tag === tag) break;
      }
      continue;
    }

    const node: XmlNode = {
      tag,
      attrs: parseAttributes(attrStr),
      children: [],
    };

    if (stack.length === 0) {
      root = node;
    } else {
      stack[stack.length - 1]!.children.push(node);
    }

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function parseVec3(raw: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!raw) return fallback;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length < 3) return fallback;
  const x = parts[0]!;
  const y = parts[1]!;
  const z = parts[2]!;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return fallback;
  return [x, y, z];
}

function parseRgba(
  raw: string | undefined,
  fallback: [number, number, number, number] = [0.76, 0.78, 0.84, 1],
): [number, number, number, number] {
  if (!raw) return fallback;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length < 3) return fallback;
  const r = Number.isFinite(parts[0]) ? Math.max(0, Math.min(1, parts[0]!)) : fallback[0];
  const g = Number.isFinite(parts[1]) ? Math.max(0, Math.min(1, parts[1]!)) : fallback[1];
  const b = Number.isFinite(parts[2]) ? Math.max(0, Math.min(1, parts[2]!)) : fallback[2];
  const a = parts.length >= 4 && Number.isFinite(parts[3]) ? Math.max(0, Math.min(1, parts[3]!)) : 1;
  return [r, g, b, a];
}

function parseOrigin(node: XmlNode | undefined): UrdfOrigin {
  if (!node) return { xyz: [0, 0, 0], rpy: [0, 0, 0] };
  return {
    xyz: parseVec3(node.attrs.xyz, [0, 0, 0]),
    rpy: parseVec3(node.attrs.rpy, [0, 0, 0]),
  };
}

/**
 * Parses a URDF XML document into link and joint structures without external XML dependencies.
 */
export function parseUrdfXml(xml: string): UrdfModel {
  const root = parseXmlTree(xml);
  if (!root || root.tag !== 'robot') {
    throw new Error('Invalid URDF XML: missing <robot> root element');
  }

  const robotName = root.attrs.name || 'robot';
  const materials = new Map<string, [number, number, number, number]>();
  const links = new Map<string, UrdfLink>();
  const joints = new Map<string, UrdfJoint>();
  const childLinks = new Set<string>();

  for (const child of root.children) {
    if (child.tag === 'material' && child.attrs.name) {
      const colorNode = child.children.find((c) => c.tag === 'color');
      if (colorNode?.attrs.rgba) {
        materials.set(child.attrs.name, parseRgba(colorNode.attrs.rgba));
      }
    }
  }

  for (const child of root.children) {
    if (child.tag === 'link') {
      const name = child.attrs.name;
      if (!name) continue;
      const visuals: UrdfVisual[] = [];

      for (const vNode of child.children) {
        if (vNode.tag !== 'visual') continue;
        const origin = parseOrigin(vNode.children.find((c) => c.tag === 'origin'));
        const geomNode = vNode.children.find((c) => c.tag === 'geometry');
        const matNode = vNode.children.find((c) => c.tag === 'material');

        let color: [number, number, number, number] = [0.76, 0.78, 0.84, 1];
        if (matNode) {
          const colorNode = matNode.children.find((c) => c.tag === 'color');
          if (colorNode?.attrs.rgba) {
            color = parseRgba(colorNode.attrs.rgba);
          } else if (matNode.attrs.name && materials.has(matNode.attrs.name)) {
            color = materials.get(matNode.attrs.name)!;
          }
        }

        if (!geomNode) continue;
        let geometry: UrdfGeometry | null = null;
        for (const shape of geomNode.children) {
          if (shape.tag === 'box') {
            geometry = { kind: 'box', size: parseVec3(shape.attrs.size, [0.1, 0.1, 0.1]) };
            break;
          }
          if (shape.tag === 'cylinder') {
            const radius = Number(shape.attrs.radius ?? 0.05);
            const length = Number(shape.attrs.length ?? 0.2);
            geometry = {
              kind: 'cylinder',
              radius: Number.isFinite(radius) && radius > 0 ? radius : 0.05,
              length: Number.isFinite(length) && length > 0 ? length : 0.2,
            };
            break;
          }
          if (shape.tag === 'sphere') {
            const radius = Number(shape.attrs.radius ?? 0.05);
            geometry = {
              kind: 'sphere',
              radius: Number.isFinite(radius) && radius > 0 ? radius : 0.05,
            };
            break;
          }
        }

        if (geometry) {
          visuals.push({ origin, geometry, color });
        }
      }

      links.set(name, { name, visuals });
    } else if (child.tag === 'joint') {
      const name = child.attrs.name;
      const rawType = (child.attrs.type || 'fixed') as UrdfJointType;
      const parentName = child.children.find((c) => c.tag === 'parent')?.attrs.link ?? '';
      const childName = child.children.find((c) => c.tag === 'child')?.attrs.link ?? '';
      if (!name || !parentName || !childName) continue;

      const origin = parseOrigin(child.children.find((c) => c.tag === 'origin'));
      const axisNode = child.children.find((c) => c.tag === 'axis');
      const axisRaw = parseVec3(axisNode?.attrs.xyz, [1, 0, 0]);
      const axisNorm = Math.hypot(axisRaw[0], axisRaw[1], axisRaw[2]);
      const axis: [number, number, number] =
        axisNorm > 1e-9
          ? [axisRaw[0] / axisNorm, axisRaw[1] / axisNorm, axisRaw[2] / axisNorm]
          : [1, 0, 0];

      const limitNode = child.children.find((c) => c.tag === 'limit');
      const lower = limitNode?.attrs.lower !== undefined ? Number(limitNode.attrs.lower) : undefined;
      const upper = limitNode?.attrs.upper !== undefined ? Number(limitNode.attrs.upper) : undefined;

      const type: UrdfJointType =
        rawType === 'revolute' || rawType === 'continuous' || rawType === 'prismatic' || rawType === 'fixed'
          ? rawType
          : 'fixed';

      joints.set(name, {
        name,
        type,
        parent: parentName,
        child: childName,
        origin,
        axis,
        lower: lower !== undefined && Number.isFinite(lower) ? lower : undefined,
        upper: upper !== undefined && Number.isFinite(upper) ? upper : undefined,
      });
      childLinks.add(childName);
    }
  }

  let rootLink = '';
  for (const linkName of links.keys()) {
    if (!childLinks.has(linkName)) {
      rootLink = linkName;
      break;
    }
  }
  if (!rootLink && links.size > 0) {
    rootLink = links.keys().next().value ?? '';
  }

  return {
    name: robotName,
    rootLink,
    links,
    joints,
  };
}

export const QUADRUPED_URDF_XML = `<?xml version="1.0"?>
<robot name="xc_quadruped">
  <material name="klein_blue"><color rgba="0.0 0.18 0.65 1.0"/></material>
  <material name="carbon_dark"><color rgba="0.13 0.15 0.18 1.0"/></material>
  <material name="alloy_gray"><color rgba="0.65 0.68 0.74 1.0"/></material>
  <material name="rubber_tip"><color rgba="0.08 0.09 0.11 1.0"/></material>

  <link name="base_link">
    <visual>
      <origin xyz="0 0 0" rpy="0 0 0"/>
      <geometry><box size="0.46 0.22 0.11"/></geometry>
      <material name="carbon_dark"/>
    </visual>
    <visual>
      <origin xyz="0.16 0 0.065" rpy="0 0 0"/>
      <geometry><box size="0.10 0.14 0.03"/></geometry>
      <material name="klein_blue"/>
    </visual>
    <visual>
      <origin xyz="0.21 0 0.03" rpy="0 1.5708 0"/>
      <geometry><cylinder radius="0.025" length="0.04"/></geometry>
      <material name="alloy_gray"/>
    </visual>
  </link>

  <!-- Front Left Leg -->
  <link name="fl_hip_link"><visual><origin xyz="0 0 0" rpy="1.5708 0 0"/><geometry><cylinder radius="0.038" length="0.06"/></geometry><material name="klein_blue"/></visual></link>
  <joint name="fl_hip_joint" type="revolute">
    <parent link="base_link"/><child link="fl_hip_link"/>
    <origin xyz="0.18 0.12 0" rpy="0 0 0"/><axis xyz="1 0 0"/>
    <limit lower="-0.8" upper="0.8"/>
  </joint>
  <link name="fl_thigh_link"><visual><origin xyz="0 0 -0.105" rpy="0 0 0"/><geometry><box size="0.045 0.035 0.21"/></geometry><material name="alloy_gray"/></visual></link>
  <joint name="fl_thigh_joint" type="revolute">
    <parent link="fl_hip_link"/><child link="fl_thigh_link"/>
    <origin xyz="0 0.045 0" rpy="0 0.45 0"/><axis xyz="0 1 0"/>
    <limit lower="-1.5" upper="1.5"/>
  </joint>
  <link name="fl_calf_link">
    <visual><origin xyz="0 0 -0.10" rpy="0 0 0"/><geometry><cylinder radius="0.016" length="0.20"/></geometry><material name="carbon_dark"/></visual>
    <visual><origin xyz="0 0 -0.205" rpy="0 0 0"/><geometry><sphere radius="0.022"/></geometry><material name="rubber_tip"/></visual>
  </link>
  <joint name="fl_calf_joint" type="revolute">
    <parent link="fl_thigh_link"/><child link="fl_calf_link"/>
    <origin xyz="0 0 -0.21" rpy="0 -0.90 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.4" upper="0.2"/>
  </joint>

  <!-- Front Right Leg -->
  <link name="fr_hip_link"><visual><origin xyz="0 0 0" rpy="1.5708 0 0"/><geometry><cylinder radius="0.038" length="0.06"/></geometry><material name="klein_blue"/></visual></link>
  <joint name="fr_hip_joint" type="revolute">
    <parent link="base_link"/><child link="fr_hip_link"/>
    <origin xyz="0.18 -0.12 0" rpy="0 0 0"/><axis xyz="1 0 0"/>
    <limit lower="-0.8" upper="0.8"/>
  </joint>
  <link name="fr_thigh_link"><visual><origin xyz="0 0 -0.105" rpy="0 0 0"/><geometry><box size="0.045 0.035 0.21"/></geometry><material name="alloy_gray"/></visual></link>
  <joint name="fr_thigh_joint" type="revolute">
    <parent link="fr_hip_link"/><child link="fr_thigh_link"/>
    <origin xyz="0 -0.045 0" rpy="0 0.45 0"/><axis xyz="0 1 0"/>
    <limit lower="-1.5" upper="1.5"/>
  </joint>
  <link name="fr_calf_link">
    <visual><origin xyz="0 0 -0.10" rpy="0 0 0"/><geometry><cylinder radius="0.016" length="0.20"/></geometry><material name="carbon_dark"/></visual>
    <visual><origin xyz="0 0 -0.205" rpy="0 0 0"/><geometry><sphere radius="0.022"/></geometry><material name="rubber_tip"/></visual>
  </link>
  <joint name="fr_calf_joint" type="revolute">
    <parent link="fr_thigh_link"/><child link="fr_calf_link"/>
    <origin xyz="0 0 -0.21" rpy="0 -0.90 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.4" upper="0.2"/>
  </joint>

  <!-- Rear Left Leg -->
  <link name="rl_hip_link"><visual><origin xyz="0 0 0" rpy="1.5708 0 0"/><geometry><cylinder radius="0.038" length="0.06"/></geometry><material name="klein_blue"/></visual></link>
  <joint name="rl_hip_joint" type="revolute">
    <parent link="base_link"/><child link="rl_hip_link"/>
    <origin xyz="-0.18 0.12 0" rpy="0 0 0"/><axis xyz="1 0 0"/>
    <limit lower="-0.8" upper="0.8"/>
  </joint>
  <link name="rl_thigh_link"><visual><origin xyz="0 0 -0.105" rpy="0 0 0"/><geometry><box size="0.045 0.035 0.21"/></geometry><material name="alloy_gray"/></visual></link>
  <joint name="rl_thigh_joint" type="revolute">
    <parent link="rl_hip_link"/><child link="rl_thigh_link"/>
    <origin xyz="0 0.045 0" rpy="0 0.45 0"/><axis xyz="0 1 0"/>
    <limit lower="-1.5" upper="1.5"/>
  </joint>
  <link name="rl_calf_link">
    <visual><origin xyz="0 0 -0.10" rpy="0 0 0"/><geometry><cylinder radius="0.016" length="0.20"/></geometry><material name="carbon_dark"/></visual>
    <visual><origin xyz="0 0 -0.205" rpy="0 0 0"/><geometry><sphere radius="0.022"/></geometry><material name="rubber_tip"/></visual>
  </link>
  <joint name="rl_calf_joint" type="revolute">
    <parent link="rl_thigh_link"/><child link="rl_calf_link"/>
    <origin xyz="0 0 -0.21" rpy="0 -0.90 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.4" upper="0.2"/>
  </joint>

  <!-- Rear Right Leg -->
  <link name="rr_hip_link"><visual><origin xyz="0 0 0" rpy="1.5708 0 0"/><geometry><cylinder radius="0.038" length="0.06"/></geometry><material name="klein_blue"/></visual></link>
  <joint name="rr_hip_joint" type="revolute">
    <parent link="base_link"/><child link="rr_hip_link"/>
    <origin xyz="-0.18 -0.12 0" rpy="0 0 0"/><axis xyz="1 0 0"/>
    <limit lower="-0.8" upper="0.8"/>
  </joint>
  <link name="rr_thigh_link"><visual><origin xyz="0 0 -0.105" rpy="0 0 0"/><geometry><box size="0.045 0.035 0.21"/></geometry><material name="alloy_gray"/></visual></link>
  <joint name="rr_thigh_joint" type="revolute">
    <parent link="rr_hip_link"/><child link="rr_thigh_link"/>
    <origin xyz="0 -0.045 0" rpy="0 0.45 0"/><axis xyz="0 1 0"/>
    <limit lower="-1.5" upper="1.5"/>
  </joint>
  <link name="rr_calf_link">
    <visual><origin xyz="0 0 -0.10" rpy="0 0 0"/><geometry><cylinder radius="0.016" length="0.20"/></geometry><material name="carbon_dark"/></visual>
    <visual><origin xyz="0 0 -0.205" rpy="0 0 0"/><geometry><sphere radius="0.022"/></geometry><material name="rubber_tip"/></visual>
  </link>
  <joint name="rr_calf_joint" type="revolute">
    <parent link="rr_thigh_link"/><child link="rr_calf_link"/>
    <origin xyz="0 0 -0.21" rpy="0 -0.90 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.4" upper="0.2"/>
  </joint>
</robot>`;

export const ARM_6DOF_URDF_XML = `<?xml version="1.0"?>
<robot name="xc_arm_6dof">
  <material name="klein_blue"><color rgba="0.0 0.18 0.65 1.0"/></material>
  <material name="carbon_dark"><color rgba="0.13 0.15 0.18 1.0"/></material>
  <material name="alloy_gray"><color rgba="0.70 0.74 0.80 1.0"/></material>

  <link name="base_link">
    <visual><origin xyz="0 0 0.04" rpy="0 0 0"/><geometry><cylinder radius="0.09" length="0.08"/></geometry><material name="carbon_dark"/></visual>
  </link>

  <link name="link_1">
    <visual><origin xyz="0 0 0.07" rpy="0 0 0"/><geometry><cylinder radius="0.055" length="0.14"/></geometry><material name="klein_blue"/></visual>
  </link>
  <joint name="joint_1" type="revolute">
    <parent link="base_link"/><child link="link_1"/>
    <origin xyz="0 0 0.08" rpy="0 0 0"/><axis xyz="0 0 1"/>
    <limit lower="-3.14" upper="3.14"/>
  </joint>

  <link name="link_2">
    <visual><origin xyz="0 0 0.14" rpy="0 0 0"/><geometry><box size="0.065 0.065 0.28"/></geometry><material name="alloy_gray"/></visual>
  </link>
  <joint name="joint_2" type="revolute">
    <parent link="link_1"/><child link="link_2"/>
    <origin xyz="0 0 0.14" rpy="0 0 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.0" upper="2.0"/>
  </joint>

  <link name="link_3">
    <visual><origin xyz="0 0 0.12" rpy="0 0 0"/><geometry><cylinder radius="0.042" length="0.24"/></geometry><material name="klein_blue"/></visual>
  </link>
  <joint name="joint_3" type="revolute">
    <parent link="link_2"/><child link="link_3"/>
    <origin xyz="0 0 0.28" rpy="0 0 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.4" upper="2.4"/>
  </joint>

  <link name="link_4">
    <visual><origin xyz="0 0 0.05" rpy="0 0 0"/><geometry><cylinder radius="0.036" length="0.10"/></geometry><material name="alloy_gray"/></visual>
  </link>
  <joint name="joint_4" type="revolute">
    <parent link="link_3"/><child link="link_4"/>
    <origin xyz="0 0 0.24" rpy="0 0 0"/><axis xyz="0 0 1"/>
    <limit lower="-3.14" upper="3.14"/>
  </joint>

  <link name="link_5">
    <visual><origin xyz="0 0 0.04" rpy="0 0 0"/><geometry><box size="0.05 0.05 0.08"/></geometry><material name="carbon_dark"/></visual>
  </link>
  <joint name="joint_5" type="revolute">
    <parent link="link_4"/><child link="link_5"/>
    <origin xyz="0 0 0.10" rpy="0 0 0"/><axis xyz="0 1 0"/>
    <limit lower="-2.1" upper="2.1"/>
  </joint>

  <link name="link_6">
    <visual><origin xyz="0 0 0.03" rpy="0 0 0"/><geometry><cylinder radius="0.032" length="0.06"/></geometry><material name="klein_blue"/></visual>
    <visual><origin xyz="0 0.025 0.075" rpy="0 0 0"/><geometry><box size="0.015 0.012 0.04"/></geometry><material name="alloy_gray"/></visual>
    <visual><origin xyz="0 -0.025 0.075" rpy="0 0 0"/><geometry><box size="0.015 0.012 0.04"/></geometry><material name="alloy_gray"/></visual>
  </link>
  <joint name="joint_6" type="continuous">
    <parent link="link_5"/><child link="link_6"/>
    <origin xyz="0 0 0.08" rpy="0 0 0"/><axis xyz="0 0 1"/>
  </joint>
</robot>`;

interface UrdfJointRuntime {
  spec: UrdfJoint;
  object: THREE.Object3D;
  originPos: THREE.Vector3;
  originQuat: THREE.Quaternion;
  axis: THREE.Vector3;
}

function originToTransform(origin: UrdfOrigin, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
  outPos.set(origin.xyz[0], origin.xyz[1], origin.xyz[2]);
  // URDF rpy = roll (X), pitch (Y), yaw (Z) extrinsic = ZYX intrinsic
  const euler = new THREE.Euler(origin.rpy[0], origin.rpy[1], origin.rpy[2], 'ZYX');
  outQuat.setFromEuler(euler);
}

/**
 * Builds and animates a Three.js URDF kinematic hierarchy in-place with zero per-frame allocations.
 */
export class UrdfModelLayer {
  readonly root = new THREE.Group();

  private model: UrdfModel | null = null;
  private readonly jointRuntimes = new Map<string, UrdfJointRuntime>();
  private readonly linkObjects = new Map<string, THREE.Object3D>();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  // Pre-allocated scratch math objects for zero-allocation joint updates
  private readonly scratchQuat = new THREE.Quaternion();

  constructor(preset?: 'quadruped' | 'arm') {
    this.root.name = 'urdf-root';
    if (preset) {
      this.loadPreset(preset);
    }
  }

  getModel(): UrdfModel | null {
    return this.model;
  }

  getJointNames(): string[] {
    return Array.from(this.jointRuntimes.keys());
  }

  getLinkNames(): string[] {
    return Array.from(this.linkObjects.keys());
  }

  getJointObject(name: string): THREE.Object3D | undefined {
    return this.jointRuntimes.get(name)?.object;
  }

  loadPreset(preset: 'quadruped' | 'arm'): UrdfModel {
    return this.loadXml(preset === 'arm' ? ARM_6DOF_URDF_XML : QUADRUPED_URDF_XML);
  }

  loadXml(xml: string): UrdfModel {
    this.clearModel();
    const model = parseUrdfXml(xml);
    this.model = model;

    // Create Object3D for every link
    for (const [linkName, link] of model.links.entries()) {
      const linkObj = new THREE.Group();
      linkObj.name = `link:${linkName}`;

      for (const visual of link.visuals) {
        const geom = this.createGeometry(visual.geometry);
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(visual.color[0], visual.color[1], visual.color[2]),
          opacity: visual.color[3],
          transparent: visual.color[3] < 0.999,
          roughness: 0.45,
          metalness: 0.25,
        });
        this.geometries.push(geom);
        this.materials.push(mat);

        const mesh = new THREE.Mesh(geom, mat);
        originToTransform(visual.origin, mesh.position, mesh.quaternion);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        linkObj.add(mesh);
      }

      this.linkObjects.set(linkName, linkObj);
    }

    // Wire joints between parent and child links
    for (const [jointName, joint] of model.joints.entries()) {
      const parentObj = this.linkObjects.get(joint.parent);
      const childObj = this.linkObjects.get(joint.child);
      if (!parentObj || !childObj) continue;

      const jointObj = new THREE.Group();
      jointObj.name = `joint:${jointName}`;

      const originPos = new THREE.Vector3();
      const originQuat = new THREE.Quaternion();
      originToTransform(joint.origin, originPos, originQuat);
      jointObj.position.copy(originPos);
      jointObj.quaternion.copy(originQuat);

      parentObj.add(jointObj);
      jointObj.add(childObj);

      this.jointRuntimes.set(jointName, {
        spec: joint,
        object: jointObj,
        originPos,
        originQuat,
        axis: new THREE.Vector3(joint.axis[0], joint.axis[1], joint.axis[2]).normalize(),
      });
    }

    const rootObj = this.linkObjects.get(model.rootLink);
    if (rootObj) {
      this.root.add(rootObj);
    }

    return model;
  }

  resetJointState(): void {
    for (const { object, originPos, originQuat } of this.jointRuntimes.values()) {
      object.position.copy(originPos);
      object.quaternion.copy(originQuat);
    }
  }

  setRootPose(pose: Pose3): void {
    this.root.position.set(pose.x, pose.y, pose.z);
    this.root.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
  }

  /**
   * Updates URDF joint Object3D transforms in-place from JointStatePayload without heap allocations.
   */
  applyJointState(payload: JointStatePayload): number {
    let updated = 0;
    const count = Math.min(payload.names.length, payload.positions.length);

    for (let i = 0; i < count; i++) {
      const name = payload.names[i]!;
      const value = payload.positions[i]!;
      if (!Number.isFinite(value)) continue;

      const runtime = this.jointRuntimes.get(name);
      if (!runtime || runtime.spec.type === 'fixed') continue;

      let clamped = value;
      if (runtime.spec.type === 'revolute' || runtime.spec.type === 'prismatic') {
        if (runtime.spec.lower !== undefined && clamped < runtime.spec.lower) {
          clamped = runtime.spec.lower;
        }
        if (runtime.spec.upper !== undefined && clamped > runtime.spec.upper) {
          clamped = runtime.spec.upper;
        }
      }

      if (runtime.spec.type === 'prismatic') {
        runtime.object.position
          .copy(runtime.originPos)
          .addScaledVector(runtime.axis, clamped);
      } else {
        this.scratchQuat.setFromAxisAngle(runtime.axis, clamped);
        runtime.object.quaternion.copy(runtime.originQuat).multiply(this.scratchQuat);
      }
      updated++;
    }

    return updated;
  }

  dispose(): void {
    this.clearModel();
  }

  private clearModel(): void {
    this.root.clear();
    this.jointRuntimes.clear();
    this.linkObjects.clear();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.model = null;
  }

  private createGeometry(geom: UrdfGeometry): THREE.BufferGeometry {
    switch (geom.kind) {
      case 'box':
        return new THREE.BoxGeometry(geom.size[0], geom.size[1], geom.size[2]);
      case 'cylinder': {
        // Three.js CylinderGeometry is Y-aligned; URDF cylinders are Z-aligned
        const g = new THREE.CylinderGeometry(geom.radius, geom.radius, geom.length, 16);
        g.rotateX(Math.PI / 2);
        return g;
      }
      case 'sphere':
        return new THREE.SphereGeometry(geom.radius, 16, 12);
    }
  }
}
