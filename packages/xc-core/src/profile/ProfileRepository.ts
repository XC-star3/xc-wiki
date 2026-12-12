import type {
  ControlAction,
  ControlLinkKind,
  ElrsChannel,
  InputMapping,
  ProfileStore,
  RobotProfile,
  RobotType,
  RosVersion,
  TelemetrySourceKind,
  VideoProtocol,
} from '../contracts.js';

export const PROFILE_SCHEMA_CURRENT = 5 as const;
export const PROFILE_SCHEMA_MIN_MIGRATABLE = 4 as const;

export const KEY_STORE_V5 = 'profile_store_v5';
export const KEY_STORE_V4 = 'profile_store_v4';
export const KEY_STORE_V4_BACKUP = 'profile_store_v4_backup';
export const KEY_STORE_V2 = 'profile_store_v2';
export const KEY_STORE_BEFORE_IMPORT = 'profile_store_before_import';
export const DEFAULT_QUADRUPED_ID = 'preset-quadruped';

const FORBIDDEN_SECRET_KEYS = new Set(['bearertoken', 'bearer_token', 'authorization', 'token']);

const VALID_ROBOT_TYPES = new Set<RobotType>(['QUADRUPED', 'ARM', 'CUSTOM']);
const VALID_ROS_VERSIONS = new Set<RosVersion>(['ROS1', 'ROS2']);
const VALID_CONTROL_LINKS = new Set<ControlLinkKind>(['ROS_GATEWAY', 'LCM_UDP', 'ELRS']);
const VALID_TELEMETRY_ALL = new Set<TelemetrySourceKind>(['ROS', 'LCM', 'FOXGLOVE_WS']);
const VALID_TELEMETRY_ROS_FG = new Set<TelemetrySourceKind>(['ROS', 'FOXGLOVE_WS']);
const VALID_VIDEO_PROTOCOLS = new Set<VideoProtocol>(['AUTO', 'RTSP_HTTP', 'WEBRTC_WHEP']);
const VALID_ACTIONS = new Set<ControlAction>([
  'NONE',
  'LINEAR_X',
  'LINEAR_Y',
  'ANGULAR_Z',
  'ARM_X',
  'ARM_Y',
  'ARM_Z',
  'ARM_ROLL',
  'ARM_PITCH',
  'ARM_YAW',
  'EMERGENCY_STOP',
  'ENABLE',
  'DISABLE',
  'STAND',
  'SIT',
  'GAIT_NEXT',
  'GRIPPER_OPEN',
  'GRIPPER_CLOSE',
  'HOME',
  'CUSTOM',
]);

const WS_URL_RE = /^wss?:\/\/[^/\s@]+(:\d+)?(\/.*)?$/;
const VIDEO_URL_RE = /^(|(rtsp|https?):\/\/[^/\s]+.*)$/;
const ROS_TOPIC_RE = /^\/[A-Za-z0-9_/]+$/;
const LCM_CHANNEL_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const LCM_ROBOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MULTICAST_IPV4_RE =
  /^(22[4-9]|23[0-9])\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const ICE_SERVER_RE = /^(stun|turns?):.+$/i;

export interface ProfileStorage {
  get(key: string): string | null;
  replace(values: Record<string, string | null>): boolean;
}

export class MemoryProfileStorage implements ProfileStorage {
  private readonly map = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      this.map.set(k, v);
    }
  }

  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  replace(values: Record<string, string | null>): boolean {
    for (const [k, v] of Object.entries(values)) {
      if (v === null) {
        this.map.delete(k);
      } else {
        this.map.set(k, v);
      }
    }
    return true;
  }
}

export class BrowserLocalProfileStorage implements ProfileStorage {
  private readonly fallback = new MemoryProfileStorage();

