import React, { useState } from 'react';
import { RotateCcw, Satellite } from 'lucide-react';
import { XcDrawer } from '../components/XcDrawer';
import { useTelemetry } from '../components/TelemetryStore';
import { useStudio } from '../components/StudioContext';

export interface RtkDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const RtkDrawer: React.FC<RtkDrawerProps> = ({ open, onClose }) => {
  const { activeProfile, profileStore, updateProfileStore, resetEnuOrigin } = useStudio();
  const telemetry = useTelemetry();
  const [thresholdInput, setThresholdInput] = useState(
    String(activeProfile.workbench.rtkAccuracyThresholdM),
  );
  const [savedNotice, setSavedNotice] = useState('');

  const rtk = telemetry.rtk;

  const applyThreshold = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(thresholdInput);
    if (!Number.isFinite(num) || num < 0.01 || num > 100) return;

    const nextProfiles = profileStore.profiles.map((p) =>
      p.id === activeProfile.id
        ? {
            ...p,
            workbench: {
              ...p.workbench,
              rtkAccuracyThresholdM: num,
            },
          }
        : p,
    );
    updateProfileStore({
      ...profileStore,
      profiles: nextProfiles,
    });
    setSavedNotice(`已更新 RTK 精度阈值为 ${num.toFixed(2)}m`);
  };

  return (
    <XcDrawer
      open={open}
      side="right"
      title="RTK GNSS 与局部 ENU 原点"
      eyebrow="RTK / GEODESY"
      widthCss="min(26rem, 90dvw, 100dvw - 24px)"
      onClose={onClose}
    >
      <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div className="xc-card">
          <p className="xc-eyebrow" style={{ marginBottom: '8px' }}>
            LIVE RTK SNAPSHOT
          </p>
          <div className="xc-kv-grid">
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">解算等级</span>
              <span className="xc-kv-item__value">{rtk ? rtk.fixLabel : 'NO FIX'}</span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">水平精度</span>
              <span className="xc-kv-item__value">
                {rtk?.horizontalAccuracyM != null ? `${rtk.horizontalAccuracyM.toFixed(3)} m` : '--'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">WGS-84 坐标</span>
              <span className="xc-kv-item__value">
                {rtk ? `${rtk.latitude.toFixed(6)}, ${rtk.longitude.toFixed(6)}` : '--'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">局部 ENU (m)</span>
              <span className="xc-kv-item__value">
                {rtk ? `${rtk.enuX.toFixed(3)}, ${rtk.enuY.toFixed(3)}, ${rtk.enuZ.toFixed(3)}` : '--'}
              </span>
            </div>
          </div>
        </div>

        <form className="xc-card" onSubmit={applyThreshold} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <p className="xc-eyebrow">ACCURACY THRESHOLD</p>
          <label className="xc-field">
            <span className="xc-field__label">RTK 精度告警阈值 (m, 0.01 - 100)</span>
            <input
              type="number"
              className="xc-input"
              min={0.01}
              max={100}
              step={0.01}
              required
              value={thresholdInput}
              onChange={(e) => {
                setThresholdInput(e.target.value);
                setSavedNotice('');
              }}
            />
          </label>
          <button type="submit" className="xc-btn xc-btn--primary">
            <Satellite size={15} aria-hidden="true" />
            <span>应用精度阈值</span>
          </button>
          {savedNotice ? (
            <p role="status" style={{ margin: 0, fontSize: '12px', color: 'var(--xc-muted)' }}>
              {savedNotice}
            </p>
          ) : null}
        </form>

        <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <p className="xc-eyebrow">ENU ORIGIN RESET</p>
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--xc-muted)' }}>
            清空当前本地 ENU 锚点与 RTK 轨迹，下一次收到有效 NavSatFix 时重新锚定在局部 (0, 0, 0)。
          </p>
          <button
            type="button"
            className="xc-btn xc-btn--outline"
            onClick={() => {
              resetEnuOrigin();
              setSavedNotice('已重置局部 ENU 原点与轨迹');
            }}
          >
            <RotateCcw size={15} aria-hidden="true" />
            <span>重置 ENU 原点</span>
          </button>
        </div>
      </div>
    </XcDrawer>
  );
};
