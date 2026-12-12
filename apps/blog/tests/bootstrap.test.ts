// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BLOG_EVENTS, requestOpenCommandPalette, requestOpenToolbar } from '@xc-wiki/toolbar-core';
import { installToolbarBootstrap } from '../src/toolbar/bootstrap';
import type { ToolbarController } from '../src/toolbar/ToolbarShell';

const controller = { openToolbar: vi.fn(), openCommandPalette: vi.fn() };
const mount = vi.fn<() => Promise<ToolbarController>>();
const load = vi.fn(async () => ({ mountToolbar: mount }));
let ready: ReturnType<typeof Promise.withResolvers<ToolbarController>>;
let dispose: () => void;
let error: HTMLElement;
const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
const key = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: key === 'k' }));

beforeEach(() => {
  document.body.innerHTML = `
    <button data-toolbar-trigger="first"><span>Open</span></button>
    <div role="alert" hidden><button data-retry></button><button data-dismiss></button></div>`;
  error = document.querySelector('[role=alert]')!;
  ready = Promise.withResolvers<ToolbarController>();
  mount.mockReset().mockReturnValue(ready.promise);
  dispose = installToolbarBootstrap(error, load);
});

afterEach(() => {
  dispose();
  history.replaceState(null, '');
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it.each(['Escape', 'close event'])('cancels before the initial download finishes with %s', async method => {
  click('button span');
  if (method === 'Escape') key('Escape');
  else window.dispatchEvent(new Event(BLOG_EVENTS.CLOSE_TOOLBAR));
  await Promise.resolve();
  expect(mount).not.toHaveBeenCalled();
  requestOpenToolbar({ appId: 'second' });
  ready.resolve(controller);
  await ready.promise;
  expect(load).toHaveBeenCalledOnce();
  expect(controller.openToolbar.mock.calls).toEqual([[{ appId: 'second' }]]);
});

it.each(['Escape', 'close event'])('cancels an outstanding first mount with %s', async method => {
  expect(mount).not.toHaveBeenCalled();
  click('button span');
  await Promise.resolve();
  expect(mount).toHaveBeenCalledOnce();
  if (method === 'Escape') key('Escape');
  else window.dispatchEvent(new Event(BLOG_EVENTS.CLOSE_TOOLBAR));
  ready.resolve(controller);
  await ready.promise;
  expect(controller.openToolbar).not.toHaveBeenCalled();
  requestOpenCommandPalette();
  expect(controller.openCommandPalette).toHaveBeenCalledOnce();
  expect(mount).toHaveBeenCalledOnce();
});

it('keeps only the last intent across clicks, shortcuts and programmatic requests', async () => {
  click('button span');
  key('k');
  requestOpenToolbar({ appId: 'last', fullscreen: false });
  await Promise.resolve();
  ready.resolve(controller);
  await ready.promise;
  expect(mount).toHaveBeenCalledOnce();
  expect(controller.openCommandPalette).not.toHaveBeenCalled();
  expect(controller.openToolbar.mock.calls).toEqual([[{ appId: 'last', fullscreen: false }]]);
});

it('toggles the palette off before first mount and ignores a cancelled failure', async () => {
  const download = Promise.withResolvers<{ mountToolbar: typeof mount }>();
  load.mockReturnValueOnce(download.promise);
  key('k');
  key('k');
  download.reject(new Error('offline'));
  await download.promise.catch(() => {});
  expect(mount).not.toHaveBeenCalled();
  expect(error.hidden).toBe(true);
  expect(controller.openCommandPalette).not.toHaveBeenCalled();
});

it('consumes a reload request only once and keeps unrelated history state', async () => {
  dispose();
  const detail = { appId: 'first', fullscreen: false };
  history.replaceState({ other: 1, xcToolbarRetry: { kind: 'tool', detail } }, '');
  load.mockRejectedValueOnce(new Error('offline'));
  dispose = installToolbarBootstrap(error, load);
  await Promise.resolve();
  expect(history.state).toEqual({ other: 1 });
  expect(error.hidden).toBe(false);
  expect(error.querySelector('[data-retry]')?.textContent).toBe('刷新并重试');
  expect(mount).not.toHaveBeenCalled();
  dispose();
  dispose = installToolbarBootstrap(error, load);
  expect(load).toHaveBeenCalledOnce();
});

it('retries the last failed request and lets the user dismiss a failure', async () => {
  mount.mockRejectedValueOnce(new Error('mount')).mockRejectedValueOnce(new Error('render'));
  click('button span');
  await Promise.resolve();
  await Promise.resolve();
  expect(error.hidden).toBe(false);
  click('[data-dismiss]');
  expect(error.hidden).toBe(true);
  requestOpenToolbar({ appId: 'second' });
  await Promise.resolve();
  expect(error.hidden).toBe(false);
  click('[data-retry]');
  expect(error.hidden).toBe(true);
  ready.resolve(controller);
  await ready.promise;
  expect(controller.openToolbar.mock.calls).toEqual([[{ appId: 'second' }]]);
});
