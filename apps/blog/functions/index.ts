/**
 * Alibaba Cloud ESA Edge Function Entry (`esa.jsonc` -> `"entry": "./apps/blog/functions/index.ts"`)
 *
 * Static-first routing rule:
 * - Only intercepts `/api/*` requests.
 * - All other paths pass through to static assets in `./apps/blog/dist` & `404Page`.
 *
 * Edge capabilities:
 * - GET/POST `/api/stats/:slug`  — Eventually-consistent article views & likes on ESA Edge KV
 * - POST     `/api/robot/token`  — Tiered short-lived HMAC token issuer (`telemetry-readonly` vs `motion-control`) with rate limit
 * - ALL      `/api/proxy/:name`  — CORS-managed edge proxy skeleton with env-hosted API keys
 * - GET      `/api/health`       — Edge runtime probe
 */

declare class EdgeKV {
  constructor(options: { namespace: string });
  get(key: string, options?: { type?: 'text' | 'json' }): Promise<string | Record<string, unknown> | null>;
  put(key: string, value: string): Promise<void>;
}

interface EsaEnv {
  ROBOT_SIGNING_SECRET?: string;
  ROBOT_CONTROL_PASSPHRASE?: string;
  ROBOT_WEBRTC_URL?: string;
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
}

interface StatRecord {
  views: number;
  likes: number;
  updatedAt: number;
}

const memoryStats = new Map<string, StatRecord>();
const rateWindows = new Map<string, { count: number; resetAt: number }>();

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function checkRateLimit(clientIp: string, limit = 20, windowMs = 60_000): boolean {
  const now = Date.now();
  const bucket = rateWindows.get(clientIp);
  if (!bucket || now > bucket.resetAt) {
    rateWindows.set(clientIp, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

function toBase64Url(input: ArrayBuffer | string): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

async function signShortToken(payload: Record<string, unknown>, secret: string): Promise<string> {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'XC-EDGE' }));
  const body = toBase64Url(JSON.stringify(payload));
  const data = `${header}.${body}`;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${toBase64Url(sig)}`;
}

async function readStat(slug: string): Promise<StatRecord> {
  if (typeof EdgeKV !== 'undefined') {
    try {
      const kv = new EdgeKV({ namespace: 'blog_stats' });
      const raw = await kv.get(`stat:${slug}`, { type: 'text' });
      if (typeof raw === 'string') return JSON.parse(raw) as StatRecord;
    } catch {
      // Fallback to in-memory record if KV namespace is not yet bound
    }
  }
  return memoryStats.get(slug) ?? { views: 0, likes: 0, updatedAt: Date.now() };
}

async function writeStat(slug: string, record: StatRecord): Promise<void> {
  memoryStats.set(slug, record);
  if (typeof EdgeKV !== 'undefined') {
    try {
      const kv = new EdgeKV({ namespace: 'blog_stats' });
      await kv.put(`stat:${slug}`, JSON.stringify(record));
    } catch {
      // Ignore unbound KV during early staging
    }
  }
}

async function handleStats(request: Request, slug: string): Promise<Response> {
  const safeSlug = slug.replace(/[^a-zA-Z0-9/_-]/g, '').slice(0, 120);
  if (!safeSlug) return jsonResponse({ error: 'invalid_slug' }, 400);

  const current = await readStat(safeSlug);
  if (request.method === 'GET') {
    return jsonResponse({ slug: safeSlug, ...current });
  }

  if (request.method === 'POST') {
    let action: 'view' | 'like' = 'view';
    try {
      const body = (await request.json()) as { action?: string };
      if (body?.action === 'like') action = 'like';
    } catch {
      // Empty POST defaults to incrementing views
    }
    const next: StatRecord = {
      views: current.views + (action === 'view' ? 1 : 0),
      likes: current.likes + (action === 'like' ? 1 : 0),
      updatedAt: Date.now(),
    };
    await writeStat(safeSlug, next);
    return jsonResponse({ slug: safeSlug, ...next });
  }

  return jsonResponse({ error: 'method_not_allowed' }, 405);
}

function isConfigured(value: string | undefined): value is string {
  return !!value?.trim() && value.trim() !== 'change-me-in-esa-console';
}

async function handleRobotToken(request: Request, env: EsaEnv): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405);
  }

  const secret = env.ROBOT_SIGNING_SECRET;
  if (!isConfigured(secret)) {
    return jsonResponse({ error: 'signing_unavailable', message: '机器人授权服务尚未配置。' }, 503);
  }

  const clientIp =
    request.headers.get('ali-cdn-real-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';

  if (!checkRateLimit(clientIp, 15, 60_000)) {
    return jsonResponse({ error: 'rate_limited', retryAfterSec: 60 }, 429, { 'retry-after': '60' });
  }

  let body: { tier?: string; passphrase?: string };
  try {
    body = (await request.json()) as { tier?: string; passphrase?: string };
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400);
  }

  const tier = body.tier === 'motion-control' ? 'motion-control' : 'telemetry-readonly';

  // Strict tier separation: motion-control requires configured passphrase; readonly never elevates
  if (tier === 'motion-control') {
    const expected = env.ROBOT_CONTROL_PASSPHRASE;
    if (!isConfigured(expected) || body.passphrase !== expected) {
      return jsonResponse(
        {
          error: 'control_auth_required',
          message: '运动控制权限需通过边缘环境变量口令校验；物理机器人仍保留本地急停与看门狗兜底。',
        },
        403,
      );
    }
  }

  const ttlMs = tier === 'motion-control' ? 5 * 60 * 1000 : 15 * 60 * 1000;
  const now = Date.now();
  const expiresAt = now + ttlMs;

  const token = await signShortToken(
    {
      sub: 'xc-robot-client',
      tier,
      scope: tier === 'motion-control' ? ['telemetry:read', 'webrtc:play', 'motion:cmd'] : ['telemetry:read', 'webrtc:play'],
      iat: Math.floor(now / 1000),
      exp: Math.floor(expiresAt / 1000),
    },
    secret,
  );

  return jsonResponse({
    tier,
    token,
    expiresAt,
    webrtcUrl: env.ROBOT_WEBRTC_URL,
    issuedBy: 'esa-edge',
  });
}

export default {
  async fetch(request: Request, env: EsaEnv = {}): Promise<Response | undefined> {
    const url = new URL(request.url);

    // Explicitly only handle `/api/*`; pass everything else through to static Pages assets & 404Page
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return undefined;
    }

    if (url.pathname === '/api/health') {
      return jsonResponse({
        ok: true,
        runtime: 'aliyun-esa-edge',
        timestamp: new Date().toISOString(),
      });
    }

    if (url.pathname.startsWith('/api/stats/')) {
      const slug = decodeURIComponent(url.pathname.slice('/api/stats/'.length));
      return handleStats(request, slug);
    }

    if (url.pathname === '/api/robot/token') {
      return handleRobotToken(request, env);
    }

    if (url.pathname.startsWith('/api/proxy/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'access-control-allow-origin': url.origin,
            'access-control-allow-methods': 'GET, POST, OPTIONS',
            'access-control-allow-headers': 'content-type, authorization',
          },
        });
      }
      return jsonResponse(
        {
          error: 'proxy_upstream_not_configured',
          message: '请在 ESA 环境变量配置上游 API Key 与白名单端点后启用 /api/proxy/*。',
        },
        501,
      );
    }

    return jsonResponse({ error: 'api_route_not_found' }, 404);
  },
};
