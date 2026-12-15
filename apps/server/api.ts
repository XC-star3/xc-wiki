import { createServer, type IncomingMessage } from 'node:http';
import { handleRobotToken, type RobotConfig } from './robot.ts';
import type { openStats } from './stats.ts';
import { jsonResponse } from './response.ts';

type Stats = ReturnType<typeof openStats>;

async function route(req: IncomingMessage, stats: Stats, env: RobotConfig, behindCaddy: boolean) {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/health' && req.method === 'GET') {
    stats.db.prepare('SELECT 1 FROM stats LIMIT 1').get();
    return jsonResponse({ ok: true, runtime: 'node-sqlite', timestamp: new Date().toISOString() });
  }
  if (!path.startsWith('/stats/') && path !== '/robot/token') {
    return jsonResponse({ error: 'not_found' }, 404);
  }
  if (req.method !== 'POST' && !(req.method === 'GET' && path.startsWith('/stats/'))) {
    return jsonResponse({ error: 'method_not_allowed' }, 405);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > 16384) {
      req.resume();
      return jsonResponse({ error: 'payload_too_large' }, 413);
    }
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  if (path === '/robot/token') {
    // Only the internal Compose network can reach this listener in production.
    const forwarded = behindCaddy && req.headers['x-real-ip'];
    const client = typeof forwarded === 'string' ? forwarded : req.socket.remoteAddress ?? 'unknown';
    return handleRobotToken(new Request('http://localhost/robot/token', { method: 'POST', body }), env, client);
  }

  let slug: string;
  try {
    slug = decodeURIComponent(path.slice('/stats/'.length));
  } catch {
    return jsonResponse({ error: 'invalid_slug' }, 400);
  }
  if (!/^[a-zA-Z0-9_/-]{1,120}$/.test(slug) || slug.split('/').some(part => !part)) {
    return jsonResponse({ error: 'invalid_slug' }, 400);
  }
  if (req.method === 'GET') return jsonResponse(stats.read(slug));
  let action: unknown;
  try {
    action = body ? JSON.parse(body)?.action : 'view';
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400);
  }
  if (action !== 'like' && action !== 'view') return jsonResponse({ error: 'invalid_action' }, 400);
  return jsonResponse(stats.increment(slug, action));
}

export function createApi(stats: Stats, env: RobotConfig, behindCaddy = false) {
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    try {
      const result = await route(req, stats, env, behindCaddy);
      const body = await result.text();
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(body);
    } catch (error) {
      console.error('API request failed', error instanceof Error ? error.name : 'unknown');
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end('{"error":"internal_error"}');
    }
  });
}