  get(key: string): string | null {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return this.fallback.get(key);
      }
    }
    return this.fallback.get(key);
  }

  replace(values: Record<string, string | null>): boolean {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        for (const [k, v] of Object.entries(values)) {
          if (v === null) {
            window.localStorage.removeItem(k);
          } else {
            window.localStorage.setItem(k, v);
          }
        }
        return true;
      } catch {
        return false;
      }
    }
    return this.fallback.replace(values);
  }
}

function defaultElrsChannels(): ElrsChannel[] {
  const defaultInputIds: Record<number, string> = {
    1: 'right_x',
    2: 'right_y',
    3: 'left_y',
    4: 'left_x',
  };
  return Array.from({ length: 16 }, (_, idx) => {
    const channel = idx + 1;
    return {
      channel,
      inputId: defaultInputIds[channel] ?? '',
      reversed: false,
      limit: 1,
      deadzone: 0.05,
      failsafe: 0,
    };
  });
}

function mapping(
  action: ControlAction,
  scale = 1,
  customPayload = '',
  topicOverride = '',
): InputMapping {
  return { action, scale, customPayload, topicOverride };
}

function baseProfileDefaults(id: string, name: string, type: RobotType): RobotProfile {
  return {
    id,
    name,
    type,
    controlLink: 'ROS_GATEWAY',
    ros: {
      version: 'ROS2',
      webSocketUrl: 'ws://192.168.12.1:9090',
      driveTopic: '/cmd_vel',
      armTopic: '/servo_node/delta_twist_cmds',
      actionTopic: '/xc/action',
      rawInputTopic: '/xc/raw_input',
      publishRateHz: 20,
      deadzone: 0.08,
      maxLinear: 0.8,
      maxAngular: 1.2,
      autoReconnect: true,
    },
    extensions: {
      mapTopic: '/map',
      pointCloudTopic: '/points',
      laserScanTopic: '/scan',
      depthImageTopic: '/depth/image_raw',
      rtkFixTopic: '/fix',
    },
    mappings: {},
    workbench: {
      robotId: 'xc-robot-01',
      commandTopic: '/xc/control',
      statusTopic: '/xc/status',
      batteryTopic: '/battery_state',
      odometryTopic: '/odom',
      diagnosticsTopic: '/diagnostics',
      jointsTopic: '/joint_states',
      tfTopic: '/tf',
      tfStaticTopic: '/tf_static',
      baseFrame: 'base_link',
      mapFrame: 'map',
      inputTimeoutMs: 250,
      elrs: defaultElrsChannels(),
      rtkAccuracyThresholdM: 0.05,
    },
    lcm: {
      robotId: 'xc-robot',
      multicastAddress: '239.255.76.67',
      port: 7667,
      ttl: 1,
      controlChannel: 'XC_CONTROL',
      statusChannel: 'XC_STATUS',
      batteryChannel: 'XC_BATTERY',
      odometryChannel: 'XC_ODOM',
      diagnosticsChannel: 'XC_DIAG',
      jointsChannel: 'XC_JOINTS',
      tfChannel: 'XC_TF',
      mapInfoChannel: 'XC_MAP_INFO',
      mapChunkChannel: 'XC_MAP_CHUNK',
      pointCloudInfoChannel: 'XC_PC_INFO',
      pointCloudChunkChannel: 'XC_PC_CHUNK',
    },
    telemetry: {
      battery: 'ROS',
      odometry: 'ROS',
      diagnostics: 'ROS',
      joints: 'ROS',
      tf: 'ROS',
      map: 'ROS',
      pointCloud: 'ROS',
      laserScan: 'ROS',
      depth: 'ROS',
      rtk: 'ROS',
    },
    video: {
      url: '',
      protocol: 'AUTO',
      iceServers: [],
    },
    foxglove: {
      url: 'ws://192.168.12.1:8765',
      autoReconnect: true,
      maxPointSamples: 50000,
    },
  };
}

