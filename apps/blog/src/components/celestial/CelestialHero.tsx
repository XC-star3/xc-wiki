/**
 * CelestialHero — Homepage On-Demand 3D Celestial Theme & Orbital Navigation
 *
 * Hydrated ONLY on `apps/blog/src/pages/index.astro` via `client:idle`.
 * - Coordinates with `@xc-wiki/toolbar-sdk` lifecycle events (`blog:webgl-release` / `blog:webgl-restore`)
 *   so launching `XC Robot` on the homepage safely disposes and later rebuilds the WebGL context.
 * - Falls back automatically to clean static cards on reduced motion, missing WebGL, or narrow touch screens.
 *
 * Adapted from Koimsurai/sora-to-ki (AGPL-3.0) HomeOrbit interaction language.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BLOG_EVENTS,
  dispatchThemeChange,
  readDomThemeSnapshot,
  requestOpenCommandPalette,
  requestOpenToolbar,
  subscribeThemeChange,
  type CelestialTheme,
  type ToolbarThemeSnapshot,
} from '@xc-wiki/toolbar-sdk';
import { SITE } from '@/site.config';
import { createCelestialScene, type CelestialSceneHandle, type ProjectedNode } from './celestialScene';
import './CelestialHero.css';

export interface OrbitRouteItem {
  id: string;
  labelZh: string;
  labelEn: string;
  href?: string;
  toolbarAppId?: string;
  preview: string;
  countLabel: string;
}

interface CelestialHeroProps {
  orbits: OrbitRouteItem[];
}

export default function CelestialHero({ orbits }: CelestialHeroProps) {
  const [theme, setTheme] = useState<ToolbarThemeSnapshot>(() => readDomThemeSnapshot());
  const [hovered, setHovered] = useState<number>(-1);
  const [sceneState, setSceneState] = useState<'booting' | 'live' | 'fallback' | 'suspended'>('booting');
  const [webglReleased, setWebglReleased] = useState(false);

  const canvasHostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CelestialSceneHandle | null>(null);
  const nodeElsRef = useRef<Array<HTMLElement | null>>([]);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  // Sync with external theme toggles (e.g. SiteNav button or CommandPalette)
  useEffect(() => {
    setTheme(readDomThemeSnapshot());
    return subscribeThemeChange((next) => {
      setTheme(next);
      sceneRef.current?.setTheme(next.celestial, next.themeVariant);
    });
  }, []);

  // Listen for WebGL context handoff when heavy tools (XC Robot) open on homepage
  useEffect(() => {
    const onRelease = () => {
      setWebglReleased(true);
      sceneRef.current?.dispose();
      sceneRef.current = null;
      setSceneState('suspended');
    };
    const onRestore = () => {
      setWebglReleased(false);
    };
    window.addEventListener(BLOG_EVENTS.WEBGL_RELEASE, onRelease);
    window.addEventListener(BLOG_EVENTS.WEBGL_RESTORE, onRestore);
    return () => {
      window.removeEventListener(BLOG_EVENTS.WEBGL_RELEASE, onRelease);
      window.removeEventListener(BLOG_EVENTS.WEBGL_RESTORE, onRestore);
    };
  }, []);

  // Mount or remount Three.js scene
  useEffect(() => {
    if (webglReleased) return;
    const host = canvasHostRef.current;
    if (!host) return;

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      setSceneState('fallback');
      return;
    }

    const handle = createCelestialScene({
      container: host,
      initialCelestial: themeRef.current.celestial,
      initialVariant: themeRef.current.themeVariant,
      orbitCount: orbits.length,
      onProject: (nodes: ProjectedNode[]) => {
        nodes.forEach((pt, idx) => {
          const el = nodeElsRef.current[idx];
          if (!el) return;
          el.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0)`;
          el.style.opacity = pt.visible ? '1' : '0';
        });
      },
    });

    if (!handle) {
      setSceneState('fallback');
      return;
    }

    sceneRef.current = handle;
    setSceneState('live');

    const onVisibility = () => {
      handle.setPaused(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      handle.dispose();
      sceneRef.current = null;
    };
  }, [orbits.length, webglReleased]);

  useEffect(() => {
    sceneRef.current?.setHoverIndex(hovered);
  }, [hovered]);

  const switchCelestial = useCallback((next: CelestialTheme) => {
    const root = document.documentElement;
    const earthTime = root.getAttribute('data-earth-time') === 'sunset' ? 'sunset' : 'dawn';
    root.classList.add('theme-switching');
    root.setAttribute('data-celestial', next);
    try {
      localStorage.setItem('xc-celestial', next);
    } catch {
      // ignore private browsing quota error
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        'content',
        next === 'rigel' ? '#0B0F17' : earthTime === 'sunset' ? '#FBF7F0' : '#F8FAFC',
      );
    }
    const snapshot = readDomThemeSnapshot();
    setTheme(snapshot);
    sceneRef.current?.setTheme(snapshot.celestial, snapshot.themeVariant);
    dispatchThemeChange(snapshot);
    window.setTimeout(() => root.classList.remove('theme-switching'), 420);
  }, []);

  const info = SITE.celestials[theme.celestial];
  const isLive3D = sceneState === 'live';

  return (
    <section
      className={`chero ${isLive3D ? 'is-live' : 'is-flat'}`}
      aria-label="天体轨道主页"
    >
      {/* WebGL Canvas Host */}
      <div ref={canvasHostRef} className="chero-canvas" aria-hidden="true" />

      {/* Suspended WebGL banner when XC Robot takes over GPU context on homepage */}
      {sceneState === 'suspended' && (
        <div className="chero-suspended">
          <span className="signal-dot" aria-hidden="true" />
          <span>首页 3D 天体已主动释放 WebGL 上下文，显存已让渡给当前工具工作台</span>
        </div>
      )}

      {/* Floating Orbital Navigation Labels (follow projected 3D satellites when live; clean grid in fallback) */}
      <div className="chero-orbits" role="navigation" aria-label="轨道快捷入口">
        {orbits.map((item, idx) => {
          const isHot = hovered === idx;
          const commonProps = {
            className: `chero-node ${isHot ? 'is-hot' : ''}`,
            onMouseEnter: () => setHovered(idx),
            onMouseLeave: () => setHovered(-1),
            onFocus: () => setHovered(idx),
            onBlur: () => setHovered(-1),
            ref: (el: HTMLElement | null) => {
              nodeElsRef.current[idx] = el;
            },
          };

          const inner = (
            <>
              <span className="chero-node-tag">
                <span className="chero-node-idx">0{idx + 1}</span>
                <span className="chero-node-en">{item.labelEn}</span>
              </span>
              <span className="chero-node-card">
                <span className="chero-node-zh">{item.labelZh}</span>
                <span className="chero-node-preview">{item.preview}</span>
                <span className="chero-node-count">{item.countLabel}</span>
              </span>
            </>
          );

          if (item.toolbarAppId) {
            return (
              <button
                key={item.id}
                type="button"
                {...commonProps}
                onClick={() => requestOpenToolbar({ appId: item.toolbarAppId, fullscreen: false })}
              >
                {inner}
              </button>
            );
          }

          return (
            <a key={item.id} href={item.href} {...commonProps}>
              {inner}
            </a>
          );
        })}
      </div>

      {/* Bottom HUD: Dual-Celestial Switcher + Narrative Telemetry */}
      <div className="chero-hud">
        <div className="chero-meta">
          <div className="chero-telemetry">
            <span className="signal-dot" aria-hidden="true" />
            <span>{info.telemetry}</span>
          </div>
          <h1 className="chero-motto">{info.motto}</h1>
          <p className="chero-narrative">{info.narrative}</p>
        </div>

        <div className="chero-controls">
          <div className="chero-switcher" role="group" aria-label="选择天体主题">
            <button
              type="button"
              className={`chero-cel-btn ${theme.celestial === 'earth' ? 'is-active' : ''}`}
              onClick={() => switchCelestial('earth')}
              aria-pressed={theme.celestial === 'earth'}
            >
              <span className="chero-dot is-earth" aria-hidden="true" />
              <span>地球 EARTH</span>
              <small>浅色 · 清晨/夕阳</small>
            </button>
            <button
              type="button"
              className={`chero-cel-btn ${theme.celestial === 'rigel' ? 'is-active' : ''}`}
              onClick={() => switchCelestial('rigel')}
              aria-pressed={theme.celestial === 'rigel'}
            >
              <span className="chero-dot is-rigel" aria-hidden="true" />
              <span>参宿七 RIGEL</span>
              <small>暗色 · 蓝超巨星</small>
            </button>
          </div>

          <div className="chero-quick">
            <button type="button" className="chero-quick-btn" onClick={() => requestOpenCommandPalette()}>
              <span>Ctrl+K 全局搜索 / 指令</span>
            </button>
            <button
              type="button"
              className="chero-quick-btn is-signal"
              onClick={() => requestOpenToolbar({ appId: 'xc-robot', fullscreen: false })}
            >
              <span>拉起 XC Robot 工作台</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
