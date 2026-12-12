import React, { useState } from 'react';
import { Disc, Pause, Play, Square, Upload } from 'lucide-react';
import { useReplay, useStudio } from '../components/StudioContext';

const PLAYBACK_RATES = [0.25, 0.5, 1, 2, 4];

function formatRelativeSec(currentNs: bigint, startNs: bigint): string {
  const diffMs = Number((currentNs - startNs) / 1_000_000n);
  return `${(Math.max(0, diffMs) / 1000).toFixed(2)}s`;
}

export const McapReplayPanel: React.FC = () => {
  const replayState = useReplay();
  const {
    loadMcapSource,
    loadSampleMcap,
    replayPlay,
    replayPause,
    replaySeekNs,
    replaySetRate,
    replayStop,
  } = useStudio();

  const [ossUrl, setOssUrl] = useState('');

  const durationNs =
    replayState.endTimeNs > replayState.startTimeNs
      ? replayState.endTimeNs - replayState.startTimeNs
      : 0n;
  const elapsedNs =
    replayState.currentTimeNs > replayState.startTimeNs
      ? replayState.currentTimeNs - replayState.startTimeNs
      : 0n;
  const sliderMax = durationNs > 0n ? Number(durationNs / 1_000_000n) : 1000;
  const sliderVal = durationNs > 0n ? Math.min(sliderMax, Number(elapsedNs / 1_000_000n)) : 0;

  return (
    <div className="xc-panel-root">
      <div className="xc-panel-header">
        <div className="xc-panel-title-group">
          <p className="xc-eyebrow">MCAP REPLAY</p>
          <strong>本地 / OSS HTTP Range 回放</strong>
        </div>
        <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-muted)' }}>
          {replayState.active
            ? `${replayState.messageCount} msgs / ${(replayState.bytesFetched / 1024).toFixed(1)} KiB`
            : 'IDLE'}
        </span>
      </div>

      <div className="xc-panel-body">
        {replayState.active ? (
          <div className="xc-notice" role="status">
            <span>
              控制已锁定（MCAP 回放中）：当前仅允许时间轴浏览、倍速与 3D/遥测观察。
            </span>
          </div>
        ) : null}

        {replayState.error ? (
          <div className="xc-notice xc-notice--danger" role="alert">
            <span>{replayState.error}</span>
          </div>
        ) : null}

        <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
            <p className="xc-eyebrow">SOURCE SELECTION</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
              <label className="xc-btn xc-btn--outline xc-btn--compact">
                <Upload size={12} aria-hidden="true" />
                <span>选择本地 .mcap</span>
                <input
                  type="file"
                  accept=".mcap"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      void loadMcapSource({ kind: 'file', file });
                    }
                    e.target.value = '';
                  }}
                />
              </label>

              <button
                type="button"
                className="xc-btn xc-btn--primary xc-btn--compact"
                disabled={replayState.loading}
                onClick={() => void loadSampleMcap()}
              >
                <Disc size={12} aria-hidden="true" />
                <span>{replayState.loading ? '加载中...' : '加载内置示例 MCAP'}</span>
              </button>
            </div>
          </div>

          <form
            style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'flex-end' }}
            onSubmit={(e) => {
              e.preventDefault();
              if (ossUrl.trim()) {
                void loadMcapSource({ kind: 'oss-url', url: ossUrl.trim() });
              }
            }}
          >
            <label className="xc-field" style={{ flex: '1 1 220px' }}>
              <span className="xc-field__label">阿里云 OSS / HTTPS MCAP URL</span>
              <input
                type="url"
                className="xc-input"
                placeholder="https://bucket.oss-cn-shenzhen.aliyuncs.com/logs/run-01.mcap"
                value={ossUrl}
                onChange={(e) => setOssUrl(e.target.value)}
              />
            </label>
            <button type="submit" className="xc-btn xc-btn--outline xc-btn--compact" disabled={!ossUrl.trim()}>
              加载 URL
            </button>
          </form>
        </div>

        <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <p className="xc-eyebrow">TIMELINE CONTROLS</p>
            <span className="xc-mono" style={{ fontSize: '11px' }}>
              {formatRelativeSec(replayState.currentTimeNs, replayState.startTimeNs)} /{' '}
              {formatRelativeSec(replayState.endTimeNs, replayState.startTimeNs)}
            </span>
          </div>

          <input
            type="range"
            className="xc-range"
            aria-label="MCAP 回放时间轴"
            min={0}
            max={sliderMax}
            value={sliderVal}
            disabled={replayState.loading || !replayState.active || durationNs === 0n}
            onChange={(e) => {
              const ms = BigInt(Math.max(0, Math.round(Number(e.target.value))));
              replaySeekNs(replayState.startTimeNs + ms * 1_000_000n);
            }}
          />

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
              <button
                type="button"
                className="xc-btn xc-btn--primary xc-btn--compact"
                disabled={replayState.loading || !replayState.active}
                onClick={replayState.playing ? replayPause : replayPlay}
              >
                {replayState.playing ? (
                  <>
                    <Pause size={12} aria-hidden="true" />
                    <span>暂停</span>
                  </>
                ) : (
                  <>
                    <Play size={12} aria-hidden="true" />
                    <span>播放</span>
                  </>
                )}
              </button>

              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                disabled={!replayState.active}
                onClick={replayStop}
              >
                <Square size={12} aria-hidden="true" />
                <span>停止回放</span>
              </button>
            </div>

            <div className="xc-segment" role="group" aria-label="回放倍速">
              {PLAYBACK_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className="xc-segment__btn"
                  aria-pressed={replayState.rate === rate ? 'true' : 'false'}
                  disabled={replayState.loading || !replayState.active}
                  onClick={() => replaySetRate(rate)}
                >
                  {rate}x
                </button>
              ))}
            </div>
          </div>

          {replayState.topics.length > 0 ? (
            <p className="xc-mono" style={{ margin: 0, fontSize: '10px', color: 'var(--xc-muted)' }}>
              Topics ({replayState.topics.length}): {replayState.topics.join(', ')}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
};