export function quadrupedPreset(): RobotProfile {
  const p = baseProfileDefaults(DEFAULT_QUADRUPED_ID, '四足机器人', 'QUADRUPED');
  p.workbench.robotId = 'xc-quadruped-01';
  p.mappings = {
    left_y: mapping('LINEAR_X', 1),
    left_x: mapping('LINEAR_Y', -1),
    right_x: mapping('ANGULAR_Z', -1),
    pause: mapping('EMERGENCY_STOP'),
    c1: mapping('STAND'),
    c2: mapping('SIT'),
    c3: mapping('GAIT_NEXT'),
    go_home: mapping('HOME'),
  };
  return p;
}

export function armPreset(): RobotProfile {
  const p = baseProfileDefaults('preset-arm', '机械臂', 'ARM');
  p.workbench.robotId = 'xc-arm-01';
  p.mappings = {
    left_x: mapping('ARM_Y', -1),
    left_y: mapping('ARM_X', 1),
    right_y: mapping('ARM_Z', 1),
    right_x: mapping('ARM_YAW', -1),
    left_dial: mapping('ARM_ROLL', 1),
    right_dial: mapping('ARM_PITCH', 1),
    pause: mapping('EMERGENCY_STOP'),
    c1: mapping('GRIPPER_OPEN'),
    c2: mapping('GRIPPER_CLOSE'),
    go_home: mapping('HOME'),
  };
  return p;
}

export function customPreset(): RobotProfile {
  const p = baseProfileDefaults('preset-custom', '自定义机器人', 'CUSTOM');
  p.workbench.robotId = 'xc-custom-01';
  p.mappings = {
    pause: mapping('EMERGENCY_STOP'),
  };
  return p;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function rejectSecretsRecursive(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      rejectSecretsRecursive(item);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
        throw new Error(`Tokens cannot be stored in profiles (forbidden key: ${key})`);
      }
      rejectSecretsRecursive(entry);
    }
  }
}

function deepMergeDefaults(target: Record<string, unknown>, defaults: Record<string, unknown>): void {
  for (const [key, defVal] of Object.entries(defaults)) {
    const existing = target[key];
    if (existing === undefined || existing === null) {
      target[key] = structuredClone(defVal);
    } else if (key !== 'mappings' && isPlainObject(defVal) && isPlainObject(existing)) {
      deepMergeDefaults(existing, defVal);
    }
  }
}

function parseSchemaVersion(root: Record<string, unknown>): number {
  if (!('schemaVersion' in root) || root.schemaVersion === undefined || root.schemaVersion === null) {
    return 1;
  }
  const raw = root.schemaVersion;
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new Error('Invalid schemaVersion');
  }
  return raw;
}

