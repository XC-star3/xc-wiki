// @vitest-environment jsdom
import { act, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BLOG_EVENTS, dispatchThemeChange, readDomThemeSnapshot } from '@xc-wiki/toolbar-core';
import { usePageWebGL } from '../src/components/usePageWebGL';
import { setToolWebGL } from '../src/toolbar/runtime/resourceManager';
import ToolbarShell, { type ToolbarController } from '../src/toolbar/ToolbarShell';
import { toolbarRegistry } from '../src/toolbar/registry';
import { studioTheme } from '../src/toolbar/adapters/robostudio/theme';

let root: ReturnType<typeof createRoot>;
let controller: ToolbarController;
let container: HTMLElement;
const open = (appId: string) => act(async () => controller.openToolbar({ appId }));
const close = () => act(async () => { window.dispatchEvent(new Event(BLOG_EVENTS.CLOSE_TOOLBAR)); });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('main');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<ToolbarShell onReady={value => { controller = value; }} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('mounts a plain React default without host props, then swaps to an iframe by URL', async () => {
  const app = vi.fn((_props: object) => <section>Independent tool</section>);
  toolbarRegistry.register({
    id: 'plain', name: 'React', icon: 'layers', mountMode: 'react-component', loader: async () => ({ default: app }),
  });
  toolbarRegistry.register({
    id: 'frame', name: 'Frame', icon: 'layers', mountMode: 'iframe-sandbox', src: '/plain.html',
  });
  await open('plain');
  expect(container.textContent).toContain('Independent tool');
  expect(app.mock.calls[0]?.[0]).toEqual({});
  await open('frame');
  expect(container.textContent).not.toContain('Independent tool');
  expect(container.querySelector('iframe')?.getAttribute('src')).toBe('/plain.html');
  await open('orbital-sandbox');
  expect(container.querySelector('iframe')?.getAttribute('src')).toBe('/tools/sandbox-demo.html');
});

it('waits for custom element registration and updates attributes without remounting', async () => {
  const disconnected = vi.fn();
  toolbarRegistry.register({
    id: 'element', name: 'Viewer', icon: 'layers', mountMode: 'web-component',
    tagName: 'test-viewer', attributes: { model: 'demo' }, themeAttribute: 'scheme',
  });
  await open('element');
  expect(container.querySelector('[role=status]')).toBeTruthy();
  await act(async () => {
    customElements.define('test-viewer', class extends HTMLElement { disconnectedCallback() { disconnected(); } });
  });
  const viewer = container.querySelector('test-viewer');
  expect(viewer?.getAttribute('model')).toBe('demo');
  await act(async () => dispatchThemeChange({ ...readDomThemeSnapshot(), colorScheme: 'dark' }));
  expect(viewer?.getAttribute('scheme')).toBe('dark');
  expect(disconnected).not.toHaveBeenCalled();
  await close();
  expect(disconnected).toHaveBeenCalledTimes(1);
});

it('ignores stale resolutions and restores WebGL on switch and close', async () => {
  const release = vi.fn();
  const restore = vi.fn();
  window.addEventListener(BLOG_EVENTS.WEBGL_RELEASE, release);
  window.addEventListener(BLOG_EVENTS.WEBGL_RESTORE, restore);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  toolbarRegistry.register({
    id: 'slow', name: 'Slow', icon: 'layers', mountMode: 'react-component', requiresWebGL: true,
    loader: async () => { await pending; return { default: () => <div>late</div> }; },
  });
  await open('slow');
  await open('orbital-sandbox');
  await open('slow');
  await close();
  await act(async () => finish());
  expect(container.textContent).toBe('');
  expect(release).toHaveBeenCalledTimes(2);
  expect(restore).toHaveBeenCalledTimes(2);
  window.removeEventListener(BLOG_EVENTS.WEBGL_RELEASE, release);
  window.removeEventListener(BLOG_EVENTS.WEBGL_RESTORE, restore);
});

it('recovers from import and component failures without reloading the page', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let attempts = 0;
  toolbarRegistry.register({
    id: 'retry', name: 'Retry', icon: 'layers', mountMode: 'react-component', requiresWebGL: true,
    loader: async () => {
      if (++attempts === 1) throw new Error('import failed');
      if (attempts === 2) return { default: () => { throw new Error('render failed'); } };
      return { default: () => <div>recovered</div> };
    },
  });
  await open('retry');
  for (const message of ['import failed', 'render failed']) {
    expect(container.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(document.documentElement.hasAttribute('data-tool-webgl')).toBe(false);
    await act(async () => container.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
  }
  expect(container.textContent).toContain('recovered');
  expect(document.documentElement.hasAttribute('data-tool-webgl')).toBe(true);
});

it('maps both earth variants to light and Rigel to dark', () => {
  const theme = readDomThemeSnapshot();
  expect(studioTheme(theme).colorScheme).toBe('light');
  expect(studioTheme({ ...theme, themeVariant: 'earth-sunset' }).colorScheme).toBe('light');
  expect(studioTheme({ ...theme, themeVariant: 'rigel' }).colorScheme).toBe('dark');
});

it('restores the page scene when release and restore finish in a single render', async () => {
  const dispose = vi.fn();
  const mount = vi.fn();
  function Page() {
    const scene = useRef<{ dispose(): void } | null>(null);
    const session = usePageWebGL(scene);
    useEffect(() => {
      if (session === null) return;
      mount();
      scene.current = { dispose };
    }, [session]);
    return null;
  }
  await act(async () => root.render(<Page />));
  await act(async () => { setToolWebGL(true); setToolWebGL(false); });
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(mount).toHaveBeenCalledTimes(2);
});

it('times out an unregistered element and releases the GPU even if registration never finishes', async () => {
  vi.useFakeTimers();
  toolbarRegistry.register({
    id: 'missing', name: 'Missing', icon: 'layers', mountMode: 'web-component',
    tagName: 'unregistered-viewer', requiresWebGL: true,
  });
  await open('missing');
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(container.querySelector('[role=alert]')?.textContent).toContain('加载超时');
  expect(document.documentElement.hasAttribute('data-tool-webgl')).toBe(false);
});
