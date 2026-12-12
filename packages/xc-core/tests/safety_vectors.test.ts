import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ControlEngine,
  GatewayStatusOrder,
  MockSimTransport,
  ReferenceGateway,
  SafetyController,
  SafetySupervisor,
  quadrupedPreset,
  type CommandKind,
  type CommandReceipt,
  type ControlCommand,
  type GatewayStatus,
} from '../src/index.js';

const safetyVectors = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'fixtures/safety_vectors.json'), 'utf8'),
) as {
  version: string;
  constants: Record<string, number>;
  vectors: Array<Record<string, unknown>>;
};

function makeCmd(
  robotId: string,
  step: Record<string, unknown>,
  savedChallenges: Map<string, string>,
  latestChallenge: string,
  leasesBySession: Map<string, string>,
): ControlCommand {
  const kind = step.action as CommandKind;
  const session = String(step.session ?? 's1');
  const challenge =
    typeof step.challenge === 'string'
      ? step.challenge
      : typeof step.use_saved_challenge === 'string'
        ? (savedChallenges.get(step.use_saved_challenge) ?? '')
        : latestChallenge;
  const lease =
    typeof step.lease === 'string' ? step.lease : (leasesBySession.get(session) ?? '');

  const cmd: ControlCommand = {
    protocol: 1,
    kind,
    robot: robotId,
    session,
    request: String(step.request ?? `req-${kind}-${step.sequence ?? 1}-${step.at_ms ?? 0}`),
    sequence: Number(step.sequence ?? 1),
    lease,
    challenge,
    inputFresh: Boolean(step.input_fresh ?? true),
    inputCentered: Boolean(step.input_centered ?? true),
  };

  if (kind === 'motion') {
    const vals = step.values as number[];
    cmd.motion = {
      linearX: vals[0]!,
      linearY: vals[1]!,
      linearZ: vals[2]!,
      angularX: vals[3]!,
      angularY: vals[4]!,
      angularZ: vals[5]!,
    };
    cmd.validForMs = Number(step.valid_for_ms ?? 100);
  }
  return cmd;
}

function runGatewaySteps(
  steps: Array<Record<string, unknown>>,
  initial?: { emergency?: boolean; armed?: boolean },
): void {
  let now = 1000;
  const outputs: number[][] = [];
  const gw = new ReferenceGateway({
    robotId: 'robot',
    clock: () => now,
    onOutput: (v) => outputs.push([...v]),
    initialEmergency: initial?.emergency ?? true,
    initialArmed: initial?.armed ?? false,
  });

  const savedChallenges = new Map<string, string>();
  const leasesBySession = new Map<string, string>();
  let latestChallenge = '';

  for (const step of steps) {
    const action = step.action as string;
    if (action === 'advance_and_centered') {
      now += Number(step.dt_ms);
      gw.notifyCenteredInput(now);
      latestChallenge = gw.status().challenge;
      continue;
    }

    if (typeof step.at_ms === 'number') {
      now = step.at_ms;
    }

    if (action === 'status') {
      const st = gw.status();
      latestChallenge = st.challenge;
      if (typeof step.save_challenge_as === 'string') {
        savedChallenges.set(step.save_challenge_as, st.challenge);
      }
      if (step.expect_owner !== undefined) {
        expect(st.owner).toBe(step.expect_owner);
      }
      if (step.expect_lease_remaining_ms !== undefined) {
        expect(st.leaseRemainingMs).toBe(step.expect_lease_remaining_ms);
      }
      if (step.expect_armed !== undefined) {
        expect(st.armed).toBe(step.expect_armed);
      }
      if (step.expect_emergency !== undefined) {
        expect(st.emergency).toBe(step.expect_emergency);
      }
      if (step.expect_reason !== undefined) {
        expect(st.reason).toBe(step.expect_reason);
      }
      if (step.expect_zero_output) {
        expect(gw.lastOutput).toEqual([0, 0, 0, 0, 0, 0]);
      }
      continue;
    }

    if (
      action !== 'emergency_stop' &&
      typeof step.challenge !== 'string' &&
      typeof step.use_saved_challenge !== 'string'
    ) {
      latestChallenge = gw.status().challenge;
    }

    const cmd = makeCmd('robot', step, savedChallenges, latestChallenge, leasesBySession);
    const receipt = gw.command(cmd);
    if (cmd.kind === 'acquire' && receipt.accepted) {
      leasesBySession.set(cmd.session, gw.lease);
    }

    if (step.expect_accepted !== undefined) {
      expect(receipt.accepted).toBe(step.expect_accepted);
    }
    if (step.expect_detail !== undefined) {
      expect(receipt.detail).toBe(step.expect_detail);
    }
    if (step.expect_armed !== undefined) {
      expect(gw.armed).toBe(step.expect_armed);
    }
    if (step.expect_emergency !== undefined) {
      expect(gw.emergency).toBe(step.expect_emergency);
    }
    if (step.expect_zero_output) {
      expect(gw.lastOutput).toEqual([0, 0, 0, 0, 0, 0]);
    }
    if (step.expect_output !== undefined) {
      expect(gw.lastOutput).toEqual(step.expect_output);
    }
  }
}

