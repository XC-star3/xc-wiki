import type { RcInputEvent } from '../contracts.js';
import type { InputKind } from '../control/ControlEngine.js';

export interface GamepadStatus {
  connected: boolean;
  name: string;
  index: number | null;
}

export interface GamepadManagerOptions {
  pollIntervalMs?: number;
  clock?: () => number;
  onInput?: (event: RcInputEvent, kind: InputKind) => void;
  onConnectionChanged?: (status: GamepadStatus) => void;
}

const STANDARD_BUTTON_IDS: ReadonlyArray<[number, string]> = [
  [0, 'c1'],
  [1, 'c2'],
  [2, 'c3'],
  [3, 'go_home'],
  [4, 'lb'],
  [5, 'rb'],
  [6, 'lt'],
  [7, 'rt'],
  [8, 'select'],
  [9, 'pause'],
];

/**
 * Web Gamepad API adapter emitting normalized `RcInputEvent` samples (`left_x`,
 * `left_y`, `right_x`, `right_y`, and standard buttons) into `ControlEngine.input`.
 */
export class GamepadManager {
  private readonly pollIntervalMs: number;
  private readonly clock: () => number;
  private readonly onInput?: (event: RcInputEvent, kind: InputKind) => void;
  private readonly onConnectionChanged?: (status: GamepadStatus) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private cleanupListeners: (() => void) | null = null;
  private status: GamepadStatus = { connected: false, name: '', index: null };
  private readonly lastButtonState = new Map<string, boolean>();

  constructor(options: GamepadManagerOptions = {}) {
    this.pollIntervalMs = options.pollIntervalMs ?? 20;
    this.clock = options.clock ?? (() => Date.now());
    this.onInput = options.onInput;
    this.onConnectionChanged = options.onConnectionChanged;
  }

  getStatus(): GamepadStatus {
    return this.status;
  }

  start(): void {
    if (this.timer !== null) return;
    if (typeof window !== 'undefined') {
      const onConnect = () => this.poll();
      const onDisconnect = () => this.poll();
      window.addEventListener('gamepadconnected', onConnect);
      window.addEventListener('gamepaddisconnected', onDisconnect);
      this.cleanupListeners = () => {
        window.removeEventListener('gamepadconnected', onConnect);
        window.removeEventListener('gamepaddisconnected', onDisconnect);
      };
    }
    this.timer = setInterval(() => this.poll(), this.pollIntervalMs);
    this.poll();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    this.lastButtonState.clear();
  }

  poll(injectedGamepads?: ReadonlyArray<Gamepad | null>): void {
    const pads: ReadonlyArray<Gamepad | null> =
      injectedGamepads ??
      (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
        ? Array.from(navigator.getGamepads())
        : []);

    const active = pads.find((gp): gp is Gamepad => Boolean(gp && gp.connected)) ?? null;
    if (!active) {
      if (this.status.connected) {
        this.status = { connected: false, name: '', index: null };
        this.lastButtonState.clear();
        this.onConnectionChanged?.(this.status);
      }
      return;
    }

    if (!this.status.connected || this.status.index !== active.index || this.status.name !== active.id) {
      this.status = { connected: true, name: active.id, index: active.index };
      this.onConnectionChanged?.(this.status);
    }

    const now = this.clock();
    const lx = active.axes[0] ?? 0;
    const ly = -(active.axes[1] ?? 0); // Forward stick up => +1
    const rx = active.axes[2] ?? 0;
    const ry = -(active.axes[3] ?? 0);

    const emitAnalog = (id: string, value: number) => {
      this.onInput?.(
        {
          id,
          value: Number.isFinite(value) ? value : 0,
          timestampMs: now,
          receivedAtMs: now,
          source: 'gamepad',
        },
        'ANALOG',
      );
    };

    emitAnalog('left_x', lx);
    emitAnalog('left_y', ly);
    emitAnalog('right_x', rx);
    emitAnalog('right_y', ry);

    for (const [btnIndex, id] of STANDARD_BUTTON_IDS) {
      const btn = active.buttons[btnIndex];
      if (!btn) continue;
      const pressed = Boolean(btn.pressed || btn.value > 0.5);
      const prev = this.lastButtonState.get(id) ?? false;
      if (pressed !== prev) {
        this.lastButtonState.set(id, pressed);
        this.onInput?.(
          {
            id,
            value: pressed ? 1 : 0,
            pressed,
            timestampMs: now,
            receivedAtMs: now,
            source: 'gamepad',
          },
          'BUTTON',
        );
      }
    }
  }
}
