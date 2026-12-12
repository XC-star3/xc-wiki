import { createContext, useContext, useSyncExternalStore } from 'react';
import type { TelemetryUiSnapshot } from './StudioContext';

function createEmptyTelemetry(): TelemetryUiSnapshot {
  return {
    battery: null,
    odom: null,
    diagnostics: null,
    joints: null,
    rtk: null,
    pointCount: 0,
    tfCount: 0,
    fps: 0,
    decodedFrames: 0,
    droppedFrames: 0,
    decodeErrors: 0,
  };
}

// Only instruments subscribe. The 3D viewport receives events synchronously.
export class TelemetryStore {
  private snapshot = createEmptyTelemetry();
  private pending = this.snapshot;
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  read = () => this.snapshot;

  update = (fn: (prev: TelemetryUiSnapshot) => TelemetryUiSnapshot) => {
    this.pending = fn(this.pending);
    this.timer ??= setTimeout(() => this.publish(), 100);
  };

  reset = () => {
    clearTimeout(this.timer);
    this.pending = createEmptyTelemetry();
    this.publish();
  };

  private publish() {
    this.timer = undefined;
    this.snapshot = this.pending;
    for (const listener of this.listeners) listener();
  }
}

export const TelemetryContext = createContext<TelemetryStore | null>(null);

export function useTelemetry() {
  const store = useContext(TelemetryContext);
  if (!store) throw new Error('Missing telemetry store');
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}
