import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { ToolbarAppProps } from '@xc-wiki/toolbar-sdk';
import {
  WATCHDOG_TIMEOUT_MS,
  createSimulatedFrame,
  requestRobotToken,
  type RobotAccessTier,
  type RobotConnectionState,
  type RobotTelemetryFrame,
  type RobotTokenGrant,
} from '@xc-wiki/xc-core';

/**
 * XC Robot Workbench (Klein Workbench Design Language)
 *
 * Notice safety-color isolation:
 * Both `earth-dawn` and `earth-sunset` resolve to `theme.workbenchScheme === 'light'`
 * (#F8FAFC cold-white surface, #002FA7 Klein Blue accent), guaranteeing unambiguous
 * recognition of E-STOP (#DC2626) and telemetry warning states.
 */
export default function XcWorkbench({ theme, expanded, onToggleExpand }: ToolbarAppProps) {
  const isDark = theme.workbenchScheme === 'dark';
  const [connState, setConnState] = useState<RobotConnectionState>('streaming-readonly');
  const [estop, setEstop] = useState(false);
  const [grant, setGrant] = useState<RobotTokenGrant | null>(null);
  const [frame, setFrame] = useState<RobotTelemetryFrame>(() => createSimulatedFrame(0, false));
  const [authStatus, setAuthStatus] = useState<string>('只读遥测模拟中（本地未接入网关）');

  const mountRef = useRef<HTMLDivElement>(null);
  const poseRef = useRef({ pitch: 0, roll: 0, yaw: 0, estop: false });

  // Update telemetry loop (10 Hz UI update)
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(() => {
      const elapsed = (performance.now() - start) / 1000;
      const next = createSimulatedFrame(elapsed, estop);
      setFrame(next);
      poseRef.current = {
        pitch: THREE.MathUtils.degToRad(next.pitchDeg),
        roll: THREE.MathUtils.degToRad(next.rollDeg),
        yaw: THREE.MathUtils.degToRad(next.yawDeg * 0.25),
        estop,
      };
    }, 120);
    return () => window.clearInterval(timer);
  }, [estop]);

  // Lightweight shared-Three.js 3D attitude wireframe viewport (tests shared three chunk & WebGL handoff)
  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch {
      return;
    }

    const width = Math.max(host.clientWidth, 280);
    const height = Math.max(host.clientHeight, 180);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 100);
    camera.position.set(2.8, 1.9, 3.2);
    camera.lookAt(0, 0, 0);

    const primaryColor = isDark ? 0x60a5fa : 0x002fa7;
    const gridColor = isDark ? 0x1e293b : 0xcbd5e1;
    const gridSubColor = isDark ? 0x334155 : 0x94a3b8;

    const grid = new THREE.GridHelper(6, 12, gridSubColor, gridColor);
    grid.position.y = -0.68;
    scene.add(grid);

    // Simplified Quadruped Chassis Wireframe
    const robotGroup = new THREE.Group();
    const bodyGeo = new THREE.BoxGeometry(1.35, 0.26, 0.62);
    const bodyEdges = new THREE.EdgesGeometry(bodyGeo);
    const bodyMat = new THREE.LineBasicMaterial({ color: primaryColor });
    const bodyWire = new THREE.LineSegments(bodyEdges, bodyMat);
    robotGroup.add(bodyWire);

    const legGeo = new THREE.CylinderGeometry(0.035, 0.025, 0.62, 6);
    const legMat = new THREE.MeshBasicMaterial({ color: primaryColor, wireframe: true });
    const legOffsets: [number, number][] = [
      [-0.5, -0.32],
      [0.5, -0.32],
      [-0.5, 0.32],
      [0.5, 0.32],
    ];
    const legs: THREE.Mesh[] = [];
    for (const [lx, lz] of legOffsets) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(lx, -0.36, lz);
      robotGroup.add(leg);
      legs.push(leg);
    }

    const axes = new THREE.AxesHelper(0.95);
    robotGroup.add(axes);
    scene.add(robotGroup);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !renderer) return;
      const w = Math.max(entry.contentRect.width, 200);
      const h = Math.max(entry.contentRect.height, 160);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(host);

    let rafId = 0;
    const tick = () => {
      rafId = requestAnimationFrame(tick);
      const p = poseRef.current;
      robotGroup.rotation.x += (p.pitch - robotGroup.rotation.x) * 0.14;
      robotGroup.rotation.z += (p.roll - robotGroup.rotation.z) * 0.14;
      robotGroup.rotation.y += (p.yaw - robotGroup.rotation.y) * 0.08;
      const t = performance.now() * 0.0024;
      legs.forEach((leg, i) => {
        leg.rotation.z = p.estop ? 0 : Math.sin(t + (i % 2) * Math.PI) * 0.18;
      });
      bodyMat.color.setHex(p.estop ? 0xdc2626 : primaryColor);
      renderer?.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      bodyGeo.dispose();
      bodyEdges.dispose();
      bodyMat.dispose();
      legGeo.dispose();
      legMat.dispose();
      grid.geometry.dispose();
      if (Array.isArray(grid.material)) grid.material.forEach((m) => m.dispose());
      else grid.material.dispose();
      renderer?.dispose();
      if (renderer?.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [isDark]);

  async function handleRequestTier(tier: RobotAccessTier) {
    setConnState('authenticating');
    setAuthStatus(`正在向 /api/robot/token 申请 ${tier} 短期签名 Token…`);
    const nextGrant = await requestRobotToken(tier);
    setGrant(nextGrant);
    if (estop) {
      setConnState('estop-latched');
    } else {
      setConnState(tier === 'motion-control' ? 'armed-control' : 'streaming-readonly');
    }
    const ttlMin = Math.max(1, Math.round((nextGrant.expiresAt - Date.now()) / 60000));
    setAuthStatus(
      `${nextGrant.issuedBy === 'esa-edge' ? 'ESA 边缘签发' : '本地仿真签发'} · ${nextGrant.tier} · TTL ~${ttlMin}m`,
    );
  }

  function handleToggleEstop() {
    const next = !estop;
    setEstop(next);
    setConnState(next ? 'estop-latched' : grant?.tier === 'motion-control' ? 'armed-control' : 'streaming-readonly');
  }

  // Klein Workbench high-contrast surface palette (strictly immune to warm sunset shift)
  const palette = isDark
    ? {
        bg: '#0B0F17',
        panel: '#111827',
        border: 'rgba(226, 232, 240, 0.14)',
        ink: '#E2E8F0',
        muted: '#94A3B8',
        accent: '#60A5FA',
        accentSoft: 'rgba(96, 165, 250, 0.14)',
        ok: '#34D399',
        danger: '#F87171',
        dangerBg: 'rgba(220, 38, 38, 0.18)',
      }
    : {
        bg: '#F8FAFC',
        panel: '#FFFFFF',
        border: 'rgba(15, 23, 42, 0.12)',
        ink: '#0F172A',
        muted: '#475569',
        accent: '#002FA7',
        accentSoft: 'rgba(0, 47, 167, 0.08)',
        ok: '#059669',
        danger: '#DC2626',
        dangerBg: 'rgba(220, 38, 38, 0.09)',
      };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: palette.bg,
        color: palette.ink,
        fontFamily: 'var(--mono-font, ui-monospace, SFMono-Regular, monospace)',
        fontSize: '12px',
      }}
    >
      {/* Top Telemetry Status Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          padding: '10px 14px',
          borderBottom: `1px solid ${palette.border}`,
          background: palette.panel,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '999px',
              background: estop ? palette.danger : palette.ok,
              boxShadow: `0 0 8px ${estop ? palette.danger : palette.ok}`,
            }}
          />
          <strong style={{ letterSpacing: '0.08em' }}>XC ROBOT // WORKBENCH</strong>
          <span style={{ color: palette.muted }}>
            [{theme.themeVariant === 'earth-sunset' ? 'KLEIN-LIGHT LOCKED' : isDark ? 'GRAPHITE' : 'KLEIN-LIGHT'}]
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleExpand}
          style={{
            border: `1px solid ${palette.border}`,
            background: 'transparent',
            color: palette.ink,
            padding: '4px 9px',
            cursor: 'pointer',
            fontSize: '11px',
            letterSpacing: '0.06em',
          }}
        >
          {expanded ? '收起抽屉' : '全屏工作台'}
        </button>
      </div>

      {/* Main Content */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '14px',
          display: 'grid',
          gap: '12px',
          gridTemplateColumns: expanded ? 'minmax(0, 1.35fr) minmax(280px, 1fr)' : '1fr',
          alignContent: 'start',
        }}
      >
        {/* 3D Attitude Viewport */}
        <section
          style={{
            border: `1px solid ${palette.border}`,
            background: palette.panel,
            padding: '10px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', color: palette.muted, fontSize: '11px' }}>
            <span>3D ATTITUDE · SHARED THREE.JS CHUNK</span>
            <span>
              P {frame.pitchDeg}° / R {frame.rollDeg}° / Y {frame.yawDeg}°
            </span>
          </div>
          <div
            ref={mountRef}
            style={{
              width: '100%',
              height: expanded ? '300px' : '190px',
              border: `1px dashed ${palette.border}`,
              position: 'relative',
              overflow: 'hidden',
            }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
            <div style={{ border: `1px solid ${palette.border}`, padding: '8px' }}>
              <div style={{ color: palette.muted, fontSize: '10px' }}>BUS VOLTAGE</div>
              <div style={{ fontSize: '15px', fontWeight: 600, marginTop: '2px' }}>{frame.busVoltageV} V</div>
            </div>
            <div style={{ border: `1px solid ${palette.border}`, padding: '8px' }}>
              <div style={{ color: palette.muted, fontSize: '10px' }}>BATTERY SOC</div>
              <div style={{ fontSize: '15px', fontWeight: 600, marginTop: '2px' }}>{frame.batteryPct}%</div>
            </div>
            <div style={{ border: `1px solid ${palette.border}`, padding: '8px' }}>
              <div style={{ color: palette.muted, fontSize: '10px' }}>DEAD-MAN RTT</div>
              <div
                style={{
                  fontSize: '15px',
                  fontWeight: 600,
                  marginTop: '2px',
                  color: frame.watchdogMs > WATCHDOG_TIMEOUT_MS ? palette.danger : palette.ok,
                }}
              >
                {estop ? 'HALT' : `${frame.watchdogMs} ms`}
              </div>
            </div>
          </div>
        </section>

        {/* Auth & Safety Column */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* E-Stop Control */}
          <div
            style={{
              border: `1px solid ${estop ? palette.danger : palette.border}`,
              background: estop ? palette.dangerBg : palette.panel,
              padding: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
            }}
          >
            <div>
              <div style={{ fontWeight: 700, color: estop ? palette.danger : palette.ink }}>
                {estop ? 'HARDWARE E-STOP LATCHED' : 'SAFETY WATCHDOG NOMINAL'}
              </div>
              <div style={{ color: palette.muted, fontSize: '11px', marginTop: '3px' }}>
                本地网关保留硬件急停与 {WATCHDOG_TIMEOUT_MS}ms 心跳失联兜底
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleEstop}
              style={{
                border: `1px solid ${palette.danger}`,
                background: estop ? 'transparent' : palette.danger,
                color: estop ? palette.danger : '#FFFFFF',
                padding: '7px 12px',
                fontWeight: 700,
                cursor: 'pointer',
                letterSpacing: '0.08em',
                whiteSpace: 'nowrap',
              }}
            >
              {estop ? '解除急停' : 'E-STOP'}
            </button>
          </div>

          {/* Tiered ESA Edge Auth */}
          <div
            style={{
              border: `1px solid ${palette.border}`,
              background: palette.panel,
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: palette.muted, fontSize: '11px' }}>ESA EDGE TIERED AUTH (/api/robot/token)</span>
              <span style={{ color: palette.accent, fontSize: '11px' }}>{connState.toUpperCase()}</span>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => void handleRequestTier('telemetry-readonly')}
                style={{
                  border: `1px solid ${palette.accent}`,
                  background: palette.accentSoft,
                  color: palette.accent,
                  padding: '6px 10px',
                  cursor: 'pointer',
                  fontSize: '11px',
                }}
              >
                申请只读遥测 / WebRTC Token
              </button>
              <button
                type="button"
                onClick={() => void handleRequestTier('motion-control')}
                style={{
                  border: `1px solid ${palette.border}`,
                  background: 'transparent',
                  color: palette.ink,
                  padding: '6px 10px',
                  cursor: 'pointer',
                  fontSize: '11px',
                }}
              >
                申请运动控制 Token
              </button>
            </div>
            <div style={{ color: palette.muted, fontSize: '11px' }}>{authStatus}</div>
          </div>

          {/* Joint States */}
          <div
            style={{
              border: `1px solid ${palette.border}`,
              background: palette.panel,
              padding: '12px',
            }}
          >
            <div style={{ color: palette.muted, fontSize: '11px', marginBottom: '8px' }}>
              ACTUATOR TELEMETRY ({frame.joints.length} CH)
            </div>
            <div style={{ display: 'grid', gap: '6px' }}>
              {frame.joints.map((j) => (
                <div
                  key={j.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '64px 1fr 56px 52px',
                    alignItems: 'center',
                    gap: '8px',
                    paddingBottom: '5px',
                    borderBottom: `1px dotted ${palette.border}`,
                  }}
                >
                  <span style={{ color: palette.accent }}>{j.id}</span>
                  <span style={{ color: palette.muted }}>{j.angleDeg}°</span>
                  <span>{j.torqueNm} Nm</span>
                  <span style={{ color: palette.muted, textAlign: 'right' }}>{j.tempC}°C</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
