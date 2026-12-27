// Run only against a disposable local Compose stack. Writes test counters.
import assert from 'node:assert/strict';

const base = 'http://127.0.0.1:8080';
async function check(path, expected, options) {
  const res = await fetch(base + path, { redirect: 'manual', ...options });
  assert.equal(res.status, expected, path);
  return res;
}

const home = await (await check('/', 200)).text();
assert.match(home, /XC.WIKI/);
assert.match(home, /https:\/\/beian\.miit\.gov\.cn\//);
assert.match(home, /琼ICP备2026017847号-1/);
const asset = home.match(/\/_astro\/[^"' ]+?\.[\w-]{8,}\.css/)?.[0];
assert.ok(asset);
const css = await check(asset, 200, { headers: { 'accept-encoding': 'gzip' } });
assert.match(css.headers.get('cache-control') ?? '', /immutable/);
assert.equal(css.headers.get('content-encoding'), 'gzip');
await check('/pagefind/pagefind.js', 200);
await check('/rss.xml', 200);
await check('/sitemap-index.xml', 200);
await check('/notes/', 200);
const missing = await (await check('/missing-page/', 404)).text();
assert.match(missing, /404/);
for (const path of ['/health', '/api/health', '/api/stats/test', '/api/robot/token', '/api/proxy/test']) {
  await check(path, 404);
}
const stat = '/stats/ci-smoke';
const before = await (await check(stat, 200)).json();
const view = await (await check(stat, 200, { method: 'POST' })).json();
assert.equal(view.views, before.views + 1);
const like = await (await check(stat, 200, { method: 'POST', body: '{"action":"like"}' })).json();
assert.equal(like.likes, before.likes + 1);
const grant = await check('/robot/token', 503, { method: 'POST', body: '{"tier":"telemetry-readonly"}' });
assert.equal((await grant.json()).error, 'signing_unavailable');
console.log('Static pages, custom 404, compression, cache policy, stats and unconfigured grants passed.');
