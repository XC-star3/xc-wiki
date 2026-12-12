import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ProfileRepository,
  validateProfile,
  type ControlLinkKind,
  type ProfileStore,
  type RobotProfile,
  type RosVersion,
  type TelemetrySourceKind,
  type VideoProtocol,
} from '@xc-wiki/xc-core';
import { Download, KeyRound, ShieldCheck, Save, Upload } from 'lucide-react';
import { XcConfirmDialog } from '../components/XcDialog';
import { XcDrawer } from '../components/XcDrawer';
import { useStudio } from '../components/StudioContext';

type SettingsTab = 'control' | 'telemetry' | 'motion' | 'advanced';

export interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
}

const TELEMETRY_FIELDS_ALL: Array<{ key: keyof RobotProfile['telemetry']; label: string }> = [
  { key: 'battery', label: '电池 (Battery)' },
  { key: 'odometry', label: '里程计 (Odometry)' },
  { key: 'diagnostics', label: '诊断 (Diagnostics)' },
  { key: 'joints', label: '关节状态 (Joints)' },
  { key: 'tf', label: '坐标变换 (TF)' },
  { key: 'map', label: '栅格地图 (Map)' },
  { key: 'pointCloud', label: '点云 (PointCloud)' },
];

const TELEMETRY_FIELDS_ROS_FG: Array<{ key: keyof RobotProfile['telemetry']; label: string }> = [
  { key: 'laserScan', label: '激光扫描 (LaserScan)' },
  { key: 'depth', label: '深度图 (Depth)' },
  { key: 'rtk', label: 'RTK GNSS (Fix)' },
];

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({ open, onClose }) => {
  const {
    theme,
    authLabel,
    profileStore,
    activeProfile,
    updateProfileStore,
    memoryBearerToken,
    setMemoryBearerToken,
    edgeGrant,
    edgeAuthStatus,
    edgeAuthBusy,
    requestEdgeToken,
  } = useStudio();

  const [activeTab, setActiveTab] = useState<SettingsTab>('control');
  const [draft, setDraft] = useState<RobotProfile>(() => structuredClone(activeProfile));
  const [errorMsg, setErrorMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [showImportArea, setShowImportArea] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [passphrase, setPassphrase] = useState('');

  const repoRef = useRef(new ProfileRepository());

  useEffect(() => {
    if (open) {
      setDraft(structuredClone(activeProfile));
      setErrorMsg('');
      setShowImportArea(false);
      setImportText('');
    }
  }, [open, activeProfile]);

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(activeProfile),
    [draft, activeProfile],
  );

  const handleRequestClose = (): boolean => {
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return false;
    }
    return true;
  };

  const handleSave = () => {
    try {
      validateProfile(draft);
      const nextStore: ProfileStore = {
        ...profileStore,
        profiles: profileStore.profiles.map((p) => (p.id === draft.id ? draft : p)),
      };
      updateProfileStore(nextStore);
      setErrorMsg('');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      if (/topic|video|foxglove|ice|遥测/i.test(msg)) {
        setActiveTab('telemetry');
      } else if (/deadzone|linear|angular|publish|timeout|运动/i.test(msg)) {
        setActiveTab('motion');
      } else if (/frame/i.test(msg)) {
        setActiveTab('advanced');
      } else {
        setActiveTab('control');
      }
    }
  };

  const handleExportJson = () => {
    try {
      const json = repoRef.current.exportJson(profileStore);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'xc-robostudio-profiles-v5.json';
      a.click();
      URL.revokeObjectURL(url);
      setErrorMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportJson = () => {
    try {
      const imported = repoRef.current.importJson(importText);
      updateProfileStore(imported);
      setShowImportArea(false);
      setImportText('');
      setErrorMsg('');
      onClose();
    } catch (err) {
      setErrorMsg(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <>
      <XcDrawer
        open={open}
        side="right"
        title="工作台与档案设置 (Schema v5)"
        eyebrow="SETTINGS & PROFILES"
        widthCss="min(42rem, 92dvw, 100dvw - 24px)"
        onClose={onClose}
        onRequestClose={handleRequestClose}
        headerExtra={
          <button
            type="button"
            className="xc-btn xc-btn--primary xc-btn--compact"
            disabled={!isDirty}
            onClick={handleSave}
          >
            <Save size={14} aria-hidden="true" />
            <span>保存更改</span>
          </button>
        }
      >
        <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Host Theme Sync Notice (Safety-isolated from warm sunset hues) */}
          <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <p className="xc-eyebrow">THEME</p>
              <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-muted)' }}>
                WORKBENCH SCHEME: {theme.colorScheme.toUpperCase()}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: '12px', color: 'var(--xc-muted)' }}>
              {theme.themeLabel ?? '工作台主题'}
            </p>
          </div>

          {authLabel && <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <p className="xc-eyebrow">{authLabel}</p>
              <span className="xc-mono" style={{ fontSize: '11px', color: 'var(--xc-muted)' }}>
                {edgeGrant ? `${edgeGrant.tier.toUpperCase()} · ${edgeGrant.issuedBy}` : '未签发'}
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'flex-end' }}>
              <button
                type="button"
                className="xc-btn xc-btn--outline xc-btn--compact"
                disabled={edgeAuthBusy}
                onClick={() => void requestEdgeToken('telemetry-readonly')}
              >
                <ShieldCheck size={14} aria-hidden="true" />
                <span>申请只读遥测 / WebRTC Token</span>
              </button>
            </div>

            <form
              style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'flex-end' }}
              onSubmit={(e) => {
                e.preventDefault();
                void requestEdgeToken('motion-control', passphrase);
              }}
            >
              <label className="xc-field" style={{ flex: '1 1 200px' }}>
                <span className="xc-field__label">运动控制口令</span>
                <input
                  type="password"
                  className="xc-input"
                  autoComplete="off"
                  placeholder="输入控制口令"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                />
              </label>
              <button
                type="submit"
                className="xc-btn xc-btn--primary xc-btn--compact"
                disabled={edgeAuthBusy}
              >
                <KeyRound size={14} aria-hidden="true" />
                <span>申请控车 Token</span>
              </button>
            </form>

            <p className="xc-mono" style={{ margin: 0, fontSize: '11px', color: 'var(--xc-muted)' }}>
              {edgeAuthStatus}
            </p>
          </div>}

          {errorMsg ? (
            <div className="xc-notice xc-notice--danger" role="alert">
              <span>{errorMsg}</span>
            </div>
          ) : null}

          {/* 4-Tab Bar */}
          <div className="xc-settings-tabs" role="tablist" aria-label="配置分区">
            {(
              [
                { id: 'control', label: '控制连接' },
                { id: 'telemetry', label: '遥测与图传' },
                { id: 'motion', label: '运动参数' },
                { id: 'advanced', label: '高级 (坐标系 / 导入导出)' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activeTab === t.id}
                className="xc-settings-tab"
                onClick={() => setActiveTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Tab 1: Control Link */}
          {activeTab === 'control' ? (
            <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <p className="xc-eyebrow">CONTROL LINK</p>
              <label className="xc-field">
                <span className="xc-field__label">档案名称</span>
                <input
                  type="text"
                  className="xc-input"
                  required
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>

              <label className="xc-field">
                <span className="xc-field__label">控制链路类型 (controlLink)</span>
                <select
                  className="xc-select"
                  value={draft.controlLink}
                  onChange={(e) =>
                    setDraft({ ...draft, controlLink: e.target.value as ControlLinkKind })
                  }
                >
                  <option value="ROS_GATEWAY">ROS_GATEWAY (WebSocket 网关)</option>
                  {draft.controlLink !== 'ROS_GATEWAY' ? (
                    <option value={draft.controlLink}>{draft.controlLink} (桌面端保留项)</option>
                  ) : null}
                </select>
                {draft.controlLink !== 'ROS_GATEWAY' ? (
                  <span className="xc-field__hint">
                    浏览器工作台请使用 ROS_GATEWAY；LCM_UDP / ELRS 串口仅在桌面端原生支持。
                  </span>
                ) : null}
              </label>

              <label className="xc-field">
                <span className="xc-field__label">ROS 版本</span>
                <select
                  className="xc-select"
                  value={draft.ros.version}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      ros: { ...draft.ros, version: e.target.value as RosVersion },
                    })
                  }
                >
                  <option value="ROS2">ROS2</option>
                  <option value="ROS1">ROS1</option>
                </select>
              </label>
              <label className="xc-field">
                <span className="xc-field__label">ROS Gateway WebSocket URL</span>
                <input
                  type="url"
                  className="xc-input"
                  required
                  value={draft.ros.webSocketUrl}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      ros: { ...draft.ros, webSocketUrl: e.target.value },
                    })
                  }
                />
              </label>
              <label className="xc-field">
                <span className="xc-field__label">Robot ID</span>
                <input
                  type="text"
                  className="xc-input"
                  required
                  value={draft.workbench.robotId}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      workbench: { ...draft.workbench, robotId: e.target.value },
                    })
                  }
                />
              </label>
              <div className="xc-kv-grid">
                <label className="xc-field">
                  <span className="xc-field__label">Command Topic</span>
                  <input
                    type="text"
                    className="xc-input"
                    required
                    value={draft.workbench.commandTopic}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        workbench: { ...draft.workbench, commandTopic: e.target.value },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">Status Topic</span>
                  <input
                    type="text"
                    className="xc-input"
                    required
                    value={draft.workbench.statusTopic}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        workbench: { ...draft.workbench, statusTopic: e.target.value },
                      })
                    }
                  />
                </label>
              </div>

              <label className="xc-field">
                <span className="xc-field__label">会话 Bearer Token (仅保存在内存，永不写入配置导出)</span>
                <input
                  type="password"
                  className="xc-input"
                  autoComplete="off"
                  placeholder="用于 WHEP / 网关鉴权"
                  value={memoryBearerToken}
                  onChange={(e) => setMemoryBearerToken(e.target.value)}
                />
              </label>
            </div>
          ) : null}

          {/* Tab 2: Telemetry & Video */}
          {activeTab === 'telemetry' ? (
            <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <p className="xc-eyebrow">TELEMETRY &amp; VIDEO</p>
              <div className="xc-kv-grid">
                <label className="xc-field">
                  <span className="xc-field__label">Foxglove WS URL</span>
                  <input
                    type="url"
                    className="xc-input"
                    required
                    value={draft.foxglove.url}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        foxglove: { ...draft.foxglove, url: e.target.value },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">最大点云采样数 (1000..250000)</span>
                  <input
                    type="number"
                    className="xc-input"
                    min={1000}
                    max={250000}
                    value={draft.foxglove.maxPointSamples}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        foxglove: { ...draft.foxglove, maxPointSamples: Number(e.target.value) },
                      })
                    }
                  />
                </label>
              </div>

              <div className="xc-kv-grid">
                <label className="xc-field">
                  <span className="xc-field__label">WHEP / RTSP 图传 URL</span>
                  <input
                    type="text"
                    className="xc-input"
                    placeholder="https://host:8889/robot/whep"
                    value={draft.video.url}
                    onChange={(e) =>
                      setDraft({ ...draft, video: { ...draft.video, url: e.target.value } })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">视频协议</span>
                  <select
                    className="xc-select"
                    value={draft.video.protocol}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        video: { ...draft.video, protocol: e.target.value as VideoProtocol },
                      })
                    }
                  >
                    <option value="AUTO">AUTO</option>
                    <option value="WEBRTC_WHEP">WEBRTC_WHEP</option>
                    <option value="RTSP_HTTP">RTSP_HTTP</option>
                  </select>
                </label>
              </div>

              <p className="xc-eyebrow" style={{ marginTop: '4px' }}>
                PER-TELEMETRY SOURCE ROUTING
              </p>
              <div className="xc-kv-grid">
                {TELEMETRY_FIELDS_ALL.map((f) => (
                  <label key={f.key} className="xc-field">
                    <span className="xc-field__label">{f.label}</span>
                    <select
                      className="xc-select"
                      value={draft.telemetry[f.key]}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          telemetry: {
                            ...draft.telemetry,
                            [f.key]: e.target.value as TelemetrySourceKind,
                          },
                        })
                      }
                    >
                      <option value="ROS">ROS</option>
                      <option value="FOXGLOVE_WS">FOXGLOVE_WS</option>
                      {draft.telemetry[f.key] === 'LCM' ? <option value="LCM">LCM (仅桌面端)</option> : null}
                    </select>
                  </label>
                ))}
                {TELEMETRY_FIELDS_ROS_FG.map((f) => (
                  <label key={f.key} className="xc-field">
                    <span className="xc-field__label">{f.label}</span>
                    <select
                      className="xc-select"
                      value={draft.telemetry[f.key]}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          telemetry: {
                            ...draft.telemetry,
                            [f.key]: e.target.value as Exclude<TelemetrySourceKind, 'LCM'>,
                          },
                        })
                      }
                    >
                      <option value="ROS">ROS</option>
                      <option value="FOXGLOVE_WS">FOXGLOVE_WS</option>
                    </select>
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {/* Tab 3: Motion Params */}
          {activeTab === 'motion' ? (
            <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <p className="xc-eyebrow">MOTION PARAMETERS</p>
              <div className="xc-kv-grid">
                <label className="xc-field">
                  <span className="xc-field__label">发布频率 (1-50 Hz)</span>
                  <input
                    type="number"
                    className="xc-input"
                    min={1}
                    max={50}
                    value={draft.ros.publishRateHz}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        ros: { ...draft.ros, publishRateHz: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">摇杆死区 (0 - 0.5)</span>
                  <input
                    type="number"
                    className="xc-input"
                    min={0}
                    max={0.5}
                    step={0.01}
                    value={draft.ros.deadzone}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        ros: { ...draft.ros, deadzone: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">最大线速度 (m/s)</span>
                  <input
                    type="number"
                    className="xc-input"
                    min={0}
                    step={0.1}
                    value={draft.ros.maxLinear}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        ros: { ...draft.ros, maxLinear: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">最大角速度 (rad/s)</span>
                  <input
                    type="number"
                    className="xc-input"
                    min={0}
                    step={0.1}
                    value={draft.ros.maxAngular}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        ros: { ...draft.ros, maxAngular: Number(e.target.value) },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">输入新鲜度超时 (100 - 300 ms)</span>
                  <input
                    type="number"
                    className="xc-input"
                    min={100}
                    max={300}
                    value={draft.workbench.inputTimeoutMs}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        workbench: {
                          ...draft.workbench,
                          inputTimeoutMs: Number(e.target.value),
                        },
                      })
                    }
                  />
                </label>
              </div>
            </div>
          ) : null}

          {/* Tab 4: Advanced & Secret-Free Import/Export */}
          {activeTab === 'advanced' ? (
            <div className="xc-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <p className="xc-eyebrow">FRAMES &amp; SCHEMA 5 JSON</p>
              <div className="xc-kv-grid">
                <label className="xc-field">
                  <span className="xc-field__label">Map Frame</span>
                  <input
                    type="text"
                    className="xc-input"
                    required
                    value={draft.workbench.mapFrame}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        workbench: { ...draft.workbench, mapFrame: e.target.value },
                      })
                    }
                  />
                </label>
                <label className="xc-field">
                  <span className="xc-field__label">Base Frame</span>
                  <input
                    type="text"
                    className="xc-input"
                    required
                    value={draft.workbench.baseFrame}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        workbench: { ...draft.workbench, baseFrame: e.target.value },
                      })
                    }
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                <button type="button" className="xc-btn xc-btn--outline" onClick={handleExportJson}>
                  <Download size={15} aria-hidden="true" />
                  <span>导出无密钥配置 JSON</span>
                </button>
                <button
                  type="button"
                  className="xc-btn xc-btn--outline"
                  onClick={() => setShowImportArea((v) => !v)}
                >
                  <Upload size={15} aria-hidden="true" />
                  <span>导入 Schema 4/5 JSON</span>
                </button>
              </div>

              {showImportArea ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <textarea
                    className="xc-textarea"
                    placeholder="粘贴 Schema 4 或 Schema 5 JSON（禁止包含 bearerToken/authorization/token 键）"
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="xc-btn xc-btn--primary"
                    disabled={!importText.trim()}
                    onClick={handleImportJson}
                  >
                    确认导入并校验
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </XcDrawer>

      <XcConfirmDialog
        open={confirmDiscardOpen}
        title="放弃未保存更改？"
        eyebrow="UNSAVED CHANGES"
        message="当前档案设置包含未保存的修改。是否放弃这些修改并关闭设置？"
        confirmLabel="放弃更改"
        cancelLabel="继续编辑"
        danger
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          setDraft(structuredClone(activeProfile));
          onClose();
        }}
        onCancel={() => {
          setConfirmDiscardOpen(false);
        }}
      />
    </>
  );
};
