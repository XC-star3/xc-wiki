import type {
  CommandReceipt,
  ControlCommand,
  GatewayStatus,
  TaskFeedback,
} from '../contracts.js';

export type TwistTuple = [number, number, number, number, number, number];

export interface GatewayTaskRecord {
  id: string;
  action: string;
  parameters: Record<string, unknown>;
  state: TaskFeedback['state'];
  progress: number;
  detail: string;
}

export type GatewayActionHandler = (task: GatewayTaskRecord) => void;

export interface ReferenceGatewayOptions {
  robotId?: string;
  clock?: () => number;
  onOutput?: (values: TwistTuple) => void;
  actions?: Record<string, GatewayActionHandler>;
  initialEmergency?: boolean;
  initialArmed?: boolean;
  initialReason?: string;
}

function makeId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export const GATEWAY_CONSTANTS = {
  PROTOCOL: 1,
  LEASE_DURATION_MS: 1000,
  RENEW_INTERVAL_MS: 200,
  CHALLENGE_WINDOW_MS: 250,
  MOTION_TTL_MIN_MS: 1,
  MOTION_TTL_MAX_MS: 250,
  MOTION_WATCHDOG_MS: 300,
  CENTERED_DWELL_MS: 300,
  INPUT_FRESHNESS_MAX_MS: 250,
  HANDOVER_TIMEOUT_MS: 1300,
  LINEAR_CLAMP: 1.0,
  ANGULAR_CLAMP: 1.5,
} as const;

/**
 * Reference control authority implementing the full XC-Robot / XC-RoboStudio v1.0
 * protocol: 1000ms single-owner lease, 250ms challenge window, monotonic sequence,
 * 300ms continuous fresh centered input dwell for reset/arm, motion bounds clamping,
 * and 300ms motion watchdog.
 */
export class ReferenceGateway {
  public readonly robotId: string;
  private readonly clock: () => number;
  private readonly onOutput?: (values: TwistTuple) => void;
  private readonly actions: Record<string, GatewayActionHandler>;

  public epoch: string;
  public statusSequence = 0;
  public owner = '';
  public lease = '';
  public expiresAtMs = 0;
  public sequence = 0;
  public emergency: boolean;
  public armed: boolean;
  public reason: string;
  public lastMotionAtMs = 0;
  public challenge = '';
  public lastOutput: TwistTuple = [0, 0, 0, 0, 0, 0];

  private readonly windows = new Map<string, number>();
  private readonly receipts: CommandReceipt[] = [];
  private taskRecord: GatewayTaskRecord | null = null;

  private centeredSinceMs: number | null = null;
  private lastCenteredSampleAtMs: number | null = null;

  constructor(options: ReferenceGatewayOptions = {}) {
    this.robotId = options.robotId ?? 'robot';
    this.clock = options.clock ?? (() => Date.now());
    this.onOutput = options.onOutput;
    this.actions = options.actions ?? {};
    this.epoch = makeId();
    this.emergency = options.initialEmergency ?? true;
    this.armed = options.initialArmed ?? false;
    this.reason = options.initialReason ?? 'startup';
  }

  private emitOutput(values: TwistTuple): void {
    this.lastOutput = [...values] as TwistTuple;
    this.onOutput?.(this.lastOutput);
  }

  private clearCenteredDwell(): void {
    this.centeredSinceMs = null;
    this.lastCenteredSampleAtMs = null;
  }

  private updateCenteredDwell(now: number, inputFresh: boolean, inputCentered: boolean): void {
    if (!inputFresh || !inputCentered) {
      this.clearCenteredDwell();
      return;
    }
    if (
      this.lastCenteredSampleAtMs === null ||
      now - this.lastCenteredSampleAtMs > GATEWAY_CONSTANTS.INPUT_FRESHNESS_MAX_MS ||
      this.centeredSinceMs === null
    ) {
      this.centeredSinceMs = now;
    }
    this.lastCenteredSampleAtMs = now;
  }

