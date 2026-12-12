// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SetupBay3D, { type SetupBaySheetData } from '../src/components/setup/SetupBay3D';
import { setToolWebGL } from '../src/toolbar/runtime/resourceManager';

// Exercise the real scene, choreography, and React callbacks without a GPU.
vi.mock('three', async importOriginal => ({
  ...await importOriginal<typeof import('three')>(),
  WebGLRenderer: class {
    domElement = document.createElement('canvas');
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  },
}));

const sheets: SetupBaySheetData[] = ['A', 'B'].map((id, index) => ({
  id, bayNo: index + 1, code: id, title: id, eyebrow: '', lede: '', scale: '', schematic: 'laptop',
  specs: [{ partNo: id, name: id, spec: '', region: 'display' }],
}));
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
let now = 0;
const click = (selector: string, index = 0) => act(async () => {
  host.querySelectorAll<HTMLButtonElement>(selector)[index]!.click();
});
const toggle = () => click('.su3d-head-actions button:last-child');
const step = async (count: number) => {
  for (let i = 0; i < count; ++i) {
    // Each step is long enough to complete one transition and start the next.
    expect(frames.size).toBe(1);
    const callbacks = [...frames.values()];
    frames.clear();
    now += 1000;
    await act(async () => { callbacks.forEach(frame => frame(now)); });
  }
};
function expectOverview() {
  expect(host.querySelectorAll('canvas')).toHaveLength(1);
  expect(host.querySelector('.is-active, .is-open, .is-hot, .is-unfolded, .su3d-pin, .su3d-dock-btn:disabled')).toBeNull();
  expect(host.textContent).not.toContain('放回货舱');
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++frameId, fn);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<SetupBay3D sheets={sheets} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  setToolWebGL(false);
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(frames.size).toBe(0);
});

it('stops the arm, concurrent signal fade and queued selections on WebGL release', async () => {
  await step(2);
  await click('.su3d-dock-btn');
  expect(host.querySelector('.su3d-dock-btn:disabled')).toBeTruthy();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); });
  await act(async () => setToolWebGL(true));
  expect(frames.size).toBe(0);
  expect(host.querySelector('canvas')).toBeNull();
  await act(async () => setToolWebGL(false));
  await step(12);
  expectOverview();
});

it('opens the requested sheet only when ready, then forgets the panel and highlight on restore', async () => {
  await toggle();
  await click('.su3d-list-card button', 1);
  await step(1);
  expectOverview();
  await step(1);
  expect(host.querySelector('.su3d-dock-btn.is-active')?.textContent).toContain('B');
  await step(8);
  expect(host.querySelector('.su3d-panel.is-open h2')?.textContent).toBe('B');
  await click('.su3d-bom-row');
  expect(host.querySelector('.is-hot')).toBeTruthy();
  await act(async () => { setToolWebGL(true); setToolWebGL(false); });
  await step(12);
  expectOverview();
});

it('discards a pending list selection on a quick return to the overview', async () => {
  await toggle();
  await click('.su3d-list-card button');
  await toggle();
  expect(frames.size).toBe(0);
  await toggle();
  await step(12);
  expectOverview();
});
