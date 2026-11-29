/**
 * @xc-wiki/xc-core
 * Framework-agnostic XC Robot domain types, safety guardrails,
 * tiered token authorization contract, and telemetry simulator.
 * Zero dependency on apps/blog so it can be shared with Tauri 2.0 desktop builds.
 */

export type RobotAccessTier = 'telemetry-readonly' | 'motion-control';

export type RobotConnectionState =
  | 'disconnected'
  | 'authenticating'
  | 'streaming-readonly'
  | 'armed-control'
  | 'estop-latched';

export interface RobotTokenGrant {
  tier: RobotAccessTier;
  token: string;
  expiresAt: number;
  issuedBy: 'esa-edge' | 'local-sim';
  webrtcUrl?: string;
}

export interface JointTelemetry {
  id: string;
  label: string;
  angleDeg: number;
  torqueNm: number;
  tempC: number;
}

export interface RobotTelemetryFrame {
  timestamp: number;
  uptimeSec: number;
  batteryPct: number;
  busVoltageV: number;
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  watchdogMs: number;
  estopHardwareLatched: boolean;
  joints: JointTelemetry[];
}

export const WATCHDOG_TIMEOUT_MS = 350;

export const DEFAULT_JOINT_IDS = [
  { id: 'FL-H', label: '前左髋 FL-Hip' },
  { id: 'FL-K', label: '前左膝 FL-Knee' },
  { id: 'FR-H', label: '前右髋 FR-Hip' },
  { id: 'FR-K', label: '前右膝 FR-Knee' },
  { id: 'RL-H', label: '后左髋 RL-Hip' },
  { id: 'RR-H', label: '后右髋 RR-Hip' },
] as const;

export function createSimulatedFrame(elapsedSec: number, estop: boolean): RobotTelemetryFrame {
  const wave = estop ? 0 : Math.sin(elapsedSec * 1.4);
  const sway = estop ? 0 : Math.cos(elapsedSec * 0.9);
  return {
    timestamp: Date.now(),
    uptimeSec: Math.floor(elapsedSec + 1842),
    batteryPct: Math.max(12, Number((84.2 - elapsedSec * 0.004).toFixed(1))),
    busVoltageV: Number((48.6 + sway * 0.15).toFixed(2)),
    pitchDeg: Number((wave * 3.8).toFixed(2)),
    rollDeg: Number((sway * 2.4).toFixed(2)),
    yawDeg: Number(((elapsedSec * 4.5) % 360).toFixed(1)),
    watchdogMs: estop ? 0 : Math.round(18 + Math.abs(Math.sin(elapsedSec * 3.1)) * 14),
    estopHardwareLatched: estop,
    joints: DEFAULT_JOINT_IDS.map((j, idx) => {
      const phase = elapsedSec * 1.6 + idx * 0.85;
      return {
        id: j.id,
        label: j.label,
        angleDeg: estop ? 0 : Number((Math.sin(phase) * 24).toFixed(1)),
        torqueNm: estop ? 0 : Number((2.4 + Math.abs(Math.cos(phase)) * 6.8).toFixed(1)),
        tempC: Number((36.5 + (idx % 3) * 1.4 + Math.sin(elapsedSec * 0.2 + idx) * 0.6).toFixed(1)),
      };
    }),
  };
}

export async function requestRobotToken(
  tier: RobotAccessTier,
  passphrase?: string,
  endpoint = '/api/robot/token',
): Promise<RobotTokenGrant> {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier, passphrase }),
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<RobotTokenGrant>;
      if (data.token && data.expiresAt && data.tier) {
        return {
          tier: data.tier,
          token: data.token,
          expiresAt: data.expiresAt,
          issuedBy: 'esa-edge',
          webrtcUrl: data.webrtcUrl,
        };
      }
    }
  } catch {
    // Local static dev without ESA edge runtime falls back cleanly to simulation grant.
  }

  return {
    tier,
    token: `sim.${tier}.${Math.random().toString(36).slice(2, 10)}`,
    expiresAt: Date.now() + (tier === 'motion-control' ? 5 : 15) * 60 * 1000,
    issuedBy: 'local-sim',
  };
}
