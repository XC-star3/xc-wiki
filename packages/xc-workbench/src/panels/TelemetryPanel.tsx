import React from 'react';
import { Activity, AlertCircle, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useTelemetry } from '../components/TelemetryStore';
import { useStudio } from '../components/StudioContext';

function diagLevelLabel(level: 0 | 1 | 2 | 3): { text: string; icon: React.ReactNode } {
  switch (level) {
    case 0:
      return { text: 'OK', icon: <CheckCircle2 size={14} aria-hidden="true" /> };
    case 1:
      return { text: 'WARN', icon: <AlertTriangle size={14} aria-hidden="true" /> };
    case 2:
      return { text: 'ERROR', icon: <AlertCircle size={14} aria-hidden="true" /> };
    case 3:
    default:
      return { text: 'STALE', icon: <Activity size={14} aria-hidden="true" /> };
  }
}

export const TelemetryPanel: React.FC = () => {
  const { events, openRtkDrawer } = useStudio();
  const telemetry = useTelemetry();
  const { battery, odom, diagnostics, joints, rtk } = telemetry;

  return (
    <div className="xc-panel-root">
      <div className="xc-panel-header">
        <div className="xc-panel-title-group">
          <p className="xc-eyebrow">TELEMETRY</p>
          <strong>电池 / 里程计 / RTK / 关节</strong>
        </div>
        <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-muted)' }}>
          DEC {telemetry.decodedFrames} · DROP {telemetry.droppedFrames} · ERR {telemetry.decodeErrors}
        </span>
      </div>

      <div className="xc-panel-body">
        <div className="xc-card">
          <p className="xc-eyebrow" style={{ marginBottom: '8px' }}>
            POWER &amp; ODOMETRY
          </p>
          <div className="xc-kv-grid">
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">电池电压 / 电量</span>
              <span className="xc-kv-item__value">
                {battery
                  ? `${battery.voltage.toFixed(2)}V (${Math.round(battery.percentage <= 1 ? battery.percentage * 100 : battery.percentage)}%)`
                  : '--'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">电流 / 温度</span>
              <span className="xc-kv-item__value">
                {battery
                  ? `${battery.current.toFixed(1)}A / ${battery.temperature.toFixed(1)}°C`
                  : '--'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">位置 (x, y, z)</span>
              <span className="xc-kv-item__value">
                {odom
                  ? `${odom.pose.x.toFixed(2)}, ${odom.pose.y.toFixed(2)}, ${odom.pose.z.toFixed(2)}`
                  : '--'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">线速度 / 角速度</span>
              <span className="xc-kv-item__value">
                {odom
                  ? `vx ${odom.linearX.toFixed(2)} | vy ${odom.linearY.toFixed(2)} | wz ${odom.angularZ.toFixed(2)}`
                  : '--'}
              </span>
            </div>
          </div>
        </div>

        <div className="xc-card">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '8px',
            }}
          >
            <p className="xc-eyebrow">RTK GNSS &amp; LOCAL ENU</p>
            <button
              type="button"
              className="xc-btn xc-btn--outline xc-btn--compact"
              onClick={openRtkDrawer}
            >
              RTK 设置
            </button>
          </div>
          <div className="xc-kv-grid">
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">解算状态</span>
              <span className="xc-kv-item__value">
                {rtk ? `${rtk.fixLabel} (${rtk.accuracyOk ? '精度达标' : '超出阈值'})` : 'NO FIX'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">WGS-84 经纬度</span>
              <span className="xc-kv-item__value">
                {rtk ? `${rtk.latitude.toFixed(6)}°, ${rtk.longitude.toFixed(6)}°` : '--'}
              </span>
            </div>
            <div className="xc-kv-item">
              <span className="xc-kv-item__label">局部 ENU (E, N, U) m</span>
              <span className="xc-kv-item__value">
                {rtk ? `${rtk.enuX.toFixed(3)}, ${rtk.enuY.toFixed(3)}, ${rtk.enuZ.toFixed(3)}` : '--'}
              </span>
            </div>
          </div>
        </div>

        <div className="xc-card">
          <p className="xc-eyebrow" style={{ marginBottom: '8px' }}>
            DIAGNOSTICS ({diagnostics?.entries.length ?? 0})
          </p>
          {diagnostics && diagnostics.entries.length > 0 ? (
            <table className="xc-table">
              <thead>
                <tr>
                  <th>模块</th>
                  <th>状态</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {diagnostics.entries.map((entry, idx) => {
                  const info = diagLevelLabel(entry.level);
                  return (
                    <tr key={`${entry.name}-${idx}`}>
                      <td className="xc-mono">{entry.name}</td>
                      <td>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          {info.icon}
                          <span>{info.text}</span>
                        </span>
                      </td>
                      <td>{entry.message}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p style={{ margin: 0, color: 'var(--xc-muted)' }}>暂无诊断项。</p>
          )}
        </div>

        <div className="xc-card">
          <p className="xc-eyebrow" style={{ marginBottom: '8px' }}>
            JOINT STATES ({joints?.names.length ?? 0})
          </p>
          {joints && joints.names.length > 0 ? (
            <table className="xc-table">
              <thead>
                <tr>
                  <th>关节</th>
                  <th>Pos (rad)</th>
                  <th>Vel</th>
                  <th>Eff</th>
                </tr>
              </thead>
              <tbody>
                {joints.names.slice(0, 16).map((name, idx) => (
                  <tr key={name}>
                    <td className="xc-mono">{name}</td>
                    <td className="xc-mono">{(joints.positions[idx] ?? 0).toFixed(3)}</td>
                    <td className="xc-mono">{(joints.velocities[idx] ?? 0).toFixed(3)}</td>
                    <td className="xc-mono">{(joints.efforts[idx] ?? 0).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p style={{ margin: 0, color: 'var(--xc-muted)' }}>暂无关节数据。</p>
          )}
        </div>

        <div className="xc-card">
          <p className="xc-eyebrow" style={{ marginBottom: '6px' }}>
            SESSION EVENTS
          </p>
          {events.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: 'var(--xc-muted)' }}>
              {events.slice(0, 8).map((ev, idx) => (
                <li key={idx} className="xc-mono">
                  {ev}
                </li>
              ))}
            </ul>
          ) : (
            <p style={{ margin: 0, color: 'var(--xc-muted)' }}>暂无事件日志。</p>
          )}
        </div>
      </div>
    </div>
  );
};
