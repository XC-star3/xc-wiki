import {
  TELEMETRY_LIMITS,
  type CommandKind,
  type CommandReceipt,
  type ControlCommand,
  type GatewayStatus,
  type TaskFeedback,
  type TwistValues,
} from '../contracts.js';

const VALID_KINDS: ReadonlySet<CommandKind> = new Set<CommandKind>([
  'acquire',
  'renew',
  'release',
  'reset',
  'arm',
  'disable',
  'emergency_stop',
  'motion',
  'task',
  'cancel',
]);

const VALID_TASK_STATES: ReadonlySet<TaskFeedback['state']> = new Set<TaskFeedback['state']>([
  'idle',
  'accepted',
  'running',
  'completed',
  'succeeded',
  'cancelled',
  'failed',
]);

export interface WireControlCommand {
  protocol: 1;
  robot: string;
  session: string;
  request: string;
  sequence: number;
  lease: string;
  challenge: string;
  kind: CommandKind;
  input_fresh: boolean;
  input_centered: boolean;
  values?: [number, number, number, number, number, number];
  valid_for_ms?: number;
  action?: string;
  parameters?: Record<string, unknown>;
}

export interface WireCommandReceipt {
  session: string;
  request: string;
  accepted: boolean;
  detail: string;
}

export interface WireTaskFeedback {
  action: string;
  state: TaskFeedback['state'];
  progress: number;
  detail: string;
}

export interface WireGatewayStatus {
  protocol: 1;
  robot: string;
  epoch: string;
  status_sequence: number;
  challenge: string;
  owner: string;
  lease: string;
  lease_remaining_ms: number;
  emergency: boolean;
  armed: boolean;
  reason: string;
  capabilities: string[];
  receipts: WireCommandReceipt[];
  ack?: WireCommandReceipt;
  task?: WireTaskFeedback;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertFiniteTwist(motion: TwistValues): [number, number, number, number, number, number] {
  const arr: [number, number, number, number, number, number] = [
    motion.linearX,
    motion.linearY,
    motion.linearZ,
    motion.angularX,
    motion.angularY,
    motion.angularZ,
  ];
  for (const v of arr) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error('Motion values must be finite numbers');
    }
  }
  return arr;
}