describe('protocol/vectors/safety_vectors.json', () => {
  it('verifies vector suite version and all 11 vectors are present', () => {
    expect(safetyVectors.version).toBe('1.0.0');
    expect(safetyVectors.vectors).toHaveLength(11);
  });

  for (const vector of safetyVectors.vectors) {
    const id = String(vector.id);

    it(`executes vector: ${id}`, () => {
      if (Array.isArray(vector.steps)) {
        runGatewaySteps(
          vector.steps as Array<Record<string, unknown>>,
          vector.initial as { emergency?: boolean; armed?: boolean } | undefined,
        );
      }

      if (Array.isArray(vector.supervisor_checks)) {
        let now = 1000;
        const sup = new SafetySupervisor(() => now, 250);
        for (const chk of vector.supervisor_checks as Array<Record<string, unknown>>) {
          const op = chk.op as string;
          if (op === 'configure') {
            sup.timeoutMs = Number(chk.timeout_ms);
            sup.requiredAxes = chk.axes as string[];
          } else if (op === 'sample' || op === 'advance_and_sample') {
            now = Number(chk.at_ms);
            const vals = chk.values as Record<string, number>;
            for (const [k, v] of Object.entries(vals)) {
              sup.accept(k, v, now);
            }
            if (chk.expect_fresh !== undefined) expect(sup.fresh()).toBe(chk.expect_fresh);
            if (chk.expect_centered !== undefined) expect(sup.centered()).toBe(chk.expect_centered);
          } else if (op === 'sample_out_of_order_and_future') {
            now = Number(chk.clock_ms);
            const vals = chk.values as Record<string, number>;
            for (const [k, v] of Object.entries(vals)) {
              sup.accept(k, v, Number(chk.past_ms));
              sup.accept(k, v, Number(chk.future_ms));
            }
            expect(sup.values()).toEqual(chk.expect_values);
            expect(sup.centered()).toBe(chk.expect_centered);
          } else if (op === 'advance') {
            now = Number(chk.at_ms);
            expect(sup.fresh()).toBe(chk.expect_fresh);
            expect(sup.centered()).toBe(chk.expect_centered);
          }
        }
      }

      if (Array.isArray(vector.gateway_checks)) {
        runGatewaySteps(vector.gateway_checks as Array<Record<string, unknown>>);
      }

      if (Array.isArray(vector.controller_checks)) {
        let persistResult = true;
        const ctrl = new SafetyController(() => persistResult);
        for (const chk of vector.controller_checks as Array<Record<string, unknown>>) {
          const op = chk.op as string;
          if (op === 'set_persist_result') {
            persistResult = Boolean(chk.succeeds);
          } else if (op === 'stop') {
            ctrl.stop(String(chk.reason));
          } else if (op === 'request_reset') {
            ctrl.requestReset(String(chk.request));
          } else if (op === 'request_arm') {
            ctrl.requestArm(String(chk.request));
          } else if (op === 'ack') {
            const receipt = chk.receipt as CommandReceipt;
            const status = chk.status as Pick<GatewayStatus, 'emergency' | 'armed'>;
            ctrl.acknowledge(receipt, status, Boolean(chk.eligible), Boolean(chk.centered));
          }
          if (chk.expect_latched !== undefined) expect(ctrl.state.latched).toBe(chk.expect_latched);
          if (chk.expect_armed !== undefined) expect(ctrl.state.armed).toBe(chk.expect_armed);
        }
      }

      if (Array.isArray(vector.order_checks)) {
        const order = new GatewayStatusOrder();
        for (const chk of vector.order_checks as Array<Record<string, unknown>>) {
          expect(order.accept(String(chk.epoch), Number(chk.sequence))).toBe(chk.expect);
        }
      }

      if (Array.isArray(vector.lifecycle_checks)) {
        // Test all 4 lifecycle failsafe assertions end-to-end with ControlEngine + MockSimTransport
        let now = 10_000;
        const profile = quadrupedPreset();
        let sim!: MockSimTransport;
        const engine = new ControlEngine({
          initialProfile: profile,
          clock: () => now,
          autoStartLoop: false,
          bindBrowserLifecycle: false,
          linkFactory: (p) => {
            sim = new MockSimTransport(p, { clock: () => now, autoStartTimer: false });
            return sim;
          },
        });

        const driveCenteredAndTick = (dtMs: number) => {
          now += dtMs;
          engine.virtualInput({ left_x: 0, left_y: 0, right_x: 0, right_y: 0 });
          sim.step();
          engine.tick();
        };

        const armEngine = () => {
          engine.connect();
          sim.step();
          engine.tick(); // sends acquire
          sim.step(); // emits lease_granted status
          engine.tick();

          // Step at 100ms intervals (<= 200ms renew / 250ms freshness) so gateway observes >= 300ms dwell
          for (const dt of [0, 100, 100, 100, 100, 100]) {
            driveCenteredAndTick(dt);
          }
          expect(engine.state.centered).toBe(true);

          engine.reset();
          sim.step();
          engine.tick();
          expect(engine.state.safety.latched).toBe(false);

          engine.arm();
          sim.step();
          engine.tick();
          expect(engine.state.safety.armed).toBe(true);
        };

        // 1. arm_then_enter_replay_stops_and_rejects_motion
        armEngine();
        engine.setReplayActive(true);
        expect(engine.state.replayActive).toBe(true);
        expect(engine.state.safety.armed).toBe(false);
        expect(engine.state.safety.latched).toBe(true);
        expect(engine.state.connected).toBe(false);
        engine.virtualInput({ left_x: 0.8, left_y: 0.8, right_x: 0, right_y: 0 });
        engine.arm();
        expect(engine.state.safety.armed).toBe(false);

        // 2. exit_replay_remains_latched_and_disarmed
        engine.setReplayActive(false);
        expect(engine.state.replayActive).toBe(false);
        expect(engine.state.safety.latched).toBe(true);
        expect(engine.state.safety.armed).toBe(false);

        // 3. arm_then_background_or_blur_stops_and_releases
        armEngine();
        engine.setForeground(false, '页面失焦');
        expect(engine.state.safety.latched).toBe(true);
        expect(engine.state.safety.armed).toBe(false);
        expect(engine.state.connected).toBe(false);
        engine.setForeground(true);
        // Never auto-arms on return
        expect(engine.state.safety.latched).toBe(true);
        expect(engine.state.safety.armed).toBe(false);

        // 4. profile_switch_stops_and_waits_for_release_or_1300ms_handover
        armEngine();
        const nextProfile = {
          ...profile,
          id: 'switched-quad',
          workbench: { ...profile.workbench, robotId: 'xc-quadruped-02' },
        };
        engine.updateProfile(nextProfile);
        expect(engine.state.switching).toBe(true);
        expect(engine.state.safety.armed).toBe(false);
        expect(engine.state.safety.latched).toBe(true);
        // Advance past 1300ms handover timeout if release receipt hasn't completed
        now += 1350;
        engine.tick();
        expect(engine.state.switching).toBe(false);
        expect(engine.getCurrentProfile().id).toBe('switched-quad');

        engine.close();
      }
    });
  }

  it('tracks live gatewayStatus (epoch and leaseRemainingMs) and clears it on disconnect or heartbeat timeout', () => {
    let now = 5_000;
    const profile = quadrupedPreset();
    let sim!: MockSimTransport;
    const engine = new ControlEngine({
      initialProfile: profile,
      clock: () => now,
      autoStartLoop: false,
      bindBrowserLifecycle: false,
      linkFactory: (p) => {
        sim = new MockSimTransport(p, { clock: () => now, autoStartTimer: false });
        return sim;
      },
    });

    expect(engine.state.gatewayStatus).toBeNull();
    engine.connect();
    sim.step();
    expect(engine.state.gatewayStatus).not.toBeNull();
    expect(engine.state.gatewayStatus!.epoch.length).toBeGreaterThan(0);
    expect(engine.state.gatewayStatus!.leaseRemainingMs).toBeGreaterThanOrEqual(0);

    // Heartbeat timeout (>500ms without status) clears gatewayStatus
    now += 600;
    engine.tick();
    expect(engine.state.gatewayStatus).toBeNull();

    // Reconnect and explicit disconnect also clears gatewayStatus
    sim.step();
    expect(engine.state.gatewayStatus).not.toBeNull();
    engine.disconnect();
    expect(engine.state.gatewayStatus).toBeNull();
    engine.close();
  });
});