  private hasContinuousCenteredDwell(now: number, inputFresh: boolean, inputCentered: boolean): boolean {
    if (!inputFresh || !inputCentered) return false;
    if (this.centeredSinceMs === null || this.lastCenteredSampleAtMs === null) return false;
    if (now - this.lastCenteredSampleAtMs > GATEWAY_CONSTANTS.INPUT_FRESHNESS_MAX_MS) return false;
    return now - this.centeredSinceMs >= GATEWAY_CONSTANTS.CENTERED_DWELL_MS;
  }

  /**
   * Notifies the gateway that continuous centered fresh input was observed at `atMs`.
   * Used by deterministic vector runners and simulated streams.
   */
  notifyCenteredInput(atMs: number = this.clock()): void {
    this.updateCenteredDwell(atMs, true, true);
  }

  stop(reason: string, latch = true): void {
    this.armed = false;
    this.emergency = this.emergency || latch;
    this.reason = reason;
    if (latch) {
      this.clearCenteredDwell();
    }
    this.emitOutput([0, 0, 0, 0, 0, 0]);

    if (this.taskRecord && (this.taskRecord.state === 'accepted' || this.taskRecord.state === 'running')) {
      this.taskRecord = {
        ...this.taskRecord,
        state: 'cancelled',
        detail: reason,
      };
      const cancelHandler = this.actions.cancel;
      if (cancelHandler) {
        try {
          cancelHandler(this.taskRecord);
        } catch {
          this.emergency = true;
          this.reason = 'task_cancel_failed';
          this.taskRecord = { ...this.taskRecord, detail: this.reason };
        }
      }
    }
  }

  tick(): void {
    const now = this.clock();
    if (this.owner && now >= this.expiresAtMs) {
      this.stop('lease_expired');
      this.owner = '';
      this.lease = '';
    }
    if (this.armed && now - this.lastMotionAtMs > GATEWAY_CONSTANTS.MOTION_WATCHDOG_MS) {
      this.stop('motion_watchdog');
    }
  }

  status(): GatewayStatus {
    this.tick();
    this.statusSequence += 1;
    const now = this.clock();
    for (const [key, expiry] of this.windows.entries()) {
      if (expiry <= now) {
        this.windows.delete(key);
      }
    }
    this.challenge = makeId();
    this.windows.set(this.challenge, now + GATEWAY_CONSTANTS.CHALLENGE_WINDOW_MS);

    const capabilities = Object.keys(this.actions)
      .filter((k) => k !== 'cancel')
      .sort();

    return {
      protocol: 1,
      robot: this.robotId,
      epoch: this.epoch,
      statusSequence: this.statusSequence,
      challenge: this.challenge,
      owner: this.owner,
      lease: this.lease,
      leaseRemainingMs: this.owner
        ? Math.max(0, Math.min(GATEWAY_CONSTANTS.LEASE_DURATION_MS, Math.trunc(this.expiresAtMs - now)))
        : 0,
      emergency: this.emergency,
      armed: this.armed,
      reason: this.reason,
      capabilities,
      receipts: [...this.receipts],
      ...(this.taskRecord
        ? {
            task: {
              action: this.taskRecord.action,
              state: this.taskRecord.state,
              progress: this.taskRecord.progress,
              detail: this.taskRecord.detail,
            },
          }
        : {}),
    };
  }

