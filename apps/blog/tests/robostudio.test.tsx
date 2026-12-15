import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { DEFAULT_THEME } from '@xc-wiki/toolbar-core';
import { XcRoboStudio, resolvePalette } from '@xc-robostudio/studio';
import RoboStudioAdapter from '../src/toolbar/adapters/robostudio/RoboStudioAdapter';
import { requestRobotToken } from '../src/toolbar/adapters/robostudio/robotAuth';

it('uses matching packaged releases with verified checksums and no sibling checkout', () => {
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  const vendor = new URL('../../../vendor/robostudio/', import.meta.url);
  const sums = readFileSync(new URL('SHA256SUMS', vendor), 'utf8').trim().split(/\r?\n/);
  const versions = new Set<string>();
  for (const name of ['core', 'studio']) {
    const spec = manifest.dependencies[`@xc-robostudio/${name}`];
    const file = spec.split('/').pop();
    expect(spec).toBe(`file:../../vendor/robostudio/${file}`);
    const version = file.match(/^xc-robostudio-(?:core|studio)-(\d+\.\d+\.\d+)\.tgz$/)?.[1];
    expect(version).toBeDefined();
    versions.add(version);
    const digest = createHash('sha256').update(readFileSync(new URL(file, vendor))).digest('hex');
    expect(sums).toContain(`${digest}  ${file}`);
  }
  expect(versions.size).toBe(1);
});

it('keeps the same provider and legacy layouts across theme changes in the released component', () => {
  const host = { theme: DEFAULT_THEME, expanded: false, onClose: vi.fn(), onToggleExpand: vi.fn() };
  const light = RoboStudioAdapter(host);
  const dark = RoboStudioAdapter({ ...host, expanded: true, theme: { ...DEFAULT_THEME, themeVariant: 'rigel' } });
  expect(light.type).toBe(XcRoboStudio);
  expect(light.props).toMatchObject({
    mode: 'embedded', runtime: 'web', initialTransport: 'mock', initialPreset: 'focus', colorScheme: 'light',
    presetIds: ['focus', 'quad', 'control-video', 'mcap-replay', 'diagnostics'],
    authProvider: { label: 'XC.WIKI 分级授权', requestToken: requestRobotToken },
  });
  expect(dark.props.colorScheme).toBe('dark');
  expect(resolvePalette(light.props.palette ?? 'auto', light.props.colorScheme)).toBe('klein');
  expect(resolvePalette(dark.props.palette ?? 'auto', dark.props.colorScheme)).toBe('cyber');
  expect(dark.props.authProvider).toBe(light.props.authProvider);
});
