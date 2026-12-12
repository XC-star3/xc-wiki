import React from 'react';
import { Lock, RotateCcw, ShieldAlert, ShieldCheck, Unlock } from 'lucide-react';
import { useSession, useStudio, type WorkspacePresetId } from './StudioContext';

export interface SafetyActionBarProps {
  presetId: WorkspacePresetId;
  presets: Array<{ id: WorkspacePresetId; label: string }>;
  onSelectPreset: (id: WorkspacePresetId) => void;
  onResetLayout: () => void;
}

export const SafetyActionBar: React.FC<SafetyActionBarProps> = ({
  presetId,
  presets,
  onSelectPreset,
  onResetLayout,
}) => {
  const {
    replayActive,
    requestResetLatch,
    requestArmRobot,
    disableRobot,
  } = useStudio();

  const session = useSession();
  const latched = session.safety.latched;
  const armed = session.safety.armed;
  const { gatewayStatus } = session;
  const linkState = session.connected ? 'CONNECTED' : session.switching ? 'CONNECTING' : 'DISCONNECTED';
  const replayLocked = session.replayActive || replayActive;

  const dwellMs = Math.min(300, Math.max(0, Math.round(session.centeredDwellMs)));
  const dwellPct = Math.round((dwellMs / 300) * 100);
  const dwellReady = session.fresh && session.centered && dwellMs >= 300;

  let statusLabel = 'DISARMED';
  let chipClass = 'xc-status-chip';
  if (replayLocked) {
    statusLabel = 'REPLAY LOCK';
    chipClass = 'xc-status-chip xc-status-chip--latched';
  } else if (latched) {
    statusLabel = 'LATCHED';
    chipClass = 'xc-status-chip xc-status-chip--latched';
  } else if (armed) {
    statusLabel = 'ARMED';
    chipClass = 'xc-status-chip xc-status-chip--armed';
  }

  const leaseMs = gatewayStatus?.leaseRemainingMs ?? Math.max(0, session.lease.validUntilMs - Date.now());
  const rttMs = Math.round(session.controlDelayMs);

  return (
    <section className="xc-status-rail" aria-label="安全状态与布局切换">
      <div className="xc-status-rail__safety">
        <span className={chipClass} role="status" title={session.safety.reason || undefined}>
          {latched || replayLocked ? (
            <Lock size={11} aria-hidden="true" />
          ) : armed ? (
            <ShieldCheck size={11} aria-hidden="true" />
          ) : (
            <ShieldAlert size={11} aria-hidden="true" />
          )}
          <span>{statusLabel}</span>
        </span>

        <span className="xc-dwell-meter" title="300ms 持续回中且新鲜输入驻留要求">
          <span>回中 {dwellMs}ms</span>
          <span
            className="xc-dwell-track"
            role="progressbar"
            aria-valuenow={dwellMs}
            aria-valuemin={0}
            aria-valuemax={300}
            aria-label="回中驻留进度"
          >
            <span className="xc-dwell-fill" style={{ display: 'block', width: `${dwellPct}%` }} />
          </span>
          <span>{dwellReady ? 'READY' : session.fresh ? 'WAIT' : 'STALE'}</span>
        </span>

        <div className="xc-safety-bar__actions">
          <button
            type="button"
            className="xc-btn xc-btn--outline xc-btn--compact"
            disabled={replayLocked || !latched || !dwellReady}
            onClick={requestResetLatch}
          >
            <Unlock size={11} aria-hidden="true" />
            <span>Reset Latch</span>
          </button>

          <button
            type="button"
            className="xc-btn xc-btn--primary xc-btn--compact"
            disabled={replayLocked || latched || armed || !dwellReady}
            onClick={requestArmRobot}
          >
            <ShieldCheck size={11} aria-hidden="true" />
            <span>Arm</span>
          </button>

          <button
            type="button"
            className="xc-btn xc-btn--outline xc-btn--compact"
            disabled={!armed && !session.controlOwned}
            onClick={disableRobot}
          >
            <span>Disable</span>
          </button>
        </div>
      </div>

      <div className="xc-safety-bar__metrics">
        <span>{linkState}</span>
        <span>LEASE {Math.max(0, Math.round(leaseMs))}ms</span>
        <span>RTT {rttMs}ms</span>
      </div>

      <div className="xc-status-rail__layout">
        <div className="xc-segment" role="group" aria-label="工作区布局预设">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              className="xc-segment__btn"
              aria-pressed={presetId === p.id ? 'true' : 'false'}
              onClick={() => onSelectPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="xc-btn xc-btn--outline xc-btn--compact"
          aria-label="重置布局"
          title="重置当前布局"
          onClick={onResetLayout}
        >
          <RotateCcw size={12} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
};
