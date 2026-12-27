/**
 * WorksSpiral — Interactive 3D Spiral Galaxy Works Stage
 * Adapted from Koimsurai/sora-to-ki (`src/components/about/Works.tsx`, AGPL-3.0).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { requestOpenToolbar, subscribeThemeChange } from '@xc-wiki/toolbar-core';
import {
  buildWorkBodies,
  createWorksSpiral,
  spiralFrameOf,
  type SpiralPalette,
  type WorkLanguageStat,
} from './worksSpiralEngine';
import './WorksSpiral.css';

export interface WorkItemData {
  id: string;
  name: string;
  tagline: string;
  description: string;
  year: number;
  createdAt: string;
  status: 'active' | 'experimental' | 'archived';
  repo?: string;
  homepage?: string;
  stack: string[];
  languages: WorkLanguageStat[];
  commits: number;
  stars: number;
  featured: boolean;
  toolbarAppId?: string;
}

interface WorksSpiralProps {
  works: WorkItemData[];
}

const NEAR_PX = 82;
const GROW_S = 0.95;
const SETTLE_S = 0.45;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function readPalette(): SpiralPalette {
  const cs = getComputedStyle(document.documentElement);
  return {
    inkRgb: cs.getPropertyValue('--ink-rgb').trim() || '15, 23, 42',
    signalRgb: cs.getPropertyValue('--signal-rgb').trim() || '0, 47, 167',
    groundRgb: cs.getPropertyValue('--ground-rgb').trim() || '248, 250, 252',
  };
}

export default function WorksSpiral({ works }: WorksSpiralProps) {
  const bodies = useMemo(() => buildWorkBodies(works), [works]);
  const spiral = useMemo(() => createWorksSpiral(bodies), [bodies]);

  const [selected, setSelected] = useState<number>(Math.max(0, works.length - 1));
  const [hovered, setHovered] = useState<number>(-1);
  const [viewMode, setViewMode] = useState<'spiral' | 'grid'>('spiral');

  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<Array<HTMLLIElement | null>>([]);
  const paletteRef = useRef<SpiralPalette>({
    inkRgb: '15, 23, 42',
    signalRgb: '0, 47, 167',
    groundRgb: '248, 250, 252',
  });
  const activeRef = useRef({ selected, hovered });
  activeRef.current = { selected, hovered };

  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 780px), (hover: none) and (pointer: coarse)');
    if (mq?.matches) setViewMode('grid');
  }, []);

  useEffect(() => {
    if (viewMode !== 'spiral' || works.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('#xc-toolbar-portal [role="dialog"], dialog[open]')) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'ArrowRight') {
        setSelected((s) => (s + 1) % works.length);
      } else if (e.key === 'ArrowLeft') {
        setSelected((s) => (s - 1 + works.length) % works.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewMode, works.length]);

  useEffect(() => {
    paletteRef.current = readPalette();
    return subscribeThemeChange(() => {
      window.requestAnimationFrame(() => {
        paletteRef.current = readPalette();
      });
    });
  }, []);

  useEffect(() => {
    if (viewMode !== 'spiral') return;
    const box = boxRef.current;
    const cv = canvasRef.current;
    const ctx = cv?.getContext('2d');
    if (!box || !cv || !ctx) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let pointer: [number, number] | null = null;
    let lastPositions: [number, number][] = [];

    const onMove = (e: PointerEvent) => {
      const r = box.getBoundingClientRect();
      pointer = [e.clientX - r.left, e.clientY - r.top];
    };
    const onLeave = () => {
      pointer = null;
      setHovered(-1);
    };
    const onClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('a, button, .wk-inspector')) return;
      const r = box.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      let best = NEAR_PX;
      let hit = -1;
      lastPositions.forEach(([x, y], i) => {
        const d = Math.hypot(px - x, py - y);
        if (d < best) {
          best = d;
          hit = i;
        }
      });
      if (hit >= 0) setSelected(hit);
    };

    box.addEventListener('pointermove', onMove, { passive: true });
    box.addEventListener('pointerleave', onLeave);
    box.addEventListener('click', onClick);

    let raf = 0;
    let last = 0;
    let start = -1;

    const frame = (now: number) => {
      if (document.hidden && !reduce) {
        raf = 0;
        return;
      }
      if (!reduce) raf = requestAnimationFrame(frame);
      if (start < 0) start = now;
      const dt = last ? Math.min(0.08, (now - last) / 1000) : 0.016;
      last = now;
      const t = reduce ? 0 : (now - start) / 1000;
      const grow = reduce ? 1 : Math.min(1, easeOut(Math.min(1, t / GROW_S)));
      const settle = reduce ? 1 : Math.min(1, Math.max(0, (t - GROW_S) / SETTLE_S));

      const w = Math.max(box.clientWidth, 300);
      const h = Math.max(box.clientHeight, 360);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      lastPositions = spiral.positions(w, h, t);
      let near = activeRef.current.hovered;
      if (near < 0 && pointer) {
        const [px, py] = pointer;
        let best = NEAR_PX;
        lastPositions.forEach(([x, y], i) => {
          const d = Math.hypot(px - x, py - y);
          if (d < best) {
            best = d;
            near = i;
          }
        });
      }

      const active = near >= 0 ? near : activeRef.current.selected;
      const placed = spiral.draw(ctx, paletteRef.current, { w, h, t, dt: reduce ? -1 : dt, active, grow, settle });
      const { cx, cy } = spiralFrameOf(w, h);

      const sizes = placed.map((_, i) => {
        const el = labelsRef.current[i];
        return el ? { w: el.offsetWidth, h: el.offsetHeight } : null;
      });

      placed.forEach((p, i) => {
        const el = labelsRef.current[i];
        const size = sizes[i];
        if (!el || !size) return;
        const dx = p.x - cx;
        const dy = p.y - cy;
        const d = Math.hypot(dx, dy) || 1;
        const right = dx >= 0;
        let lx = p.x + (dx / d) * p.reach + (right ? 0 : -size.w);
        let ly = p.y + (dy / d) * p.reach - size.h / 2;
        if (i === 0) {
          lx = p.x - size.w / 2;
          ly = p.y - p.reach - size.h;
        }
        lx = Math.max(14, Math.min(w - size.w - 14, lx));
        const minTop = w > 780 ? 205 : 16;
        ly = Math.max(minTop, Math.min(h - size.h - 20, ly));
        el.classList.toggle('is-left', i !== 0 && !right);
        el.classList.toggle('is-on', i === active);
        el.style.transform = `translate3d(${lx.toFixed(1)}px, ${ly.toFixed(1)}px, 0)`;
        el.style.opacity = String(p.appear * (active < 0 || i === active ? 1 : 0.72));
      });
    };

    const scheduleReduced = () => {
      if (reduce) frame(performance.now());
    };
    const onVisibility = () => {
      if (!document.hidden && !reduce && !raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (reduce) {
      box.addEventListener('pointermove', scheduleReduced, { passive: true });
      box.addEventListener('click', scheduleReduced);
      const ro = new ResizeObserver(scheduleReduced);
      ro.observe(box);
      frame(performance.now());
      return () => {
        ro.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
        box.removeEventListener('pointermove', scheduleReduced);
        box.removeEventListener('click', scheduleReduced);
        box.removeEventListener('pointermove', onMove);
        box.removeEventListener('pointerleave', onLeave);
        box.removeEventListener('click', onClick);
      };
    }

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      box.removeEventListener('pointermove', onMove);
      box.removeEventListener('pointerleave', onLeave);
      box.removeEventListener('click', onClick);
    };
  }, [spiral, viewMode, selected, hovered]);

  const currentWork = works[selected] ?? works[0];

  return (
    <div className={`wk-stage ${viewMode === 'grid' ? 'is-grid' : ''}`}>
      <header className="wk-head">
        <div>
          <div className="wk-title-row">
            <h1>作品</h1>
            <span className="wk-latin">WORKS // ORBITAL SPIRAL</span>
          </div>
          <p className="wk-sub">
            从内圈原点向外生长的螺旋航线。每颗天体由代码量、语言族与星标生成；悬停或点击即可展开 3D 粒子星体。
          </p>
        </div>

        <button
          type="button"
          className="wk-mode-btn"
          onClick={() => setViewMode((m) => (m === 'spiral' ? 'grid' : 'spiral'))}
        >
          {viewMode === 'spiral' ? '切换列表视图' : '返回 3D 螺旋星图'}
        </button>
      </header>

      {viewMode === 'spiral' ? (
        <div className="wk-spiral" ref={boxRef}>
          <div className="wk-canvas-stage">
            <canvas ref={canvasRef} className="wk-canvas" aria-hidden="true" />

            <ol className="wk-labels">
              {works.map((w, i) => (
                <li
                  key={w.id}
                  className="wk-label"
                  ref={(el) => {
                    labelsRef.current[i] = el;
                  }}
                >
                  <button
                    type="button"
                    className="wk-label-btn"
                    aria-pressed={selected === i}
                    onMouseEnter={() => setHovered(i)}
                    onMouseLeave={() => setHovered(-1)}
                    onFocus={() => {
                      setHovered(i);
                      setSelected(i);
                    }}
                    onBlur={() => setHovered(-1)}
                    onClick={() => setSelected(i)}
                  >
                    <span className="wk-label-name">
                      {w.name}
                      {i === 0 && <em>ORIGIN</em>}
                    </span>
                    <span className="wk-label-meta">
                      {w.createdAt} · ★ {w.stars}
                    </span>
                    <span className="wk-label-tag">{w.tagline}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>

          {/* Bottom-left astronomical legend */}
          <ul className="wk-legend" aria-hidden="true">
            <li>大小 · 代码量</li>
            <li>地貌 · 主语言族</li>
            <li>行星环 · 辅语言</li>
            <li>卫星 · GitHub ★</li>
            <li>悬停 / 点击 · 展开 3D 星体</li>
          </ul>

          {/* Bottom-right active work telemetry card */}
          {currentWork && (
            <aside className="wk-inspector" aria-live="polite">
              <div className="wk-ins-head">
                <span className="signal-dot" aria-hidden="true" />
                <span className="wk-ins-code">
                  BODY 0{selected + 1} / 0{works.length} · {currentWork.createdAt}
                </span>
                <span className="wk-ins-stars">★ {currentWork.stars}</span>
                {works.length > 1 && (
                  <div className="wk-ins-nav">
                    <button
                      type="button"
                      className="wk-ins-arrow"
                      aria-label="上一个作品"
                      onClick={() => setSelected((s) => (s - 1 + works.length) % works.length)}
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="wk-ins-arrow"
                      aria-label="下一个作品"
                      onClick={() => setSelected((s) => (s + 1) % works.length)}
                    >
                      →
                    </button>
                  </div>
                )}
              </div>

              <h2 className="wk-ins-name">{currentWork.name}</h2>
              <p className="wk-ins-desc">{currentWork.description}</p>

              <div className="wk-ins-stack">
                {currentWork.stack.map((s) => (
                  <span key={s}>{s}</span>
                ))}
              </div>

              <div className="wk-ins-actions">
                {currentWork.toolbarAppId && (
                  <button
                    type="button"
                    className="wk-ins-btn is-primary"
                    onClick={() => requestOpenToolbar({ appId: currentWork.toolbarAppId })}
                  >
                    <span className="signal-dot" aria-hidden="true" />
                    <span>拉起在线工作台</span>
                  </button>
                )}
                {currentWork.repo && (
                  <a href={currentWork.repo} target="_blank" rel="noopener noreferrer" className="wk-ins-btn">
                    GitHub ↗
                  </a>
                )}
                {currentWork.homepage && (
                  <a href={currentWork.homepage} target="_blank" rel="noopener noreferrer" className="wk-ins-btn">
                    访问站点 ↗
                  </a>
                )}
              </div>
            </aside>
          )}
        </div>
      ) : (
        <div className="wk-grid-wrap">
          {works.map((item, idx) => (
            <article key={item.id} className="wk-card">
              <div className="wk-card-meta">
                <span>0{idx + 1}</span>
                <span>{item.createdAt}</span>
                <span>★ {item.stars}</span>
              </div>
              <h2>{item.name}</h2>
              <p className="wk-card-tag">{item.tagline}</p>
              <p className="wk-card-desc">{item.description}</p>
              <div className="wk-ins-stack">
                {item.stack.map((s) => (
                  <span key={s}>{s}</span>
                ))}
              </div>
              <div className="wk-ins-actions">
                {item.toolbarAppId && (
                  <button
                    type="button"
                    className="wk-ins-btn is-primary"
                    onClick={() => requestOpenToolbar({ appId: item.toolbarAppId })}
                  >
                    拉起在线工作台
                  </button>
                )}
                {item.repo && (
                  <a href={item.repo} target="_blank" rel="noopener noreferrer" className="wk-ins-btn">
                    GitHub ↗
                  </a>
                )}
                {item.homepage && (
                  <a href={item.homepage} target="_blank" rel="noopener noreferrer" className="wk-ins-btn">
                    访问站点 ↗
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