  command(cmd: ControlCommand): CommandReceipt {
    this.tick();
    const now = this.clock();

    if (!cmd || typeof cmd !== 'object') {
      return { session: '', request: '', accepted: false, detail: 'invalid_envelope' };
    }

    const request = String(cmd.request ?? '').slice(0, 128);
    const session = String(cmd.session ?? '').slice(0, 128);
    const kind = cmd.kind;

    const reply = (accepted: boolean, detail: string): CommandReceipt => {
      const receipt: CommandReceipt = { session, request, accepted, detail };
      if (kind !== 'motion' && kind !== 'renew' && kind !== 'acquire') {
        this.receipts.push(receipt);
        if (this.receipts.length > 32) {
          this.receipts.splice(0, this.receipts.length - 32);
        }
      }
      return receipt;
    };

    if (cmd.protocol !== 1 || cmd.robot !== this.robotId || !session) {
      return reply(false, 'protocol_or_target');
    }

    // A stop is always accepted, even without valid challenge, lease, or fresh input.
    if (kind === 'emergency_stop') {
      this.stop('operator_stop', true);
      return reply(true, 'stopped');
    }

    const expiry = typeof cmd.challenge === 'string' ? this.windows.get(cmd.challenge) : undefined;
    if (expiry === undefined || expiry <= now) {
      return reply(false, 'expired_window');
    }

    const seq = cmd.sequence;
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) {
      return reply(false, 'invalid_sequence');
    }

    if (kind === 'acquire') {
      if (this.owner && this.owner !== session) {
        return reply(false, 'owner_busy');
      }
      if (!this.owner) {
        this.owner = session;
        this.lease = makeId();
        this.sequence = 0;
      }
      if (seq <= this.sequence) {
        return reply(false, 'replayed_sequence');
      }
      this.sequence = seq;
      this.expiresAtMs = now + GATEWAY_CONSTANTS.LEASE_DURATION_MS;
      this.updateCenteredDwell(now, Boolean(cmd.inputFresh), Boolean(cmd.inputCentered));
      return reply(true, 'lease_granted');
    }

    if (session !== this.owner || cmd.lease !== this.lease || now >= this.expiresAtMs) {
      return reply(false, 'lease_required');
    }

    if (seq <= this.sequence) {
      return reply(false, 'replayed_sequence');
    }
    this.sequence = seq;

