import React from 'react';
import { Disc, OctagonX, Satellite, Settings, Shield } from 'lucide-react';
import { XcLogoIcon } from './XcIcon';
import { useTelemetry } from './TelemetryStore';
import { useStudio, type TransportKindOption } from './StudioContext';

const TRANSPORT_LABELS: Record<TransportKindOption, string> = {
  mock: 'Mock Sim',
  gateway: 'ROS Gateway',
  foxglove: 'Foxglove WS',
  replay: 'MCAP Replay',
};

export const CommandHeader: React.FC<{
  onClose?: () => void;
  onToggleExpand?: () => void;
}> = ({ onClose, onToggleExpand }) => {
  const {
    transportKind,
    profileStore,
    activeProfile,
    replayActive,
    edgeGrant,
    authLabel,
    selectProfile,
    selectTransport,
    triggerEmergencyStop,
    openSettings,
    openRtkDrawer,
  } = useStudio();
  const telemetry = useTelemetry();

  const rtkFixLabel = telemetry.rtk ? telemetry.rtk.fixLabel : 'NO FIX';
  const rtkAccLabel =
    telemetry.rtk?.horizontalAccuracyM != null
      ? `${telemetry.rtk.horizontalAccuracyM.toFixed(2)}m`
      : '--';

  const authBadge =
    edgeGrant?.tier === 'motion-control'
      ? 'EDGE CONTROL'
      : edgeGrant?.tier === 'telemetry-readonly'
        ? 'EDGE READONLY'
        : transportKind === 'mock'
          ? 'MOCK'
          : 'UNAUTH';

  return (
    <header className="xc-command-header" aria-label="Command header">
      <div className="xc-command-header__brand">
        <XcLogoIcon size={24} />
        <div className="xc-command-header__title-row">
          <h1 className="xc-command-header__title">XC-RoboStudio</h1>
          <span className="xc-command-header__env">WEB</span>
        </div>
      </div>

      <div className="xc-command-header__controls">
        <label style={{ display: 'inline-flex', alignItems: 'center' }}>
          <span className="xc-sr-status">机器人档案</span>
          <select
            aria-label="机器人档案"
            value={activeProfile.id}
            onChange={(e) => selectProfile(e.target.value)}
          >
            {profileStore.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.type})
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center' }}>
          <span className="xc-sr-status">控制链路</span>
          <select
            aria-label="控制链路"
            value={transportKind}
            onChange={(e) => selectTransport(e.target.value as TransportKindOption)}
          >
            {(Object.keys(TRANSPORT_LABELS) as TransportKindOption[]).map((k) => (
              <option key={k} value={k}>
                {TRANSPORT_LABELS[k]}
              </option>
            ))}
          </select>
        </label>

        {authLabel && <button
          type="button"
          className={`xc-pill xc-pill-btn${edgeGrant ? ' xc-pill--active' : ''}`}
          onClick={openSettings}
          title={authLabel}
        >
          <Shield size={12} aria-hidden="true" />
          <span>{authBadge}</span>
        </button>}
        {onToggleExpand && <button type="button" className="xc-btn" onClick={onToggleExpand}>切换窗口</button>}
        {onClose && <button type="button" className="xc-btn" onClick={onClose}>关闭</button>}

        <button
          type="button"
          className={`xc-pill xc-pill-btn${telemetry.rtk?.accuracyOk ? ' xc-pill--active' : ''}`}
          onClick={openRtkDrawer}
          title="RTK 精度阈值与 ENU 原点"
        >
          <Satellite size={12} aria-hidden="true" />
          <span>
            {rtkFixLabel.startsWith('RTK') ? rtkFixLabel : `RTK ${rtkFixLabel}`} ({rtkAccLabel})
          </span>
        </button>

        {replayActive ? (
          <span className="xc-pill xc-pill--active">
            <Disc size={12} aria-hidden="true" />
            <span>MCAP REPLAY</span>
          </span>
        ) : null}

        <button
          type="button"
          className="xc-btn xc-btn--chrome xc-btn--compact"
          onClick={openSettings}
          aria-label="打开设置"
        >
          <Settings size={13} aria-hidden="true" />
          <span>设置</span>
        </button>

        <button
          type="button"
          className="xc-btn xc-btn--estop"
          onClick={triggerEmergencyStop}
          aria-label="紧急停止 E-STOP"
        >
          <OctagonX size={14} aria-hidden="true" />
          <span>E-STOP</span>
        </button>
      </div>
    </header>
  );
};