export const GatewayJsonCodec = {
  encodeCommand(command: ControlCommand): WireControlCommand {
    if (!Number.isInteger(command.sequence) || command.sequence < 1) {
      throw new Error(`Invalid command sequence: ${command.sequence}`);
    }
    if (!command.robot || command.robot.length > 64) {
      throw new Error('Invalid robot id');
    }
    if (!command.session || command.session.length > 128) {
      throw new Error('Invalid session id');
    }
    if (!command.request || command.request.length > 128) {
      throw new Error('Invalid request id');
    }
    if (!VALID_KINDS.has(command.kind)) {
      throw new Error(`Invalid command kind: ${String(command.kind)}`);
    }
    if ((command.kind === 'motion') !== (command.motion !== undefined)) {
      throw new Error('Motion payload must be present iff kind === "motion"');
    }
    if ((command.kind === 'task') !== (command.task !== undefined)) {
      throw new Error('Task payload must be present iff kind === "task"');
    }

    const wire: WireControlCommand = {
      protocol: 1,
      robot: command.robot,
      session: command.session,
      request: command.request,
      sequence: command.sequence,
      lease: command.lease,
      challenge: command.challenge,
      kind: command.kind,
      input_fresh: Boolean(command.inputFresh),
      input_centered: Boolean(command.inputCentered),
    };

    if (command.motion) {
      const validForMs = command.validForMs ?? 100;
      if (!Number.isInteger(validForMs) || validForMs < 1 || validForMs > 250) {
        throw new Error(`validForMs must be integer in 1..250, got ${validForMs}`);
      }
      wire.values = assertFiniteTwist(command.motion);
      wire.valid_for_ms = validForMs;
    }

    if (command.task) {
      if (!command.task.action || command.task.action.length > 128) {
        throw new Error('Task action must be non-empty string <= 128 chars');
      }
      if (!isPlainObject(command.task.parameters)) {
        throw new Error('Task parameters must be a JSON object');
      }
      wire.action = command.task.action;
      wire.parameters = command.task.parameters;
    }

    return wire;
  },

  encodeCommandJson(command: ControlCommand): string {
    return JSON.stringify(this.encodeCommand(command));
  },

  decodeCommand(raw: string | Record<string, unknown>): ControlCommand {
    let parsed: unknown;
    if (typeof raw === 'string') {
      if (raw.length > TELEMETRY_LIMITS.MAX_STATUS_BYTES) {
        throw new Error('Command too large');
      }
      parsed = JSON.parse(raw);
    } else {
      parsed = raw;
    }
    if (!isPlainObject(parsed)) {
      throw new Error('Command must be an object');
    }
    if (parsed.protocol !== 1) {
      throw new Error('Unsupported command protocol');
    }
    const kind = parsed.kind;
    if (typeof kind !== 'string' || !VALID_KINDS.has(kind as CommandKind)) {
      throw new Error('Invalid command kind');
    }
    const sequence = parsed.sequence;
    if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1) {
      throw new Error('Invalid command sequence');
    }
    const cmd: ControlCommand = {
      protocol: 1,
      kind: kind as CommandKind,
      robot: String(parsed.robot ?? ''),
      session: String(parsed.session ?? ''),
      request: String(parsed.request ?? ''),
      sequence,
      lease: String(parsed.lease ?? ''),
      challenge: String(parsed.challenge ?? ''),
      inputFresh: Boolean(parsed.input_fresh),
      inputCentered: Boolean(parsed.input_centered),
    };
    if (kind === 'motion') {
      const vals = parsed.values;
      const ttl = parsed.valid_for_ms;
      if (
        !Array.isArray(vals) ||
        vals.length !== 6 ||
        vals.some((v) => typeof v !== 'number' || !Number.isFinite(v))
      ) {
        throw new Error('Invalid motion values');
      }
      if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > 250) {
        throw new Error('Invalid valid_for_ms');
      }
      cmd.motion = {
        linearX: vals[0]!,
        linearY: vals[1]!,
        linearZ: vals[2]!,
        angularX: vals[3]!,
        angularY: vals[4]!,
        angularZ: vals[5]!,
      };
      cmd.validForMs = ttl;
    }
    if (kind === 'task') {
      const action = parsed.action;
      const params = parsed.parameters;
      if (typeof action !== 'string' || action.length === 0 || !isPlainObject(params)) {
        throw new Error('Invalid task payload');
      }
      cmd.task = { action, parameters: params };
    }
    return cmd;
  },

  encodeStatus(status: GatewayStatus): WireGatewayStatus {
    const wire: WireGatewayStatus = {
      protocol: 1,
      robot: status.robot,
      epoch: status.epoch,
      status_sequence: status.statusSequence,
      challenge: status.challenge,
      owner: status.owner,
      lease: status.lease,
      lease_remaining_ms: Math.min(1000, Math.max(0, Math.round(status.leaseRemainingMs))),
      emergency: Boolean(status.emergency),
      armed: Boolean(status.armed),
      reason: status.reason,
      capabilities: status.capabilities.slice(0, 128),
      receipts: status.receipts.slice(-32).map((r) => ({
        session: r.session,
        request: r.request,
        accepted: Boolean(r.accepted),
        detail: r.detail,
      })),
    };
    if (status.task) {
      wire.task = {
        action: status.task.action,
        state: status.task.state,
        progress: Math.min(1, Math.max(0, status.task.progress)),
        detail: status.task.detail,
      };
    }
    return wire;
  },

  decodeStatus(raw: string | Record<string, unknown>): GatewayStatus {
    let parsed: unknown;
    if (typeof raw === 'string') {
      if (raw.length > TELEMETRY_LIMITS.MAX_STATUS_BYTES) {
        throw new Error('Status too large');
      }
      parsed = JSON.parse(raw);
    } else {
      parsed = raw;
    }

    if (!isPlainObject(parsed)) {
      throw new Error('Gateway status must be a JSON object');
    }

    // Unwrap rosbridge std_msgs/String envelope if present: { msg: { data: "..." } }
    let root: Record<string, unknown> = parsed;
    if (isPlainObject(parsed.msg) && 'data' in parsed.msg) {
      const dataField = parsed.msg.data;
      if (typeof dataField === 'string') {
        if (dataField.length > TELEMETRY_LIMITS.MAX_STATUS_BYTES) {
          throw new Error('Status payload too large');
        }
        const inner = JSON.parse(dataField);
        if (!isPlainObject(inner)) {
          throw new Error('Unwrapped status data must be an object');
        }
        root = inner;
      } else if (isPlainObject(dataField)) {
        root = dataField;
      } else {
        throw new Error('Invalid rosbridge msg.data payload');
      }
    }

    const protocol = root.protocol;
    const robot = root.robot;
    const epoch = root.epoch;
    const statusSequence = root.status_sequence;
    const challenge = root.challenge;
    const leaseRemainingMs = root.lease_remaining_ms;

    if (protocol !== 1) {
      throw new Error('Invalid gateway protocol version');
    }
    if (typeof robot !== 'string' || robot.trim().length === 0 || robot.length > 64) {
      throw new Error('Invalid gateway robot id');
    }
    if (typeof epoch !== 'string' || epoch.trim().length === 0 || epoch.length > 128) {
      throw new Error('Invalid gateway epoch');
    }
    if (
      typeof statusSequence !== 'number' ||
      !Number.isInteger(statusSequence) ||
      statusSequence < 1
    ) {
      throw new Error('Invalid gateway status_sequence');
    }
    if (typeof challenge !== 'string' || challenge.trim().length === 0 || challenge.length > 128) {
      throw new Error('Invalid gateway challenge');
    }
    if (
      typeof leaseRemainingMs !== 'number' ||
      !Number.isInteger(leaseRemainingMs) ||
      leaseRemainingMs < 0 ||
      leaseRemainingMs > 1000
    ) {
      throw new Error('Invalid gateway lease_remaining_ms');
    }

    const rawCaps = Array.isArray(root.capabilities) ? root.capabilities : [];
    const capabilities: string[] = [];
    for (const item of rawCaps.slice(0, 128)) {
      if (typeof item === 'string') capabilities.push(item);
    }

    const rawReceipts = Array.isArray(root.receipts)
      ? root.receipts
      : isPlainObject(root.ack)
        ? [root.ack]
        : [];
    const receipts: CommandReceipt[] = [];
    for (const entry of rawReceipts.slice(0, 32)) {
      if (!isPlainObject(entry)) continue;
      receipts.push({
        session: typeof entry.session === 'string' ? entry.session : '',
        request: typeof entry.request === 'string' ? entry.request : '',
        accepted: Boolean(entry.accepted),
        detail: typeof entry.detail === 'string' ? entry.detail : '',
      });
    }

    let task: TaskFeedback | undefined;
    if (isPlainObject(root.task) && typeof root.task.state === 'string') {
      const state = root.task.state as TaskFeedback['state'];
      if (!VALID_TASK_STATES.has(state)) {
        throw new Error(`Invalid task state: ${String(root.task.state)}`);
      }
      const progress = typeof root.task.progress === 'number' ? root.task.progress : 0;
      if (!Number.isFinite(progress) || progress < 0 || progress > 1) {
        throw new Error('Invalid task progress');
      }
      task = {
        action: typeof root.task.action === 'string' ? root.task.action : '',
        state,
        progress,
        detail: typeof root.task.detail === 'string' ? root.task.detail : '',
      };
    }

    return {
      protocol: 1,
      robot,
      epoch,
      statusSequence,
      challenge,
      owner: typeof root.owner === 'string' ? root.owner : '',
      lease: typeof root.lease === 'string' ? root.lease : '',
      leaseRemainingMs,
      emergency: typeof root.emergency === 'boolean' ? root.emergency : true,
      armed: Boolean(root.armed),
      reason: typeof root.reason === 'string' ? root.reason : '',
      capabilities,
      receipts,
      ...(task ? { task } : {}),
    };
  },

  parseParameters(text: string): Record<string, unknown> {
    if (text.length > 65_536) {
      throw new Error('Parameters JSON exceeds 65536 bytes');
    }
    const parsed: unknown = JSON.parse(text);
    if (!isPlainObject(parsed)) {
      throw new Error('任务参数必须是 JSON 对象');
    }
    return parsed;
  },
};
