import { jsonResponse } from './response.ts';

export interface RobotConfig {
  ROBOT_SIGNING_SECRET?: string;
  ROBOT_CONTROL_PASSPHRASE?: string;
  ROBOT_WEBRTC_URL?: string;
}

const rateWindows = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(clientIp: string, limit = 20, windowMs = 60_000): boolean {
  const now = Date.now();
  const bucket = rateWindows.get(clientIp);
  if (!bucket || now > bucket.resetAt) {
    if (rateWindows.size >= 4096) {
      for (const [ip, entry] of rateWindows) {
        if (now > entry.resetAt) rateWindows.delete(ip);
      }
      if (rateWindows.size >= 4096) return false;
    }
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

function isConfigured(value: string | undefined): value is string {
  return !!value?.trim() && !value.trim().startsWith('change-me');
}

export async function handleRobotToken(request: Request, env: RobotConfig, clientIp: string): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405);
  }

  const secret = env.ROBOT_SIGNING_SECRET;
  if (!isConfigured(secret)) {
    return jsonResponse({ error: 'signing_unavailable', message: '机器人授权服务尚未配置。' }, 503);
  }

  if (!checkRateLimit(clientIp, 15, 60_000)) {
    return jsonResponse({ error: 'rate_limited', retryAfterSec: 60 }, 429, { 'retry-after': '60' });
  }

  let body: { tier?: string; passphrase?: string };
  try {
    body = (await request.json()) as { tier?: string; passphrase?: string };
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400);
  }

  if (body?.tier !== 'telemetry-readonly' && body?.tier !== 'motion-control') {
    return jsonResponse({ error: 'invalid_tier' }, 400);
  }
  const tier = body.tier;

  // Strict tier separation: motion-control requires configured passphrase; readonly never elevates
  if (tier === 'motion-control') {
    const expected = env.ROBOT_CONTROL_PASSPHRASE;
    if (!isConfigured(expected) || body.passphrase !== expected) {
      return jsonResponse(
        {
          error: 'control_auth_required',
          message: '运动控制授权失败，请检查服务端配置和口令。',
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
    webrtcUrl: env.ROBOT_WEBRTC_URL || undefined,
    issuedBy: 'xc-wiki',
  });
}
