import React, { useCallback, useEffect, useRef, useState } from 'react';
import { WhepClient } from '@xc-wiki/xc-core';
import { RefreshCw, Video, VideoOff } from 'lucide-react';
import { useStudio } from '../components/StudioContext';

interface VideoStatsSummary {
  fps: number | null;
  kbps: number | null;
  resolution: string;
  jitterMs: number | null;
}

const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 10000, 10000] as const;

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 1500): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };
    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };
    const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
      if (ev.candidate === null) {
        finish();
      }
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

export const VideoWhepPanel: React.FC = () => {
  const { activeProfile, memoryBearerToken, openSettings } = useStudio();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const sessionUrlRef = useRef<string | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  const connectionRevision = useRef(0);
  const manualStopRef = useRef(false);
  const unmountedRef = useRef(false);
  const prevBytesRef = useRef<{ bytes: number; tsMs: number } | null>(null);
  const tokenRef = useRef(memoryBearerToken);
  tokenRef.current = memoryBearerToken;

  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [detail, setDetail] = useState('未配置或未连接图传流');
  const [stats, setStats] = useState<VideoStatsSummary | null>(null);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const cleanupPeer = useCallback(async () => {
    clearReconnectTimer();
    prevBytesRef.current = null;
    setStats(null);
    const pc = pcRef.current;
    pcRef.current = null;
    if (pc) {
      try {
        pc.close();
      } catch {
        // Ignore close errors
      }
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    const sessionUrl = sessionUrlRef.current;
    sessionUrlRef.current = null;
    if (sessionUrl) {
      const client = new WhepClient();
      await client.deleteSession(sessionUrl, tokenRef.current);
    }
  }, [clearReconnectTimer]);

  const scheduleReconnectRef = useRef<(reason: string) => void>(() => {});

  const connectWhep = useCallback(async () => {
    const revision = ++connectionRevision.current;
    manualStopRef.current = false;
    await cleanupPeer();
    if (revision !== connectionRevision.current) return;

    const url = activeProfile.video.url.trim();
    if (!url) {
      setStatus('idle');
      setDetail('未配置图传地址（可在“设置 -> 遥测与图传”填写 MediaMTX WHEP URL）');
      return;
    }

    const protocol = WhepClient.resolveProtocol(activeProfile.video);
    if (protocol === 'RTSP_HTTP') {
      setStatus('error');
      setDetail('当前地址解析为 RTSP_HTTP，浏览器端请使用 MediaMTX WebRTC WHEP URL (/whep)。');
      return;
    }

    if (typeof RTCPeerConnection === 'undefined') {
      setStatus('error');
      setDetail('当前运行环境不支持 WebRTC RTCPeerConnection');
      return;
    }

    setStatus('connecting');
    setDetail(`正在协商 WHEP: ${url}`);

    try {
      const iceServers: RTCIceServer[] = activeProfile.video.iceServers.map((urls) => ({ urls }));
      const pc = new RTCPeerConnection({ iceServers });
      pcRef.current = pc;

      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addTransceiver('audio', { direction: 'recvonly' });

      pc.ontrack = (event) => {
        if (pcRef.current !== pc) return;
        const video = videoRef.current;
        if (!video) return;
        const stream = event.streams[0] ?? new MediaStream([event.track]);
        video.srcObject = stream;
        void video.play().catch(() => {});
      };

      pc.onconnectionstatechange = () => {
        if (pcRef.current !== pc) return;
        if (pc.connectionState === 'connected') {
          retryAttemptRef.current = 0;
          setStatus('connected');
          setDetail('WebRTC WHEP 已连接');
        } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          setStatus('error');
          scheduleReconnectRef.current(`WebRTC 连接状态: ${pc.connectionState}`);
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc, 1500);
      if (pcRef.current !== pc) return;

      const client = new WhepClient();
      const answer = await client.exchangeOffer(
        url,
        pc.localDescription?.sdp ?? offer.sdp ?? '',
        tokenRef.current,
      );
      if (pcRef.current !== pc) {
        if (answer.sessionUrl) {
          await client.deleteSession(answer.sessionUrl, tokenRef.current);
        }
        return;
      }

      sessionUrlRef.current = answer.sessionUrl;

      const linkIceServers: RTCIceServer[] =
        answer.iceServerConfigs.length > 0
          ? answer.iceServerConfigs.map((c) => ({
              urls: c.urls,
              ...(c.username ? { username: c.username } : {}),
              ...(c.credential ? { credential: c.credential } : {}),
            }))
          : answer.iceServers.map((urls) => ({ urls }));
      if (linkIceServers.length > 0 && typeof pc.setConfiguration === 'function') {
        try {
          pc.setConfiguration({ iceServers: [...iceServers, ...linkIceServers] });
        } catch {
          // Ignore browsers that disallow updating ICE servers mid-negotiation
        }
      }

      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      if (pcRef.current !== pc) return;
      retryAttemptRef.current = 0;
      setStatus('connected');
      setDetail(
        linkIceServers.length > 0
          ? `WHEP 已连接 (Link ICE: ${linkIceServers.length})`
          : 'WHEP 已连接',
      );
    } catch (err) {
      if (revision !== connectionRevision.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setStatus('error');
      scheduleReconnectRef.current(msg);
    }
  }, [activeProfile.video, cleanupPeer]);

  scheduleReconnectRef.current = (reason: string) => {
    if (manualStopRef.current || unmountedRef.current || !activeProfile.video.url.trim()) {
      setDetail(reason);
      return;
    }
    const attempt = retryAttemptRef.current;
    if (attempt >= RECONNECT_DELAYS_MS.length) {
      setDetail(`${reason}（已达最大重连次数，请手动重连）`);
      return;
    }
    const delayMs = RECONNECT_DELAYS_MS[attempt]!;
    retryAttemptRef.current = attempt + 1;
    setDetail(`${reason}（${(delayMs / 1000).toFixed(1)}s 后第 ${attempt + 1} 次重连）`);
    clearReconnectTimer();
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!manualStopRef.current && !unmountedRef.current) {
        void connectWhep();
      }
    }, delayMs);
  };

  useEffect(() => {
    unmountedRef.current = false;
    retryAttemptRef.current = 0;
    void connectWhep();
    return () => {
      ++connectionRevision.current;
      unmountedRef.current = true;
      void cleanupPeer();
    };
  }, [connectWhep, cleanupPeer]);

  useEffect(() => {
    if (status !== 'connected') return;
    const pollStats = async () => {
      const pc = pcRef.current;
      if (!pc) return;
      try {
        const report = await pc.getStats();
        if (pcRef.current !== pc) return;
        report.forEach((entry) => {
          const rec = entry as unknown as Record<string, unknown>;
          if (rec.type === 'inbound-rtp' && rec.kind === 'video') {
            const bytes = typeof rec.bytesReceived === 'number' ? rec.bytesReceived : null;
            const tsMs = typeof rec.timestamp === 'number' ? rec.timestamp : Date.now();
            let kbps: number | null = null;
            if (bytes !== null && prevBytesRef.current) {
              const dtSec = (tsMs - prevBytesRef.current.tsMs) / 1000;
              const dBytes = bytes - prevBytesRef.current.bytes;
              if (dtSec > 0 && dBytes >= 0) {
                kbps = Math.round((dBytes * 8) / dtSec / 1000);
              }
            }
            if (bytes !== null) {
              prevBytesRef.current = { bytes, tsMs };
            }
            const fps =
              typeof rec.framesPerSecond === 'number' ? Math.round(rec.framesPerSecond) : null;
            const w = typeof rec.frameWidth === 'number' ? rec.frameWidth : 0;
            const h = typeof rec.frameHeight === 'number' ? rec.frameHeight : 0;
            const jitterMs =
              typeof rec.jitter === 'number' ? Number((rec.jitter * 1000).toFixed(1)) : null;
            setStats({
              fps,
              kbps,
              resolution: w > 0 && h > 0 ? `${w}x${h}` : '',
              jitterMs,
            });
          }
        });
      } catch {
        // Ignore transient getStats failures
      }
    };
    const timer = window.setInterval(() => {
      void pollStats();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  return (
    <div className="xc-panel-root">
      <div className="xc-panel-header">
        <div className="xc-panel-title-group">
          <p className="xc-eyebrow">VIDEO (WHEP)</p>
          <strong>WebRTC 图传</strong>
        </div>
        <div className="xc-panel-header__actions">
          {status === 'connected' && stats ? (
            <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-muted)' }}>
              {[
                stats.resolution,
                stats.fps !== null ? `${stats.fps}fps` : '',
                stats.kbps !== null ? `${stats.kbps}kbps` : '',
                stats.jitterMs !== null ? `J:${stats.jitterMs}ms` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          ) : null}
          <button
            type="button"
            className="xc-btn xc-btn--outline xc-btn--compact"
            onClick={() => {
              retryAttemptRef.current = 0;
              void connectWhep();
            }}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>重连</span>
          </button>
          <button
            type="button"
            className="xc-btn xc-btn--outline xc-btn--compact"
            onClick={() => {
              ++connectionRevision.current;
              manualStopRef.current = true;
              retryAttemptRef.current = 0;
              void cleanupPeer();
              setStatus('idle');
              setDetail('图传已断开');
            }}
          >
            <VideoOff size={12} aria-hidden="true" />
            <span>断开</span>
          </button>
        </div>
      </div>

      <div className="xc-panel-body" style={{ padding: '6px' }}>
        <div className="xc-video-stage">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{ display: status === 'connected' ? 'block' : 'none' }}
          />
          {status !== 'connected' ? (
            <div className="xc-video-empty">
              <div className="xc-video-standby">
                {status === 'connecting' ? 'NEGOTIATING WHEP' : 'SIGNAL STANDBY'}
              </div>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '6px' }}>
                <Video size={22} aria-hidden="true" style={{ color: '#60A5FA' }} />
              </div>
              <p style={{ margin: '0 0 6px', fontWeight: 600, color: '#E2E8F0' }}>
                {status === 'connecting' ? '正在建立 WHEP 会话...' : '暂无活动视频流'}
              </p>
              <p style={{ margin: '0 0 10px', fontSize: '11px' }}>{detail}</p>
              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                onClick={openSettings}
              >
                配置 WHEP 地址与内存 Bearer Token
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};
