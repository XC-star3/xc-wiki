import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ARM_6DOF_URDF_XML,
  QUADRUPED_URDF_XML,
  UrdfModelLayer,
  parseUrdfXml,
} from '../src/perception3d/UrdfModelLayer';

describe('UrdfModelLayer & URDF XML parser', () => {
  it('parses Quadruped URDF preset and actuates joints in-place without reallocating Object3D', () => {
    const model = parseUrdfXml(QUADRUPED_URDF_XML);
    expect(model.name).toBe('xc_quadruped');
    expect(model.rootLink).toBe('base_link');
    expect(model.links.size).toBe(13);
    expect(model.joints.size).toBe(12);

    const layer = new UrdfModelLayer('quadruped');
    const hipObj = layer.getJointObject('fl_hip_joint');
    const thighObj = layer.getJointObject('fl_thigh_joint');
    expect(hipObj).toBeDefined();
    expect(thighObj).toBeDefined();

    const original = hipObj!.quaternion.clone();
    const updated = layer.applyJointState({
      type: 'joints',
      names: ['fl_hip_joint', 'fl_thigh_joint', 'unknown_joint'],
      positions: new Float64Array([0.4, 1.0]),
      velocities: new Float64Array(0),
      efforts: new Float64Array(0),
    });
    expect(updated).toBe(2);

    // Same Object3D instance retained (in-place update)
    expect(layer.getJointObject('fl_hip_joint')).toBe(hipObj);

    // fl_hip_joint rotates around X by 0.4 rad from origin rpy="0 0 0"
    const expectedHip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.4);
    expect(hipObj!.quaternion.angleTo(expectedHip)).toBeLessThan(1e-5);

    // fl_thigh_joint has origin rpy="0 0.45 0" + actuated +1.0 around Y = 1.45 rad around Y
    const expectedThigh = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.45);
    expect(thighObj!.quaternion.angleTo(expectedThigh)).toBeLessThan(1e-5);

    layer.resetJointState();
    expect(hipObj!.quaternion.equals(original)).toBe(true);
    layer.dispose();
  });

  it('parses 6-DOF Arm URDF preset and enforces revolute limits & prismatic actuation', () => {
    const layer = new UrdfModelLayer('arm');
    const model = layer.getModel();
    expect(model?.name).toBe('xc_arm_6dof');
    expect(layer.getLinkNames().length).toBe(7);
    expect(layer.getJointNames().length).toBe(6);

    // Joint 2 limit is [-2.0, 2.0]; test clamping at 5.0 -> 2.0
    layer.applyJointState({
      type: 'joints',
      names: ['joint_2', 'joint_6'],
      positions: new Float64Array([5.0, 4.0]),
      velocities: new Float64Array(0),
      efforts: new Float64Array(0),
    });

    const j2 = layer.getJointObject('joint_2')!;
    const expectedJ2 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 2.0);
    expect(j2.quaternion.angleTo(expectedJ2)).toBeLessThan(1e-5);

    // Continuous joint 6 should NOT be clamped
    const j6 = layer.getJointObject('joint_6')!;
    const expectedJ6 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 4.0);
    expect(j6.quaternion.angleTo(expectedJ6)).toBeLessThan(1e-5);

    // Custom prismatic URDF test
    const customXml = `
      <robot name="slider_bot">
        <link name="base"><visual><geometry><box size="0.2 0.2 0.1"/></geometry></visual></link>
        <link name="carriage"><visual><geometry><sphere radius="0.05"/></geometry></visual></link>
        <joint name="rail" type="prismatic">
          <parent link="base"/><child link="carriage"/>
          <origin xyz="0.1 0 0.2" rpy="0 0 0"/>
          <axis xyz="0 0 1"/>
          <limit lower="0" upper="0.5"/>
        </joint>
      </robot>
    `;
    layer.loadXml(customXml);
    layer.applyJointState({
      type: 'joints',
      names: ['rail'],
      positions: new Float64Array([0.35]),
      velocities: new Float64Array(0),
      efforts: new Float64Array(0),
    });
    const rail = layer.getJointObject('rail')!;
    expect(rail.position.x).toBeCloseTo(0.1, 6);
    expect(rail.position.z).toBeCloseTo(0.55, 6);

    layer.dispose();
  });
});
