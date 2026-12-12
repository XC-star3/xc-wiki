import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Gamepad2,
  Home,
  Lock,
  Satellite,
  ShieldCheck,
  Square,
  Unlock,
} from 'lucide-react';
import { useTelemetry } from '../components/TelemetryStore';
import { useSession, useStudio } from '../components/StudioContext';

interface VirtualStickProps {
  label: string;
  xId: string;
  yId: string;
  xLabel: string;
  yLabel: string;
  disabled: boolean;
  onAxisChange: (id: string, value: number) => void;
}

const VirtualStick: React.FC<VirtualStickProps> = ({
  label,
  xId,
  yId,
  xLabel,
  yLabel,
  disabled,
  onAxisChange,
}) => {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const zeroStick = useCallback(() => {
    pointerIdRef.current = null;
    setPos({ x: 0, y: 0 });
    onAxisChange(xId, 0);
    onAxisChange(yId, 0);
  }, [onAxisChange, xId, yId]);

  useEffect(() => {
    const onBlur = () => zeroStick();
    const onVis = () => {
      if (document.hidden) zeroStick();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [zeroStick]);

  useEffect(() => {
    if (disabled) zeroStick();
  }, [disabled, zeroStick]);

  const updateFromClient = (clientX: number, clientY: number) => {
    const el = surfaceRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const halfW = Math.max(1, rect.width / 2);
    const halfH = Math.max(1, rect.height / 2);
    const nx = Math.max(-1, Math.min(1, (clientX - (rect.left + halfW)) / halfW));
    const ny = Math.max(-1, Math.min(1, -(clientY - (rect.top + halfH)) / halfH));
    setPos({ x: nx, y: ny });
    onAxisChange(xId, Number(nx.toFixed(3)));
    onAxisChange(yId, Number(ny.toFixed(3)));
  };

  return (
    <div className="xc-stick-pad">
      <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', fontSize: '11px' }}>
        <strong>{label}</strong>
        <span className="xc-mono" style={{ color: 'var(--xc-muted)' }}>
          {xLabel}:{pos.x.toFixed(2)} {yLabel}:{pos.y.toFixed(2)}
        </span>
      </div>
      <div
        ref={surfaceRef}
        className="xc-stick-surface"
        role="application"
        aria-label={label}
        onPointerDown={(e) => {
          if (disabled) return;
          pointerIdRef.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (disabled || pointerIdRef.current !== e.pointerId) return;
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (pointerIdRef.current === e.pointerId) {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            zeroStick();
          }
        }}
        onPointerCancel={() => zeroStick()}
        onLostPointerCapture={() => zeroStick()}
      >
        <div className="xc-stick-crosshair-h" />
        <div className="xc-stick-crosshair-v" />
        <div
          className="xc-stick-puck"
          style={{
            left: `${50 + pos.x * 42}%`,
            top: `${50 - pos.y * 42}%`,
          }}
        />
      </div>
    </div>
  );
};

export const ControlPadPanel: React.FC = () => {
  const {
    replayActive,
    gamepadConnected,
    gamepadName,
    pushVirtualInput,
    setSpeedScale,
    sendRobotTask,
    cancelRobotTask,
    requestResetLatch,
    requestArmRobot,
    openRtkDrawer,
  } = useStudio();
  const telemetry = useTelemetry();

  const session = useSession();
  const replayLocked = session.replayActive || replayActive;
  const latched = session.safety.latched;
  const armed = session.safety.armed;
  const dwellMs = Math.min(300, Math.max(0, Math.round(session.centeredDwellMs)));
  const dwellReady = session.fresh && session.centered && dwellMs >= 300;

  const { battery, odom, rtk } = telemetry;
  const batteryPct = battery
    ? Math.round(battery.percentage <= 1 ? battery.percentage * 100 : battery.percentage)
    : null;

  return (
    <div className="xc-panel-root">
      <div className="xc-panel-header">
        <div className="xc-panel-title-group">
          <p className="xc-eyebrow">CONTROL &amp; INTERLOCK</p>
          <strong>安全操控</strong>
        </div>
        <span className="xc-status-chip">
          <Gamepad2 size={12} aria-hidden="true" />
          <span>{gamepadConnected ? gamepadName || 'Gamepad OK' : '虚拟摇杆就绪'}</span>
        </span>
      </div>

      <div className="xc-panel-body">
        {/* Dynamic 3-Step Safety Interlock Loop Guide */}
        <div
          className={`xc-interlock-guide${
            replayLocked ? ' is-locked' : armed ? ' is-armed' : latched ? ' is-latched' : ''
          }`}
          role="region"
          aria-label="安全联锁闭环引导"
        >
          <div className="xc-interlock-steps">
            <span className={`xc-interlock-step${dwellReady || armed ? ' is-done' : ' is-current'}`}>
              ① 回中驻留 {dwellMs}/300ms
            </span>
            <span className="xc-interlock-sep">→</span>
            <span className={`xc-interlock-step${!latched ? ' is-done' : dwellReady ? ' is-current' : ''}`}>
              ② 解除锁存
            </span>
            <span className="xc-interlock-sep">→</span>
            <span className={`xc-interlock-step${armed ? ' is-done' : !latched && dwellReady ? ' is-current' : ''}`}>
              ③ Arm 驱动 3D
            </span>
          </div>

          <div className="xc-interlock-action-row">
            {replayLocked ? (
              <span className="xc-interlock-msg">
                <Lock size={13} aria-hidden="true" />
                <span>MCAP 回放中已物理锁存控制下发</span>
              </span>
            ) : armed ? (
              <>
                <span className="xc-interlock-msg is-ok">
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>已使能 · 拖动下方摇杆实时驱动左侧 3D 机器人</span>
                </span>
                <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-ok)' }}>
                  {odom ? `vx ${odom.linearX.toFixed(2)} · wz ${odom.angularZ.toFixed(2)}` : ''}
                </span>
              </>
            ) : latched ? (
              <>
                <span className="xc-interlock-msg">
                  <span>{dwellReady ? '摇杆回中已就绪，请先解除安全锁存' : '保持摇杆归中 300ms 解锁 Reset'}</span>
                </span>
                <button
                  type="button"
                  className="xc-btn xc-btn--outline xc-btn--compact"
                  disabled={!dwellReady}
                  onClick={requestResetLatch}
                >
                  <Unlock size={12} aria-hidden="true" />
                  <span>立即 Reset Latch</span>
                </button>
              </>
            ) : (
              <>
                <span className="xc-interlock-msg">
                  <span>安全锁存已解除，二次确认 Arm 即可驱动仿真器</span>
                </span>
                <button
                  type="button"
                  className="xc-btn xc-btn--primary xc-btn--compact"
                  disabled={!dwellReady}
                  onClick={requestArmRobot}
                >
                  <ShieldCheck size={12} aria-hidden="true" />
                  <span>立即 Arm 使能</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Speed Multiplier */}
        <div className="xc-card">
          <label className="xc-speed-row">
            <span className="xc-speed-row__label">速度倍率</span>
            <input
              type="range"
              className="xc-range"
              min={0.1}
              max={1}
              step={0.05}
              value={session.speed}
              onChange={(e) => setSpeedScale(Number(e.target.value))}
            />
            <span className="xc-speed-row__val">{Math.round(session.speed * 100)}%</span>
          </label>
        </div>

        {/* Dual Virtual Radar Joysticks */}
        <div className="xc-joysticks-row">
          <VirtualStick
            label="左摇杆 · 平移"
            xId="left_x"
            yId="left_y"
            xLabel="LX"
            yLabel="LY"
            disabled={replayLocked}
            onAxisChange={pushVirtualInput}
          />
          <VirtualStick
            label="右摇杆 · 转向"
            xId="right_x"
            yId="right_y"
            xLabel="RX"
            yLabel="RY"
            disabled={replayLocked}
            onAxisChange={pushVirtualInput}
          />
        </div>

        {/* Task Actions */}
        <div className="xc-card">
          <div className="xc-task-bar">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' }}>
              <span className="xc-eyebrow" style={{ marginRight: '4px' }}>
                TASK
              </span>
              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                disabled={replayLocked}
                onClick={() => sendRobotTask('STAND')}
              >
                <ArrowUpFromLine size={12} aria-hidden="true" />
                <span>Stand</span>
              </button>
              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                disabled={replayLocked}
                onClick={() => sendRobotTask('SIT')}
              >
                <ArrowDownToLine size={12} aria-hidden="true" />
                <span>Sit</span>
              </button>
              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                disabled={replayLocked}
                onClick={() => sendRobotTask('HOME')}
              >
                <Home size={12} aria-hidden="true" />
                <span>Home</span>
              </button>
              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                disabled={replayLocked || !session.taskRunning}
                onClick={cancelRobotTask}
              >
                <Square size={12} aria-hidden="true" />
                <span>Cancel</span>
              </button>
            </div>
            <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-muted)' }}>
              {session.task || 'Idle'}
            </span>
          </div>
        </div>

        {/* At-a-glance Mini Telemetry Footer */}
        <div className="xc-mini-telemetry" aria-label="核心遥测摘要">
          <div className="xc-kv-item">
            <span className="xc-kv-item__label">电量 / 电压</span>
            <span className="xc-kv-item__value">
              {battery ? `${batteryPct}% · ${battery.voltage.toFixed(1)}V` : '--'}
            </span>
          </div>
          <div className="xc-kv-item">
            <span className="xc-kv-item__label">里程计 (x, y)</span>
            <span className="xc-kv-item__value">
              {odom ? `${odom.pose.x.toFixed(2)}, ${odom.pose.y.toFixed(2)} m` : '--'}
            </span>
          </div>
          <button
            type="button"
            className="xc-kv-item xc-kv-item--btn"
            onClick={openRtkDrawer}
            title="打开 RTK GNSS 与 ENU 原点设置"
          >
            <span className="xc-kv-item__label" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <Satellite size={11} aria-hidden="true" />
              <span>RTK 定位</span>
            </span>
            <span className="xc-kv-item__value">
              {rtk ? `${rtk.fixLabel}` : 'NO FIX'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
