/**
 * CelestialHero — Homepage On-Demand 3D Celestial Theme & Orbital Navigation
 *
 * Hydrated ONLY on `apps/blog/src/pages/index.astro` via `client:idle`.
 * - Coordinates with `@xc-wiki/toolbar-core` lifecycle events (`blog:webgl-release` / `blog:webgl-restore`)
 *   so launching `XC-RoboStudio` on the homepage safely disposes and later rebuilds the WebGL context.
 * - Falls back automatically to clean static cards on reduced motion, missing WebGL, or narrow touch screens.
 *
 * Adapted from Koimsurai/sora-to-ki (AGPL-3.0) HomeOrbit interaction language.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePageWebGL } from '../usePageWebGL';
import {
  DEFAULT_THEME,
  dispatchThemeChange,
  readDomThemeSnapshot,
  requestOpenToolbar,
  subscribeThemeChange,
  type CelestialTheme,
  type EarthTimeTheme,
  type ToolbarThemeSnapshot,
} from '@xc-wiki/toolbar-core';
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

const COMPACT_TOUCH_QUERY = '(max-width: 768px), (hover: none) and (pointer: coarse)';

export default function CelestialHero({ orbits }: CelestialHeroProps) {
  const [theme, setTheme] = useState<ToolbarThemeSnapshot>(DEFAULT_THEME);
  const [hovered, setHovered] = useState<number>(-1);
  const [sceneState, setSceneState] = useState<'booting' | 'live' | 'fallback'>('booting');
  const [isCompactTouch, setIsCompactTouch] = useState(false);
  const [paused, setPaused] = useState(false);

  const canvasHostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CelestialSceneHandle | null>(null);
  const nodeElsRef = useRef<Array<HTMLElement | null>>([]);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // Sync with external theme toggles (e.g. SiteNav button or CommandPalette)
  useEffect(() => {
    // Hydrate with the static text first. Initialize the scene with the saved theme immediately.
    themeRef.current = readDomThemeSnapshot();
    setTheme(themeRef.current);
    return subscribeThemeChange((next) => {
      setTheme(next);
      sceneRef.current?.setTheme(next.celestial, next.themeVariant);
    });
  }, []);

  // Detect narrow/touch screens after hydration to keep SSR markup consistent
  useEffect(() => {
    const mq = window.matchMedia?.(COMPACT_TOUCH_QUERY);
    if (!mq) return;
    const sync = () => setIsCompactTouch(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  const webglSession = usePageWebGL(sceneRef);

  // Mount or remount Three.js scene
  useEffect(() => {
    if (webglSession === null || document.documentElement.hasAttribute('data-tool-webgl')) return;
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
        if (window.matchMedia?.(COMPACT_TOUCH_QUERY).matches) return;
        nodes.forEach((pt, idx) => {
          const el = nodeElsRef.current[idx];
          if (!el) return;
          el.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0)`;
          el.style.opacity = pt.visible ? '1' : '0';
          el.style.pointerEvents = pt.visible ? 'auto' : 'none';
          el.tabIndex = pt.visible ? 0 : -1;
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
      handle.setPaused(document.hidden || pausedRef.current);
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (sceneRef.current === handle) handle.dispose();
      sceneRef.current = null;
    };
  }, [orbits.length, webglSession]);

  useEffect(() => {
    sceneRef.current?.setPaused(paused || document.hidden);
  }, [paused]);

  // Reset inline orbit transforms/tabIndex when entering compact touch card mode
  useEffect(() => {
    if (!isCompactTouch) return;
    nodeElsRef.current.forEach((el) => {
      if (!el) return;
      el.style.transform = '';
      el.style.opacity = '';
      el.style.pointerEvents = '';
      el.tabIndex = 0;
    });
  }, [isCompactTouch]);

  useEffect(() => {
    sceneRef.current?.setHoverIndex(hovered);
  }, [hovered]);

  const applyTheme = useCallback((next: CelestialTheme, earthTime?: EarthTimeTheme) => {
    const root = document.documentElement;
    const nextTime = earthTime ?? (root.getAttribute('data-earth-time') === 'sunset' ? 'sunset' : 'dawn');
    root.classList.add('theme-switching');
    root.setAttribute('data-celestial', next);
    root.setAttribute('data-earth-time', nextTime);
    try {
      localStorage.setItem('xc-celestial', next);
      localStorage.setItem('xc-earth-time', nextTime);
    } catch {
      // ignore private browsing quota error
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        'content',
        next === 'rigel' ? '#0B0F17' : nextTime === 'sunset' ? '#FBF7F0' : '#F8FAFC',
      );
    }
    const snapshot = readDomThemeSnapshot();
    setTheme(snapshot);
    sceneRef.current?.setTheme(snapshot.celestial, snapshot.themeVariant);
    dispatchThemeChange(snapshot);
    window.setTimeout(() => root.classList.remove('theme-switching'), 420);
  }, []);

  const info = SITE.celestials[theme.celestial];
  const isLive3D = webglSession !== null && sceneState === 'live';
  const showFloatingOrbits = isLive3D && !isCompactTouch;
  const stageModeClass = showFloatingOrbits
    ? 'is-live'
    : sceneState === 'booting' && !isCompactTouch
      ? 'is-booting'
      : 'is-flat';

  return (
    <section
      className={`chero ${stageModeClass} ${isLive3D ? 'has-canvas' : ''} ${isCompactTouch ? 'is-touch-cards' : ''}`}
      aria-label="天体轨道主页"
    >
      {/* WebGL Canvas Host */}
      <div ref={canvasHostRef} className="chero-canvas" aria-hidden="true" />

      {/* Suspended WebGL banner when XC-RoboStudio takes over GPU context on homepage */}
      {webglSession === null && (
        <div className="chero-suspended" role="status">
          <span className="signal-dot" aria-hidden="true" />
          <span>首页 3D 天体已主动释放 WebGL 上下文，显存已让渡给当前工具工作台</span>
        </div>
      )}

      {/* Orbital Navigation Labels (follow projected 3D satellites on desktop; stationary cards on touch/fallback) */}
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
                onClick={() => requestOpenToolbar({ appId: item.toolbarAppId })}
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

      {/* Bottom HUD: Celestial Narrative + Theme Switcher */}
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
              onClick={() => applyTheme('earth')}
              aria-pressed={theme.celestial === 'earth'}
            >
              <span className="chero-dot is-earth" aria-hidden="true" />
              <span>地球 EARTH</span>
              <small>浅色 · 清晨/夕阳</small>
            </button>
            <button
              type="button"
              className={`chero-cel-btn ${theme.celestial === 'rigel' ? 'is-active' : ''}`}
              onClick={() => applyTheme('rigel')}
              aria-pressed={theme.celestial === 'rigel'}
            >
              <span className="chero-dot is-rigel" aria-hidden="true" />
              <span>参宿七 RIGEL</span>
              <small>暗色 · 蓝超巨星</small>
            </button>
          </div>

          <div className="chero-subcontrols">
            {theme.celestial === 'earth' && (
              <div className="chero-tone-group" role="group" aria-label="地球模式阅读色温">
                <button
                  type="button"
                  className={`chero-tone-btn ${theme.earthTime === 'dawn' ? 'is-active' : ''}`}
                  aria-pressed={theme.earthTime === 'dawn'}
                  onClick={() => applyTheme('earth', 'dawn')}
                >
                  清晨 Dawn
                </button>
                <button
                  type="button"
                  className={`chero-tone-btn ${theme.earthTime === 'sunset' ? 'is-active' : ''}`}
                  aria-pressed={theme.earthTime === 'sunset'}
                  onClick={() => applyTheme('earth', 'sunset')}
                >
                  夕阳 Sunset
                </button>
              </div>
            )}

            {showFloatingOrbits && (
              <button
                type="button"
                className="chero-tone-btn"
                onClick={() => setPaused((p) => !p)}
              >
                {paused ? '继续旋转' : '暂停旋转'}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
