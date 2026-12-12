import type { VideoConfig, VideoProtocol } from '../contracts.js';

export interface WhepIceServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

export interface WhepAnswer {
  sdp: string;
  sessionUrl: string | null;
  iceServers: string[];
  iceServerConfigs: WhepIceServerConfig[];
}

export interface WhepClientOptions {
  fetchFn?: typeof fetch;
}

const ICE_LINK_ENTRY_REGEX = /<((?:stuns?|turns?):[^>]+)>([^,]*)/gi;
const REL_ICE_SERVER_REGEX = /;\s*rel="?ice-server"?(?=\s*;|\s*$)/i;
const USERNAME_PARAM_REGEX = /;\s*username=(?:"([^"]*)"|([^;\s,]+))/i;
const CREDENTIAL_PARAM_REGEX = /;\s*credential=(?:"([^"]*)"|([^;\s,]+))/i;

/**
 * Pure-browser RFC WHEP (WebRTC-HTTP Egress Protocol) signaling client compatible with MediaMTX.
 * Bearer tokens remain in memory only and are never persisted or included in errors/logs.
 */
export class WhepClient {
  private readonly fetchFn: typeof fetch;

  constructor(options: WhepClientOptions = {}) {
    this.fetchFn =
      options.fetchFn ??
      ((input, init) => {
        if (typeof fetch === 'undefined') {
          throw new Error('fetch is not available in this environment');
        }
        return fetch(input, init);
      });
  }

  static resolveProtocol(config: VideoConfig): VideoProtocol {
    if (config.protocol !== 'AUTO') return config.protocol;
    const trimmed = config.url.trim();
    if (/^rtsp:/i.test(trimmed)) return 'RTSP_HTTP';
    try {
      const uri = new URL(trimmed);
      const path = uri.pathname.toLowerCase();
      const query = uri.search.toLowerCase();
      if (path.endsWith('/whep') || path.includes('/whep/') || query.includes('whep')) {
        return 'WEBRTC_WHEP';
      }
      return 'RTSP_HTTP';
    } catch {
      return 'RTSP_HTTP';
    }
  }

  static parseIceServerConfigs(headers: string | string[] | null | undefined): WhepIceServerConfig[] {
    if (!headers) return [];
    const list = Array.isArray(headers) ? headers : [headers];
    const seen = new Map<string, WhepIceServerConfig>();
    for (const header of list) {
      ICE_LINK_ENTRY_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = ICE_LINK_ENTRY_REGEX.exec(header)) !== null) {
        const uri = match[1]?.trim();
        const params = match[2] ?? '';
        if (!uri || !REL_ICE_SERVER_REGEX.test(params)) continue;
        const userMatch = USERNAME_PARAM_REGEX.exec(params);
        const credMatch = CREDENTIAL_PARAM_REGEX.exec(params);
        const username = (userMatch?.[1] ?? userMatch?.[2])?.trim();
        const credential = (credMatch?.[1] ?? credMatch?.[2])?.trim();
        const cfg: WhepIceServerConfig = {
          urls: uri,
          ...(username ? { username } : {}),
          ...(credential ? { credential } : {}),
        };
        const key = `${uri}|${username ?? ''}|${credential ?? ''}`;
        if (!seen.has(key)) {
          seen.set(key, cfg);
        }
      }
    }
    return Array.from(seen.values());
  }

  static parseIceLinkHeaders(headers: string | string[] | null | undefined): string[] {
    const out = new Set<string>();
    for (const cfg of WhepClient.parseIceServerConfigs(headers)) {
      out.add(cfg.urls);
    }
    return Array.from(out);
  }

  async exchangeOffer(
    whepUrl: string,
    offerSdp: string,
    bearerToken = '',
  ): Promise<WhepAnswer> {
    const trimmedUrl = whepUrl.trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmedUrl);
    } catch {
      throw new Error('WHEP 地址无效');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('WHEP 地址必须使用 http:// 或 https://');
    }
    if (!offerSdp || offerSdp.trim().length === 0) {
      throw new Error('SDP Offer 不能为空');
    }

    const headers: Record<string, string> = {
      Accept: 'application/sdp',
      'Content-Type': 'application/sdp',
    };
    if (bearerToken.trim().length > 0) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }

    const res = await this.fetchFn(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: offerSdp,
    });

    if (!res.ok) {
      throw new Error(`WHEP 信令失败 (HTTP ${res.status})`);
    }

    const answerSdp = await res.text();
    if (!answerSdp || answerSdp.trim().length === 0) {
      throw new Error('WHEP 返回空 SDP Answer');
    }

    const location = res.headers.get('location')?.trim();
    let sessionUrl: string | null = null;
    if (location && location.length > 0) {
      try {
        sessionUrl = new URL(location, parsedUrl).toString();
      } catch {
        sessionUrl = null;
      }
    }

    const linkHeader = res.headers.get('link');
    const iceServerConfigs = WhepClient.parseIceServerConfigs(linkHeader);
    const iceServers = Array.from(new Set(iceServerConfigs.map((c) => c.urls)));

    return {
      sdp: answerSdp,
      sessionUrl,
      iceServers,
      iceServerConfigs,
    };
  }

  async deleteSession(sessionUrl: string, bearerToken = ''): Promise<void> {
    if (!sessionUrl || sessionUrl.trim().length === 0) return;
    let parsed: URL;
    try {
      parsed = new URL(sessionUrl);
    } catch {
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

    const headers: Record<string, string> = {};
    if (bearerToken.trim().length > 0) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }

    try {
      await this.fetchFn(parsed.toString(), {
        method: 'DELETE',
        headers,
      });
    } catch {
      // Best-effort cleanup per WHEP RFC
    }
  }
}
