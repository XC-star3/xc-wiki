/// <reference types="vitest/jsdom" />
// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FoxgloveBridgeTelemetryTransport, generateSampleMcap, ProfileRepository } from '@xc-wiki/xc-core';
import { XcRoboStudio, type XcRoboStudioProps } from '../src/Workbench';
import { useReplay, useSession, useStudio } from '../src/components/StudioContext';
import { TelemetryStore, useTelemetry } from '../src/components/TelemetryStore';
import { WorkerDecodeClient } from '../src/worker/WorkerDecodeClient';

let studio: ReturnType<typeof useStudio>;
let replay: ReturnType<typeof useReplay>;
let session: ReturnType<typeof useSession>;
let telemetry: ReturnType<typeof useTelemetry>;
let root: ReturnType<typeof createRoot>;
let container: HTMLElement;
let panels: string[];
const changes = new Set<() => void>();
const layoutChanged = () => changes.forEach(fn => fn());
const api = {
  width: 1200,
  clear() { panels = []; layoutChanged(); },
  addPanel({ id }: { id: string }) { panels.push(id); layoutChanged(); },
  fromJSON(ids: string[]) { panels = ids; layoutChanged(); },
  toJSON() { return panels; },
  onDidLayoutChange(fn: () => void) {
    changes.add(fn);
    return { dispose: () => changes.delete(fn) };
  },
};

vi.mock('dockview', () => ({
  DockviewReact({ onReady }: { onReady: (event: { api: typeof api }) => void }) {
    studio = useStudio();
    replay = useReplay();
    session = useSession();
    telemetry = useTelemetry();
    useLayoutEffect(() => onReady({ api }), [onReady]);
    return null;
  },
}));
vi.mock('../src/components/XcDrawer', () => ({ XcDrawer: () => null }));

const mount = (props: XcRoboStudioProps = {}) => act(async () => root.render(<XcRoboStudio {...props} />));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const selectedLayout = () => container.querySelector('[aria-label="工作区布局预设"] [aria-pressed=true]')?.textContent;

beforeEach(() => {
  vi.stubGlobal('localStorage', jsdom.window.localStorage);
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(changes.size).toBe(0);
});

it('runs standalone with system colors, saved profiles and no host authorization service', async () => {
  const repo = new ProfileRepository();
  const store = repo.load();
  store.profiles[0]!.name = 'Saved robot';
  repo.save(store);
  await mount();
  expect(studio.activeProfile.name).toBe('Saved robot');
  expect(studio.theme.colorScheme).toBe('dark');
  expect(studio.authLabel).toBeUndefined();
  await mount({ colorScheme: 'light', requestToken: vi.fn(), authLabel: 'Test provider' });
  expect(studio.theme.colorScheme).toBe('light');
  expect(studio.authLabel).toBe('Test provider');
});

it('clears Mock data and restores the last custom layout without mixing storage keys', async () => {
  const prefix = 'xc_robostudio_dockview_v2_';
  const custom = ['telemetry', 'videoWhep'];
  localStorage.setItem(prefix + 'quad', JSON.stringify(custom));
  await mount();
  await tick(800);
  expect(telemetry.battery).toBeTruthy();
  const previousStudio = studio;
  await tick(250);
  expect(studio).toBe(previousStudio);
  await act(async () => container.querySelectorAll<HTMLButtonElement>('[aria-label="工作区布局预设"] button')[1]!.click());
  expect(panels).toEqual(custom);
  await act(async () => studio.selectTransport('replay'));
  expect(selectedLayout()).toBe('MCAP 回放');
  expect(panels).toEqual(['perception3d', 'mcapReplay', 'telemetry']);
  layoutChanged();
  expect(localStorage.getItem(prefix + 'mcap-replay')).toBe(JSON.stringify(panels));
  await tick(200);
  expect(telemetry).toMatchObject({ battery: null, rtk: null, odom: null, joints: null, diagnostics: null, decodedFrames: 0 });
  await act(async () => studio.loadSampleMcap());
  await tick(120);
  expect(replay).toMatchObject({ active: true, loading: false, messageCount: 200 });
  expect(telemetry.decodedFrames).toBe(10);
  await act(async () => studio.selectTransport('mock'));
  expect(replay).toMatchObject({ active: false, messageCount: 0, sourceLabel: '' });
  expect(session.replayActive).toBe(false);
  expect(telemetry.decodedFrames).toBe(0);
  expect(selectedLayout()).toBe('多窗格');
  expect(panels).toEqual(custom);
  expect(changes.size).toBe(1);
  await act(async () => container.querySelectorAll<HTMLButtonElement>('[aria-label="工作区布局预设"] button')[3]!.click());
  await act(async () => studio.selectTransport('replay'));
  await act(async () => studio.selectTransport('mock'));
  expect(panels).toEqual(custom);
});

it('waits for the replay transport on direct load and clears data after a failed replacement', async () => {
  const data = await generateSampleMcap({ durationSec: 1, rateHz: 10 });
  await mount();
  let load!: Promise<void>;
  await act(async () => { load = studio.loadMcapSource({ kind: 'buffer', data }); });
  await act(async () => load);
  await tick(120);
  expect(replay.active).toBe(true);
  expect(telemetry.decodedFrames).toBe(10);
  await act(async () => studio.loadMcapSource({ kind: 'buffer', data: new Uint8Array(10) }));
  expect(replay.error).toBeTruthy();
  expect(replay.active).toBe(false);
  expect(telemetry.decodedFrames).toBe(0);
  await act(async () => studio.replayStop());
  expect(replay.error).toBeNull();
});

it('routes Foxglove raw data exactly once and ignores late callbacks after switching', async () => {
  const proto = FoxgloveBridgeTelemetryTransport.prototype;
  vi.spyOn(proto, 'connect').mockImplementation(() => {});
  const listen = vi.spyOn(proto, 'setListener');
  const decode = vi.spyOn(WorkerDecodeClient.prototype, 'decode');
  await mount({ initialTransport: 'foxglove' });
  const listener = listen.mock.calls[0]![0]!;
  expect(listener.onEnvelope).toBeUndefined();
  const raw = {
    kind: 'battery', topic: '/battery', source: 'ROS', encoding: 'json', stampSec: 1,
    payload: JSON.stringify({ voltage: 42, current: 1, percentage: 0.5, temperature: 30 }),
  } as const;
  listener.onRawMessage!(raw);
  await tick(120);
  expect(telemetry.battery?.voltage).toBe(42);
  expect(telemetry.decodedFrames).toBe(1);
  await act(async () => studio.selectTransport('replay'));
  listener.onRawMessage!(raw);
  await tick(120);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(telemetry.battery).toBeNull();
});

it('coalesces instrument updates at 10 Hz and discards pending samples on reset', () => {
  const store = new TelemetryStore();
  const notified = vi.fn();
  store.subscribe(notified);
  const increment = () => store.update(prev => ({ ...prev, decodedFrames: prev.decodedFrames + 1 }));
  for (let i = 0; i < 200; i++) increment();
  vi.advanceTimersByTime(99);
  expect(notified).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(store.read().decodedFrames).toBe(200);
  increment();
  store.reset();
  vi.advanceTimersByTime(100);
  expect(notified).toHaveBeenCalledTimes(2);
  expect(store.read().decodedFrames).toBe(0);
});
