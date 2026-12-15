import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from '../api.ts';
import { openStats } from '../stats.ts';
import { dailyBackup } from '../backup.ts';
import type { RobotConfig } from '../robot.ts';

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'xc-wiki-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function start(t: TestContext, env: RobotConfig = {}, path = ':memory:') {
  const stats = openStats(path);
  const server = createApi(stats, env);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const { port } = addr;
  async function stop() {
    if (!server.listening) return;
    server.close();
    await once(server, 'close');
    stats.db.close();
  }
  t.after(stop);
  function request(path: string, init?: RequestInit) {
    return fetch(`http://127.0.0.1:${port}${path}`, init);
  }
  return { request, stop };
}

test('health checks SQLite and removed routes have no aliases', async t => {
  const { request } = await start(t);
  assert.equal((await (await request('/health')).json()).runtime, 'node-sqlite');
  for (const path of ['/api/health', '/api/robot/token', '/api/stats/test', '/api/proxy/test', '/proxy/test']) {
    assert.equal((await request(path)).status, 404);
  }
});

test('views and likes increment atomically and survive closing and reopening SQLite', async t => {
  const file = join(temp(t), 'stats.sqlite');
  const slug = '/stats/notes%2Ftest_1';
  const { request, stop } = await start(t, {}, file);
  assert.equal((await (await request(slug)).json()).views, 0);
  await Promise.all(Array.from({ length: 40 }, async (_, i) => {
    const response = await request(slug, { method: 'POST', body: i % 4 ? '' : '{"action":"like"}' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    await response.json();
  }));
  await stop();
  const again = await start(t, {}, file);
  const { views, likes, slug: key } = await (await again.request(slug)).json();
  await again.stop();
  assert.deepEqual([views, likes, key], [30, 10, 'notes/test_1']);
});

test('invalid stats requests do not create views', async t => {
  const { request } = await start(t);
  for (const path of ['/stats/', '/stats/%', '/stats/%20', '/stats/' + 'a'.repeat(121)]) {
    assert.equal((await request(path)).status, 400);
  }
  const path = '/stats/test';
  for (const body of ['{', '{"action":"other"}']) {
    assert.equal((await request(path, { method: 'POST', body })).status, 400);
  }
  assert.equal((await request(path, { method: 'POST', body: 'x'.repeat(17000) })).status, 413);
  assert.equal((await request(path, { method: 'DELETE' })).status, 405);
  assert.equal((await (await request(path)).json()).views, 0);
});

test('unconfigured signing stays unavailable for both tiers', async t => {
  for (const key of [undefined, '', '   ', 'change-me']) {
    const { request } = await start(t, { ROBOT_SIGNING_SECRET: key });
    for (const tier of ['telemetry-readonly', 'motion-control']) {
      const response = await request('/robot/token', { method: 'POST', body: JSON.stringify({ tier }) });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'signing_unavailable');
    }
  }
});

test('configured service keeps tier separation, expiry and the per-client request limit', async t => {
  const { request } = await start(t, {
    ROBOT_SIGNING_SECRET: crypto.randomUUID(), ROBOT_CONTROL_PASSPHRASE: 'unit-test-only',
  });
  const issue = (body: string) => request('/robot/token', { method: 'POST', body });
  assert.equal((await request('/robot/token')).status, 405);
  assert.equal((await issue('{')).status, 400);
  assert.equal((await issue('null')).status, 400);
  assert.equal((await issue('{"tier":"motion-control"}')).status, 403);
  for (const [tier, minutes] of [['telemetry-readonly', 15], ['motion-control', 5]] as const) {
    const before = Date.now();
    const response = await issue(JSON.stringify({ tier, passphrase: 'unit-test-only' }));
    assert.equal(response.status, 200);
    const grant = await response.json();
    assert.equal(grant.tier, tier);
    assert.equal(grant.issuedBy, 'xc-wiki');
    assert.ok(grant.expiresAt >= before + minutes * 60000 && grant.expiresAt <= Date.now() + minutes * 60000);
    assert.ok(grant.token);
  }
  for (let i = 5; i < 15; i++) assert.equal((await issue('{}')).status, 400);
  assert.equal((await issue('{}')).status, 429);
});

test('daily snapshots rotate, manual backups survive and offline restore is reversible', async t => {
  const dir = temp(t);
  const dest = join(dir, 'backups');
  const file = join(dir, 'stats.sqlite');
  const stats = openStats(file);
  const cli = (...args: string[]) => execFileSync(process.execPath,
    [fileURLToPath(new URL('../maintenance.ts', import.meta.url)), ...args],
    { env: { ...process.env, DATA_DIR: dir, BACKUP_DIR: dest } });
  try {
    stats.increment('test', 'view');
    for (let day = 1; day <= 9; day++) await dailyBackup(stats.db, dest, Date.UTC(2026, 0, day));
    stats.increment('test', 'like');
    await dailyBackup(stats.db, dest, Date.UTC(2026, 0, 9));
    cli('backup');
  } finally {
    stats.db.close();
  }
  const files = readdirSync(dest);
  assert.equal(files.filter(f => f.startsWith('daily-')).length, 7);
  assert.ok(!files.includes('daily-2026-01-02.sqlite'));
  const manual = files.find(f => f.startsWith('manual-'))!;
  cli('restore', 'daily-2026-01-09.sqlite');
  const restored = openStats(file);
  assert.equal(restored.read('test').likes, 0);
  assert.equal(restored.read('test').views, 1);
  restored.db.close();
  cli('restore', manual);
  const latest = openStats(file);
  assert.equal(latest.read('test').likes, 1);
  latest.db.close();
});