function requireCondition(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

export function validateProfile(p: RobotProfile): void {
  rejectSecretsRecursive(p);

  requireCondition(VALID_CONTROL_LINKS.has(p.controlLink), 'Invalid controlLink');
  requireCondition(VALID_ROBOT_TYPES.has(p.type), 'Invalid robot type');
  requireCondition(typeof p.id === 'string' && p.id.trim().length > 0, 'Profile id cannot be blank');
  requireCondition(typeof p.name === 'string' && p.name.trim().length > 0, '机器人名称不能为空');

  // Telemetry source checks
  const allSources: TelemetrySourceKind[] = [
    p.telemetry.battery,
    p.telemetry.odometry,
    p.telemetry.diagnostics,
    p.telemetry.joints,
    p.telemetry.tf,
    p.telemetry.map,
    p.telemetry.pointCloud,
  ];
  for (const s of allSources) {
    requireCondition(VALID_TELEMETRY_ALL.has(s), `Invalid telemetry source: ${String(s)}`);
  }
  for (const s of [p.telemetry.laserScan, p.telemetry.depth, p.telemetry.rtk]) {
    requireCondition(VALID_TELEMETRY_ROS_FG.has(s), `Telemetry source ${String(s)} does not support LCM`);
  }

  // Mappings checks
  requireCondition(isPlainObject(p.mappings), 'Invalid mappings');
  for (const m of Object.values(p.mappings)) {
    requireCondition(VALID_ACTIONS.has(m.action), `Invalid control action: ${String(m.action)}`);
    requireCondition(typeof m.scale === 'number' && Number.isFinite(m.scale), 'Mapping scale must be finite');
  }

  // ROS checks
  requireCondition(VALID_ROS_VERSIONS.has(p.ros.version), 'Invalid ROS version');
  requireCondition(
    Number.isInteger(p.ros.publishRateHz) && p.ros.publishRateHz >= 1 && p.ros.publishRateHz <= 50,
    'publishRateHz must be 1..50',
  );
  requireCondition(
    Number.isFinite(p.ros.deadzone) && p.ros.deadzone >= 0 && p.ros.deadzone <= 0.5,
    'deadzone must be 0..0.5',
  );
  requireCondition(
    Number.isFinite(p.ros.maxLinear) && p.ros.maxLinear >= 0 && Number.isFinite(p.ros.maxAngular) && p.ros.maxAngular >= 0,
    'maxLinear/maxAngular must be finite >= 0',
  );
  requireCondition(WS_URL_RE.test(p.ros.webSocketUrl), 'ROS 地址无效');
  requireCondition(WS_URL_RE.test(p.foxglove.url), 'Foxglove WebSocket 地址无效');
  requireCondition(
    Number.isInteger(p.foxglove.maxPointSamples) &&
      p.foxglove.maxPointSamples >= 1000 &&
      p.foxglove.maxPointSamples <= 250000,
    'Foxglove 点云采样上限范围无效',
  );

  // Workbench checks
  requireCondition(p.workbench.robotId.trim().length > 0, 'workbench.robotId cannot be blank');
  requireCondition(
    Number.isInteger(p.workbench.inputTimeoutMs) &&
      p.workbench.inputTimeoutMs >= 100 &&
      p.workbench.inputTimeoutMs <= 300,
    'inputTimeoutMs must be 100..300',
  );
  requireCondition(
    Number.isFinite(p.workbench.rtkAccuracyThresholdM) &&
      p.workbench.rtkAccuracyThresholdM >= 0.01 &&
      p.workbench.rtkAccuracyThresholdM <= 100,
    'RTK 精度阈值范围无效',
  );

  // LCM checks
  requireCondition(MULTICAST_IPV4_RE.test(p.lcm.multicastAddress), 'LCM 地址必须是 IPv4 组播地址');
  requireCondition(Number.isInteger(p.lcm.port) && p.lcm.port >= 1 && p.lcm.port <= 65535, 'LCM 端口无效');
  requireCondition(Number.isInteger(p.lcm.ttl) && p.lcm.ttl >= 0 && p.lcm.ttl <= 1, 'LCM TTL 无效');
  requireCondition(LCM_ROBOT_ID_RE.test(p.lcm.robotId), 'LCM 机器人 ID 无效');

  const lcmChannels = [
    p.lcm.controlChannel,
    p.lcm.statusChannel,
    p.lcm.batteryChannel,
    p.lcm.odometryChannel,
    p.lcm.diagnosticsChannel,
    p.lcm.jointsChannel,
    p.lcm.tfChannel,
    p.lcm.mapInfoChannel,
    p.lcm.mapChunkChannel,
    p.lcm.pointCloudInfoChannel,
    p.lcm.pointCloudChunkChannel,
  ];
  requireCondition(
    lcmChannels.every((c) => LCM_CHANNEL_RE.test(c)) && new Set(lcmChannels).size === lcmChannels.length,
    'LCM 频道名无效或重复',
  );

  // Topic checks
  const requiredTopics = [
    p.workbench.commandTopic,
    p.workbench.statusTopic,
    p.ros.driveTopic,
    p.ros.armTopic,
    p.ros.actionTopic,
  ];
  const telemetryTopics = [
    p.extensions.mapTopic,
    p.extensions.pointCloudTopic,
    p.extensions.laserScanTopic ?? '',
    p.extensions.depthImageTopic ?? '',
    p.extensions.rtkFixTopic ?? '',
    p.workbench.batteryTopic,
    p.workbench.odometryTopic,
    p.workbench.diagnosticsTopic,
    p.workbench.jointsTopic,
    p.workbench.tfTopic,
    p.workbench.tfStaticTopic,
  ];

  requireCondition(requiredTopics.every((t) => ROS_TOPIC_RE.test(t)), 'ROS 主题需为绝对路径');
  requireCondition(
    telemetryTopics.every((t) => t.length === 0 || ROS_TOPIC_RE.test(t)),
    'ROS 遥测主题需为绝对路径',
  );
  requireCondition(p.extensions.mapTopic.length > 0 && p.extensions.pointCloudTopic.length > 0, 'Map/PointCloud topics required');
  requireCondition(p.workbench.commandTopic !== p.workbench.statusTopic, 'commandTopic and statusTopic must differ');

  const nonEmptyTel = telemetryTopics.filter((t) => t.length > 0);
  requireCondition(new Set(nonEmptyTel).size === nonEmptyTel.length, '遥测主题不能重复');
  requireCondition(
    nonEmptyTel.every((t) => t !== p.workbench.commandTopic && t !== p.workbench.statusTopic),
    '遥测主题不能与控制主题冲突',
  );

  requireCondition(p.workbench.baseFrame.trim().length > 0 && p.workbench.mapFrame.trim().length > 0, 'Frames cannot be blank');

  // ELRS checks
  requireCondition(Array.isArray(p.workbench.elrs) && p.workbench.elrs.length === 16, 'ELRS must have 16 channels');
  const elrsSet = new Set(p.workbench.elrs.map((e) => e.channel));
  requireCondition(elrsSet.size === 16 && p.workbench.elrs.every((e) => e.channel >= 1 && e.channel <= 16), 'ELRS channels must be 1..16');
  requireCondition(
    p.workbench.elrs.every(
      (e) =>
        Number.isFinite(e.limit) &&
        e.limit >= 0 &&
        e.limit <= 1 &&
        Number.isFinite(e.deadzone) &&
        e.deadzone >= 0 &&
        e.deadzone <= 0.5 &&
        Number.isFinite(e.failsafe) &&
        e.failsafe >= -1 &&
        e.failsafe <= 1,
    ),
    'ELRS channel parameters out of range',
  );

  // Video checks
  requireCondition(VALID_VIDEO_PROTOCOLS.has(p.video.protocol), 'Invalid video protocol');
  requireCondition(VIDEO_URL_RE.test(p.video.url), '图传地址无效');
  requireCondition(
    Array.isArray(p.video.iceServers) &&
      p.video.iceServers.length <= 8 &&
      p.video.iceServers.every((s) => ICE_SERVER_RE.test(s.trim())),
    'ICE 服务器地址需以 stun: / turn: / turns: 开头',
  );
}

export function validateStore(store: ProfileStore): void {
  rejectSecretsRecursive(store);
  requireCondition(store.schemaVersion === PROFILE_SCHEMA_CURRENT, 'Schema version must be 5');
  requireCondition(
    Array.isArray(store.profiles) && store.profiles.length >= 1 && store.profiles.length <= 100,
    'Profiles count must be 1..100',
  );
  const ids = new Set(store.profiles.map((p) => p.id));
  requireCondition(ids.size === store.profiles.length, 'Duplicate profile ids');
  requireCondition(ids.has(store.activeProfileId), 'activeProfileId must match a profile');
  for (const p of store.profiles) {
    validateProfile(p);
  }
}

export class ProfileRepository {
  constructor(private readonly storage: ProfileStorage = new BrowserLocalProfileStorage()) {}

  load(): ProfileStore {
    const currentJson = this.storage.get(KEY_STORE_V5);
    if (currentJson && currentJson.trim().length > 0) {
      const root = JSON.parse(currentJson) as unknown;
      requireCondition(isPlainObject(root), 'Profile store must be JSON object');
      const version = parseSchemaVersion(root);
      if (version > PROFILE_SCHEMA_CURRENT) {
        throw new Error('Unsupported future profile schema; original data retained');
      }
      if (version === PROFILE_SCHEMA_MIN_MIGRATABLE) {
        const migrated = this.parseStore(currentJson, true);
        if (
          !this.storage.replace({
            [KEY_STORE_V5]: JSON.stringify(migrated),
            [KEY_STORE_V4_BACKUP]: currentJson,
          })
        ) {
          throw new Error('Profile migration persistence failed');
        }
        return migrated;
      }
      if (version < PROFILE_SCHEMA_MIN_MIGRATABLE) {
        return this.resetToDefaultStore();
      }
      return this.parseStore(currentJson, false);
    }

    const legacyV4 = this.storage.get(KEY_STORE_V4);
    if (legacyV4 && legacyV4.trim().length > 0) {
      const root = JSON.parse(legacyV4) as unknown;
      requireCondition(isPlainObject(root), 'Profile store must be JSON object');
      const version = parseSchemaVersion(root);
      if (version > PROFILE_SCHEMA_CURRENT) {
        throw new Error('Unsupported future profile schema; original data retained');
      }
      if (version === PROFILE_SCHEMA_MIN_MIGRATABLE) {
        const migrated = this.parseStore(legacyV4, true);
        if (
          !this.storage.replace({
            [KEY_STORE_V5]: JSON.stringify(migrated),
            [KEY_STORE_V4_BACKUP]: legacyV4,
            [KEY_STORE_V4]: null,
          })
        ) {
          throw new Error('Profile v4 to v5 migration failed');
        }
        return migrated;
      }
      if (version < PROFILE_SCHEMA_MIN_MIGRATABLE) {
        return this.resetToDefaultStore();
      }
      return this.parseStore(legacyV4, false);
    }

    return this.resetToDefaultStore();
  }

  save(store: ProfileStore): void {
    validateStore(store);
    if (!this.storage.replace({ [KEY_STORE_V5]: JSON.stringify(store) })) {
      throw new Error('Profile persistence failed');
    }
  }

  importJson(json: string): ProfileStore {
    const next = this.parseStore(json, true);
    const previous = this.storage.get(KEY_STORE_V5);
    const patch: Record<string, string | null> = {
      [KEY_STORE_V5]: JSON.stringify(next),
    };
    if (previous !== null) {
      patch[KEY_STORE_BEFORE_IMPORT] = previous;
    }
    if (!this.storage.replace(patch)) {
      throw new Error('Profile import persistence failed');
    }
    return next;
  }

  exportJson(store?: ProfileStore): string {
    const target = store ?? this.load();
    validateStore(target);
    return JSON.stringify(target, null, 2);
  }

  activeProfile(): RobotProfile {
    const store = this.load();
    return store.profiles.find((p) => p.id === store.activeProfileId) ?? store.profiles[0]!;
  }

  setActive(profileId: string): ProfileStore {
    const store = this.load();
    if (store.profiles.some((p) => p.id === profileId)) {
      const updated: ProfileStore = { ...store, activeProfileId: profileId };
      this.save(updated);
      return updated;
    }
    return store;
  }

  upsert(profile: RobotProfile, makeActive = true): ProfileStore {
    validateProfile(profile);
    const store = this.load();
    const profiles = [...store.profiles];
    const index = profiles.findIndex((p) => p.id === profile.id);
    if (index >= 0) {
      profiles[index] = profile;
    } else {
      profiles.push(profile);
    }
    const updated: ProfileStore = {
      schemaVersion: 5,
      activeProfileId: makeActive ? profile.id : store.activeProfileId,
      profiles,
    };
    this.save(updated);
    return updated;
  }

  create(name: string, type: RobotType): RobotProfile {
    const base =
      type === 'QUADRUPED'
        ? quadrupedPreset()
        : type === 'ARM'
          ? armPreset()
          : customPreset();
    const id =
      typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `prof-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
    return { ...base, id, name };
  }

  delete(profileId: string): boolean {
    const store = this.load();
    if (store.profiles.length <= 1) return false;
    const remaining = store.profiles.filter((p) => p.id !== profileId);
    if (remaining.length === store.profiles.length) return false;
    const activeProfileId =
      store.activeProfileId === profileId ? remaining[0]!.id : store.activeProfileId;
    this.save({
      schemaVersion: 5,
      activeProfileId,
      profiles: remaining,
    });
    return true;
  }

  private parseStore(json: string, allowMigration: boolean): ProfileStore {
    requireCondition(json.length <= 1_048_576, 'Profile store JSON exceeds 1 MiB');
    const root = JSON.parse(json) as unknown;
    requireCondition(isPlainObject(root), 'Profile store must be a JSON object');

    const version = parseSchemaVersion(root);
    if (version > PROFILE_SCHEMA_CURRENT) {
      throw new Error('Unsupported future profile schema; original data retained');
    }
    const accepted =
      version === PROFILE_SCHEMA_CURRENT ||
      (allowMigration && version === PROFILE_SCHEMA_MIN_MIGRATABLE);
    requireCondition(accepted, 'Only schema 4 or 5 can be imported');

    rejectSecretsRecursive(root);

    requireCondition(Array.isArray(root.profiles), 'Missing profiles array');
    const defaultsTemplate = customPreset() as unknown as Record<string, unknown>;

    const profiles: RobotProfile[] = (root.profiles as unknown[]).map((entry) => {
      requireCondition(isPlainObject(entry), 'Profile entry must be an object');
      const copy = structuredClone(entry) as Record<string, unknown>;
      requireCondition(
        'id' in copy && 'name' in copy && 'ros' in copy && 'type' in copy,
        'Missing required profile fields',
      );
      if (allowMigration && version === PROFILE_SCHEMA_MIN_MIGRATABLE) {
        deepMergeDefaults(copy, defaultsTemplate);
      } else {
        // Schema 5 requires explicit independent source configuration; merge only non-breaking nested optional defaults if needed
        requireCondition(
          'controlLink' in copy && 'telemetry' in copy && 'video' in copy && 'foxglove' in copy && 'lcm' in copy,
          'Missing independent v5 source configuration',
        );
      }
      // Normalize optional input mapping fields for strict TS shape
      if (isPlainObject(copy.mappings)) {
        for (const [k, v] of Object.entries(copy.mappings)) {
          if (isPlainObject(v)) {
            copy.mappings[k] = {
              action: v.action,
              scale: typeof v.scale === 'number' ? v.scale : 1,
              customPayload: typeof v.customPayload === 'string' ? v.customPayload : '',
              topicOverride: typeof v.topicOverride === 'string' ? v.topicOverride : '',
            };
          }
        }
      }
      const profile = copy as unknown as RobotProfile;
      validateProfile(profile);
      return profile;
    });

    const activeProfileId = root.activeProfileId;
    requireCondition(
      typeof activeProfileId === 'string' && activeProfileId.length > 0,
      'Missing activeProfileId',
    );

    const store: ProfileStore = {
      schemaVersion: 5,
      activeProfileId,
      profiles,
    };
    validateStore(store);
    return store;
  }

  private resetToDefaultStore(): ProfileStore {
    const store: ProfileStore = {
      schemaVersion: 5,
      activeProfileId: DEFAULT_QUADRUPED_ID,
      profiles: [quadrupedPreset(), armPreset()],
    };
    if (
      !this.storage.replace({
        [KEY_STORE_V5]: JSON.stringify(store),
        [KEY_STORE_V4]: null,
        [KEY_STORE_V2]: null,
        profile_store_v1: null,
        profile_store_v3: null,
        [KEY_STORE_BEFORE_IMPORT]: null,
      })
    ) {
      throw new Error('Old profile reset failed');
    }
    return store;
  }
}
