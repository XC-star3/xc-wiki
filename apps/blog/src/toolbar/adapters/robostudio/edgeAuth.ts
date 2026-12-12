import type { RobotAccessTier, RobotTokenGrant } from '@xc-wiki/xc-workbench';

export async function requestRobotToken(
  tier: RobotAccessTier,
  passphrase?: string,
  endpoint = '/api/robot/token',
): Promise<RobotTokenGrant> {
  const failure = (error: string): RobotTokenGrant => ({
    tier, token: '', expiresAt: 0, issuedBy: 'ESA 边缘签发', error,
  });
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier, passphrase }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<RobotTokenGrant> & {
      error?: string;
      message?: string;
    };

    if (!res.ok) {
      const detail = data?.message || data?.error;
      return failure(typeof detail === 'string' && detail ? detail : `边缘鉴权失败 (HTTP ${res.status})`);
    }
    if (data?.tier !== tier || typeof data.token !== 'string' || !data.token.trim() ||
        typeof data.expiresAt !== 'number' || !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) {
      return failure('边缘鉴权未返回有效授权');
    }
    return {
      tier,
      token: data.token,
      expiresAt: data.expiresAt,
      issuedBy: 'ESA 边缘签发',
      webrtcUrl: typeof data.webrtcUrl === 'string' ? data.webrtcUrl : undefined,
    };
  } catch {
    return failure('无法连接边缘鉴权服务，仍可使用本地仿真');
  }
}
