// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import CelestialHero from '../src/components/celestial/CelestialHero';
import { createCelestialScene } from '../src/components/celestial/celestialScene';
import { setToolWebGL } from '../src/toolbar/runtime/resourceManager';

vi.mock('../src/components/celestial/celestialScene', () => ({
  createCelestialScene: vi.fn(({ container }: { container: HTMLElement }) => {
    const canvas = document.createElement('canvas');
    container.append(canvas);
    return { dispose: () => canvas.remove(), setPaused() {}, setTheme() {}, setHoverIndex() {} };
  }),
}));

beforeEach(() => { vi.clearAllMocks(); });

it('keeps one live homepage scene across repeated and batched WebGL handoffs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('main');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<CelestialHero orbits={[]} />));
    for (let i = 0; i < 3; ++i) {
      await act(async () => setToolWebGL(true));
      expect(container.querySelectorAll('canvas')).toHaveLength(0);
      await act(async () => { setToolWebGL(false); setToolWebGL(true); setToolWebGL(false); });
      expect(container.querySelectorAll('canvas')).toHaveLength(1);
    }
    expect(createCelestialScene).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    setToolWebGL(false);
    vi.unstubAllGlobals();
  }
});

it('hydrates the static homepage with a saved dark theme while a WebGL tool is open', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('main');
  const hero = <CelestialHero orbits={[]} />;
  container.innerHTML = renderToString(hero);
  document.documentElement.dataset.celestial = 'rigel';
  setToolWebGL(true);
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => { root = hydrateRoot(container, hero, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.querySelector('.is-rigel')?.parentElement?.getAttribute('aria-pressed')).toBe('true');
    expect(createCelestialScene).not.toHaveBeenCalled();
    await act(async () => setToolWebGL(false));
    expect(createCelestialScene).toHaveBeenCalledWith(expect.objectContaining({ initialCelestial: 'rigel' }));
  } finally {
    await act(async () => root?.unmount());
    setToolWebGL(false);
    delete document.documentElement.dataset.celestial;
    vi.unstubAllGlobals();
  }
});
