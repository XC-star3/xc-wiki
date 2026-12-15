import { afterEach, expect, it, vi } from 'vitest';
import { requestRobotToken } from '../src/toolbar/adapters/robostudio/robotAuth';

afterEach(() => { vi.unstubAllGlobals(); });

const tier = 'telemetry-readonly';

it('accepts the requested tier with a valid expiry', async () => {
  const grant = { tier, token: 'test-only', expiresAt: Date.now() + 60_000 };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(grant)));
  expect(await requestRobotToken(tier)).toMatchObject(grant);
  expect(fetch).toHaveBeenCalledWith('/robot/token', expect.objectContaining({ method: 'POST' }));
});

it.each([401, 403, 429, 503])('reports HTTP %i without creating a simulated grant', async status => {
  vi.stubGlobal('fetch', async () => Response.json({ message: '请求失败' }, { status }));
  expect(await requestRobotToken(tier)).toMatchObject({ token: '', expiresAt: 0, error: '请求失败' });
});

it('rejects offline, malformed, mismatched and expired responses', async () => {
  const grant = { tier, token: 'test-only', expiresAt: Date.now() + 60_000 };
  vi.stubGlobal('fetch', vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response('<html>'))
    .mockResolvedValueOnce(Response.json({ ...grant, tier: 'motion-control' }))
    .mockResolvedValueOnce(Response.json({ ...grant, expiresAt: 1 })));
  for (let i = 0; i < 4; i++) {
    expect(await requestRobotToken(tier)).toMatchObject({ token: '', expiresAt: 0, error: expect.any(String) });
  }
});
