import { expect, it, vi } from 'vitest';
import { ToolbarRegistry, createIframeThemeMessage, readDomThemeSnapshot } from '../src/index';

it('registers all formats without evaluating loaders', () => {
  const registry = new ToolbarRegistry();
  const loader = vi.fn(async () => ({ default: () => null }));
  registry.register({ id: 'a', name: 'a', icon: 'layers', mountMode: 'react-component', loader });
  registry.register({ id: 'b', name: 'b', icon: 'layers', mountMode: 'iframe-sandbox', src: '/test' });
  registry.register({ id: 'c', name: 'c', icon: 'layers', mountMode: 'web-component', tagName: 'test-tool' });
  expect(registry.list().map(app => app.id)).toEqual(['a', 'b', 'c']);
  expect(registry.get('b')?.mountMode).toBe('iframe-sandbox');
  expect(loader).not.toHaveBeenCalled();
});

it('passes only display fields through the iframe bridge', () => {
  const theme = readDomThemeSnapshot();
  const extra = { ...theme, internal: 'private' };
  expect(createIframeThemeMessage(extra)).toEqual({ type: 'blog:theme-change', payload: theme });
});
