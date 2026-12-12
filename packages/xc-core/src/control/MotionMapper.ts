import type { ControlAction, RobotProfile, TwistValues } from '../contracts.js';

export const MOTION_ACTIONS: ReadonlySet<ControlAction> = new Set<ControlAction>([
  'LINEAR_X',
  'LINEAR_Y',
  'ANGULAR_Z',
  'ARM_X',
  'ARM_Y',
  'ARM_Z',
  'ARM_ROLL',
  'ARM_PITCH',
  'ARM_YAW',
]);

export const ANALOG_INPUT_IDS: ReadonlySet<string> = new Set<string>([
  'left_x',
  'left_y',
  'right_x',
  'right_y',
  'left_dial',
  'right_dial',
  'lt',
  'rt',
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteMagnitude(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

export const MotionMapper = {
  normalize(raw: number, deadzone: number): number {
    if (!Number.isFinite(raw)) return 0;
    const normalized = clamp(raw, -1, 1);
    const safeDeadzone = Number.isFinite(deadzone) ? clamp(deadzone, 0, 0.5) : 0;
    if (Math.abs(normalized) <= safeDeadzone) return 0;
    const rescaled = (Math.abs(normalized) - safeDeadzone) / (1 - safeDeadzone);
    return normalized < 0 ? -rescaled : rescaled;
  },

  build(profile: RobotProfile, normalizedInputs: Record<string, number>): TwistValues {
    let linearX = 0;
    let linearY = 0;
    let linearZ = 0;
    let angularX = 0;
    let angularY = 0;
    let angularZ = 0;

    const maxLinear = finiteMagnitude(profile.ros.maxLinear);
    const maxAngular = finiteMagnitude(profile.ros.maxAngular);

    for (const [inputId, inputValue] of Object.entries(normalizedInputs)) {
      const mapping = profile.mappings[inputId];
      if (!mapping) continue;
      const scale = mapping.scale;
      if (!Number.isFinite(inputValue) || !Number.isFinite(scale)) continue;
      const value = inputValue * scale;
      switch (mapping.action) {
        case 'LINEAR_X':
        case 'ARM_X':
          linearX += value * maxLinear;
          break;
        case 'LINEAR_Y':
        case 'ARM_Y':
          linearY += value * maxLinear;
          break;
        case 'ARM_Z':
          linearZ += value * maxLinear;
          break;
        case 'ARM_ROLL':
          angularX += value * maxAngular;
          break;
        case 'ARM_PITCH':
          angularY += value * maxAngular;
          break;
        case 'ANGULAR_Z':
        case 'ARM_YAW':
          angularZ += value * maxAngular;
          break;
        default:
          break;
      }
    }

    return {
      linearX: clamp(linearX, -maxLinear, maxLinear),
      linearY: clamp(linearY, -maxLinear, maxLinear),
      linearZ: clamp(linearZ, -maxLinear, maxLinear),
      angularX: clamp(angularX, -maxAngular, maxAngular),
      angularY: clamp(angularY, -maxAngular, maxAngular),
      angularZ: clamp(angularZ, -maxAngular, maxAngular),
    };
  },
};