    switch (kind) {
      case 'renew': {
        this.expiresAtMs = now + GATEWAY_CONSTANTS.LEASE_DURATION_MS;
        this.updateCenteredDwell(now, Boolean(cmd.inputFresh), Boolean(cmd.inputCentered));
        return reply(true, 'renew');
      }

      case 'release': {
        this.stop('released', true);
        this.owner = '';
        this.lease = '';
        return reply(true, 'release');
      }

      case 'reset': {
        this.updateCenteredDwell(now, Boolean(cmd.inputFresh), Boolean(cmd.inputCentered));
        if (!this.hasContinuousCenteredDwell(now, Boolean(cmd.inputFresh), Boolean(cmd.inputCentered))) {
          return reply(false, 'fresh_centered_input_300ms_required');
        }
        this.stop('reset', false);
        if (this.reason === 'task_cancel_failed') {
          return reply(false, this.reason);
        }
        this.emergency = false;
        return reply(true, 'reset');
      }

      case 'arm': {
        this.updateCenteredDwell(now, Boolean(cmd.inputFresh), Boolean(cmd.inputCentered));
        if (!this.hasContinuousCenteredDwell(now, Boolean(cmd.inputFresh), Boolean(cmd.inputCentered))) {
          return reply(false, 'fresh_centered_input_300ms_required');
        }
        if (this.emergency) {
          return reply(false, 'emergency_latched');
        }
        this.armed = true;
        this.lastMotionAtMs = now;
        return reply(true, 'arm');
      }

      case 'disable': {
        this.stop('disabled', false);
        return reply(true, 'disable');
      }

      case 'motion': {
        const m = cmd.motion;
        const ttl = cmd.validForMs;
        if (
          !m ||
          !Number.isFinite(m.linearX) ||
          !Number.isFinite(m.linearY) ||
          !Number.isFinite(m.linearZ) ||
          !Number.isFinite(m.angularX) ||
          !Number.isFinite(m.angularY) ||
          !Number.isFinite(m.angularZ) ||
          typeof ttl !== 'number' ||
          !Number.isInteger(ttl) ||
          ttl < GATEWAY_CONSTANTS.MOTION_TTL_MIN_MS ||
          ttl > GATEWAY_CONSTANTS.MOTION_TTL_MAX_MS
        ) {
          this.stop('invalid_motion', true);
          return reply(false, 'invalid_motion');
        }
        if (this.emergency || !this.armed) {
          return reply(false, 'not_armed');
        }
        const challengeIssuedAt = expiry - GATEWAY_CONSTANTS.CHALLENGE_WINDOW_MS;
        if (now > challengeIssuedAt + ttl) {
          return reply(false, 'expired_motion');
        }
        const rawValues: TwistTuple = [
          m.linearX,
          m.linearY,
          m.linearZ,
          m.angularX,
          m.angularY,
          m.angularZ,
        ];
        if (
          this.taskRecord &&
          (this.taskRecord.state === 'accepted' || this.taskRecord.state === 'running') &&
          rawValues.some((v) => v !== 0)
        ) {
          this.stop('manual_override', true);
          return reply(false, 'task_cancelled_rearm_required');
        }
        this.lastMotionAtMs = now;
        if (!this.taskRecord || (this.taskRecord.state !== 'accepted' && this.taskRecord.state !== 'running')) {
          const clamped: TwistTuple = [
            clamp(rawValues[0], -GATEWAY_CONSTANTS.LINEAR_CLAMP, GATEWAY_CONSTANTS.LINEAR_CLAMP),
            clamp(rawValues[1], -GATEWAY_CONSTANTS.LINEAR_CLAMP, GATEWAY_CONSTANTS.LINEAR_CLAMP),
            clamp(rawValues[2], -GATEWAY_CONSTANTS.LINEAR_CLAMP, GATEWAY_CONSTANTS.LINEAR_CLAMP),
            clamp(rawValues[3], -GATEWAY_CONSTANTS.ANGULAR_CLAMP, GATEWAY_CONSTANTS.ANGULAR_CLAMP),
            clamp(rawValues[4], -GATEWAY_CONSTANTS.ANGULAR_CLAMP, GATEWAY_CONSTANTS.ANGULAR_CLAMP),
            clamp(rawValues[5], -GATEWAY_CONSTANTS.ANGULAR_CLAMP, GATEWAY_CONSTANTS.ANGULAR_CLAMP),
          ];
          this.emitOutput(clamped);
        }
        return reply(true, 'motion');
      }

      case 'cancel': {
        this.stop('task_cancelled', false);
        return reply(true, 'cancel');
      }

      case 'task': {
        const taskReq = cmd.task;
        if (this.emergency || !this.armed) {
          return reply(false, 'not_armed');
        }
        if (!taskReq || !taskReq.action || taskReq.action === 'cancel' || !(taskReq.action in this.actions)) {
          return reply(false, 'unsupported_capability');
        }
        if (!taskReq.parameters || typeof taskReq.parameters !== 'object' || Array.isArray(taskReq.parameters)) {
          return reply(false, 'invalid_parameters');
        }
        if (this.taskRecord && (this.taskRecord.state === 'accepted' || this.taskRecord.state === 'running')) {
          return reply(false, 'task_busy');
        }
        const nextTask: GatewayTaskRecord = {
          id: request,
          action: taskReq.action,
          parameters: taskReq.parameters,
          state: 'accepted',
          progress: 0,
          detail: 'accepted',
        };
        try {
          this.actions[taskReq.action]!(nextTask);
          this.taskRecord = nextTask;
          return reply(true, 'task');
        } catch (err) {
          this.taskRecord = {
            ...nextTask,
            state: 'failed',
            detail: (err instanceof Error ? err.message : String(err)).slice(0, 200),
          };
          return reply(false, 'task_rejected');
        }
      }

      default:
        return reply(false, 'unknown_command');
    }
  }
}
