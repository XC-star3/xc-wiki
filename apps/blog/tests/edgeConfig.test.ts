// @vitest-environment node
import { expect, it } from 'vitest';
import edge from '../functions/index';

function request(tier: string) {
  return new Request('https://example.org/api/robot/token', {
    method: 'POST',
    body: JSON.stringify({ tier }),
  });
}

it.each([undefined, '', '   ', 'change-me-in-esa-console'])(
  'disables both tiers for an unconfigured signing key (case %#)',
  async key => {
    for (const tier of ['telemetry-readonly', 'motion-control']) {
      const response = await edge.fetch(request(tier), { ROBOT_SIGNING_SECRET: key });
      expect(response?.status).toBe(503);
      expect(await response?.json()).toEqual({ error: 'signing_unavailable', message: expect.any(String) });
    }
  },
);

it('keeps the health endpoint available without robot configuration', async () => {
  const response = await edge.fetch(new Request('https://example.org/api/health'));
  expect(response?.status).toBe(200);
  expect(await response?.json()).toMatchObject({ ok: true });
});
