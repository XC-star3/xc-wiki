/**
 * SetupBay3D — Interactive 3D Aerospace Payload Bay & Unfolding Blueprint UI
 * Inspired by Koimsurai/sora-to-ki (`src/components/about/Setup.tsx`, AGPL-3.0).
 */

import { useEffect, useRef, useState } from 'react';
import { usePageWebGL } from '../usePageWebGL';
import {
  readDomThemeSnapshot,
  subscribeThemeChange,
  type ToolbarThemeSnapshot,
} from '@xc-wiki/toolbar-core';
import {
  createSetupBayScene,
  type ProjectedBayTag,
  type ProjectedCallout,
  type SchematicKind,
  type SetupBaySceneHandle,
} from './setupBayScene';
import './SetupBay3D.css';

export interface SetupSpecItem {
  partNo: string;
  name: string;
  spec: string;
  region: string;
}

export interface SetupBaySheetData {
  id: string;
  bayNo: number;
  code: string;
  title: string;
  eyebrow: string;
  lede: string;
  scale: string;
  schematic: SchematicKind;
  specs: SetupSpecItem[];
}

interface SetupBay3DProps {
  sheets: SetupBaySheetData[];
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const overview = { selected: -1, unfolded: false, busy: false };

export default function SetupBay3D({ sheets }: SetupBay3DProps) {
  const [theme, setTheme] = useState<ToolbarThemeSnapshot>(() => readDomThemeSnapshot());
  const [{ selected, unfolded, busy }, setPhase] = useState(overview);
  const [hotRegion, setHotRegion] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'bay3d' | 'list'>('bay3d');
  const [webglFailed, setWebglFailed] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SetupBaySceneHandle | null>(null);
  const listSelection = useRef<{ index: number; session: number } | null>(null);
  const tagRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const calloutRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  // Theme sync
  useEffect(() => {
    setTheme(readDomThemeSnapshot());
    return subscribeThemeChange((next) => {
      setTheme(next);
      sceneRef.current?.setTheme(next.themeVariant);
    });
  }, []);

  const webglSession = usePageWebGL(sceneRef);

  // Mount Three.js 3D Payload Bay scene
  useEffect(() => {
    const selection = listSelection.current;
    listSelection.current = null;
    setPhase(overview);
    setHotRegion(null);
    if (viewMode !== 'bay3d' || webglSession === null || document.documentElement.hasAttribute('data-tool-webgl')) return;
    const host = stageRef.current;
    if (!host) return;

    const handle = createSetupBayScene({
      container: host,
      items: sheets.map((s) => ({
        id: s.id,
        schematic: s.schematic,
        specs: s.specs.map((sp) => ({ partNo: sp.partNo, region: sp.region })),
      })),
      initialVariant: themeRef.current.themeVariant,
      initialBay: selection?.session === webglSession ? selection.index : undefined,
      onPhaseChange: (next) => {
        if (sceneRef.current !== handle) return;
        setPhase(next);
        if (!next.unfolded) setHotRegion(null);
      },
      onProject: ({ tags, callouts }: { tags: ProjectedBayTag[]; callouts: ProjectedCallout[] }) => {
        if (sceneRef.current !== handle) return;
        tags.forEach((pt, idx) => {
          const el = tagRefs.current[idx];
          if (!el) return;
          el.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0)`;
          el.style.opacity = pt.visible ? '1' : '0';
          el.style.pointerEvents = pt.visible ? 'auto' : 'none';
          el.tabIndex = pt.visible ? 0 : -1;
        });
        callouts.forEach((c, idx) => {
          const el = calloutRefs.current[idx];
          if (!el) return;
          el.style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0)`;
          el.style.opacity = c.visible ? '1' : '0';
          el.style.pointerEvents = c.visible ? 'auto' : 'none';
          el.tabIndex = c.visible ? 0 : -1;
        });
      },
    });

    if (!handle) {
      setWebglFailed(true);
      setViewMode('list');
      return;
    }

    sceneRef.current = handle;
    return () => {
      if (sceneRef.current === handle) handle.dispose();
      sceneRef.current = null;
    };
  }, [sheets, viewMode, webglSession]);

  useEffect(() => {
    sceneRef.current?.setHotRegion(hotRegion);
  }, [hotRegion]);

  // Keyboard navigation: Esc to stow crate, Left/Right to cycle bays
  useEffect(() => {
    if (viewMode !== 'bay3d') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('#xc-toolbar-portal [role="dialog"]')) return;
      if (e.key === 'Escape' && selected >= 0) {
        sceneRef.current?.closeBay();
      } else if (e.key === 'ArrowRight' && selected >= 0) {
        sceneRef.current?.selectBay((selected + 1) % sheets.length);
      } else if (e.key === 'ArrowLeft' && selected >= 0) {
        sceneRef.current?.selectBay((selected - 1 + sheets.length) % sheets.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, sheets.length, viewMode]);

  const activeSheet = selected >= 0 ? sheets[selected] : null;

  return (
    <div className={`su3d ${viewMode === 'list' ? 'is-list' : ''} ${unfolded ? 'is-unfolded' : ''}`}>
      {/* Header overlay */}
      <header className="su3d-head">
        <div>
          <div className="su3d-title-row">
            <h1>工程装备</h1>
            <span className="su3d-latin">SETUP // 3D PAYLOAD BAY</span>
          </div>
          <p className="su3d-sub">
            点击货舱载荷箱，由机械臂抓取举起并展开可旋转 3D 工程线框蓝图；点选或悬停 BOM 零件表可联动高亮对应子系统。
          </p>
        </div>

        <div className="su3d-head-actions">
          {viewMode === 'bay3d' && selected >= 0 && (
            <button type="button" className="su3d-btn is-signal" onClick={() => sceneRef.current?.closeBay()}>
              放回货舱 (ESC)
            </button>
          )}
          {!webglFailed && (
            <button
              type="button"
              className="su3d-btn"
              onClick={() => setViewMode((m) => (m === 'bay3d' ? 'list' : 'bay3d'))}
            >
              {viewMode === 'bay3d' ? '切换图纸清单' : '返回 3D 货舱'}
            </button>
          )}
        </div>
      </header>

      {viewMode === 'bay3d' ? (
        <div className="su3d-viewport">
          <div ref={stageRef} className="su3d-canvas-host" />

          {webglSession === null && (
            <div className="su3d-suspended" role="status">
              <span className="signal-dot" aria-hidden="true" />
              <span>3D 货舱已让渡 WebGL 上下文给当前工具工作台，关闭工作台后自动恢复</span>
            </div>
          )}

          {busy && (
            <div className="su3d-busy" role="status" aria-live="polite">
              <span className="signal-dot" aria-hidden="true" />
              <span>机械臂调度中…</span>
              <button type="button" className="su3d-skip-btn" onClick={() => sceneRef.current?.skipAnimation()}>
                跳过动画
              </button>
            </div>
          )}

          {/* Projected Crate Callout Tags (Overview mode) */}
          <div key={webglSession} className="su3d-tags" role="navigation" aria-label="货舱载荷选择">
            {sheets.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                className="su3d-tag"
                ref={(el) => {
                  tagRefs.current[idx] = el;
                }}
                onClick={() => sceneRef.current?.selectBay(idx)}
                onMouseEnter={() => sceneRef.current?.setHoverBay(idx)}
                onMouseLeave={() => sceneRef.current?.setHoverBay(-1)}
                onFocus={() => sceneRef.current?.setHoverBay(idx)}
                onBlur={() => sceneRef.current?.setHoverBay(-1)}
              >
                <span className="su3d-tag-stem" aria-hidden="true" />
                <span className="su3d-tag-no">{pad2(s.bayNo)}</span>
                <span className="su3d-tag-name">{s.title}</span>
              </button>
            ))}
          </div>

          {/* Projected 3D Subsystem Callout Pins (Unfolded Blueprint mode) */}
          {activeSheet && (
            <div className="su3d-callouts" role="group" aria-label="子系统标注点">
              {activeSheet.specs.map((sp, idx) => (
                <button
                  key={sp.partNo}
                  type="button"
                  className={`su3d-pin ${hotRegion === sp.region ? 'is-hot' : ''}`}
                  aria-label={`${sp.partNo} ${sp.name}`}
                  aria-pressed={hotRegion === sp.region}
                  ref={(el) => {
                    calloutRefs.current[idx] = el;
                  }}
                  onMouseEnter={() => setHotRegion(sp.region)}
                  onMouseLeave={() => setHotRegion(null)}
                  onFocus={() => setHotRegion(sp.region)}
                  onBlur={() => setHotRegion(null)}
                  onClick={() => setHotRegion((cur) => (cur === sp.region ? null : sp.region))}
                >
                  {sp.partNo}
                </button>
              ))}
            </div>
          )}

          {/* Slide-in BOM Parts Table & Engineering Title Block */}
          <aside className={`su3d-panel ${unfolded && activeSheet ? 'is-open' : ''}`} aria-live="polite">
            {activeSheet && (
              <>
                <div className="su3d-panel-top">
                  <span className="su3d-panel-hint">拖拽画布或点按钮旋转 3D 模型</span>
                  <div className="su3d-pager">
                    <button
                      type="button"
                      aria-label="向左旋转 3D 模型"
                      onClick={() => sceneRef.current?.nudgeRotation(-0.45, 0)}
                    >
                      ↺
                    </button>
                    <button
                      type="button"
                      aria-label="向右旋转 3D 模型"
                      onClick={() => sceneRef.current?.nudgeRotation(0.45, 0)}
                    >
                      ↻
                    </button>
                    {sheets.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => sceneRef.current?.selectBay((selected - 1 + sheets.length) % sheets.length)}
                        >
                          ← 上一舱
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => sceneRef.current?.selectBay((selected + 1) % sheets.length)}
                        >
                          下一舱 →
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="su3d-bom-head">
                  <span>NO</span>
                  <span>PART · SPECIFICATION</span>
                </div>

                <ol className="su3d-bom-list">
                  {activeSheet.specs.map((item) => (
                    <li key={item.partNo}>
                      <button
                        type="button"
                        className={`su3d-bom-row ${hotRegion === item.region ? 'is-hot' : ''}`}
                        aria-pressed={hotRegion === item.region}
                        onMouseEnter={() => setHotRegion(item.region)}
                        onMouseLeave={() => setHotRegion(null)}
                        onFocus={() => setHotRegion(item.region)}
                        onBlur={() => setHotRegion(null)}
                        onClick={() => setHotRegion((cur) => (cur === item.region ? null : item.region))}
                      >
                        <span className="su3d-bom-no">{item.partNo}</span>
                        <span className="su3d-bom-name">{item.name}</span>
                        <span className="su3d-bom-spec">{item.spec}</span>
                      </button>
                    </li>
                  ))}
                </ol>

                <div className="su3d-title-block">
                  <span className="su3d-eyebrow">
                    PAYLOAD {pad2(activeSheet.bayNo)} · {activeSheet.eyebrow}
                  </span>
                  <h2>{activeSheet.title}</h2>
                  <p>{activeSheet.lede}</p>
                  <div className="su3d-tb-meta">
                    <span>DWG {activeSheet.code}</span>
                    <span>
                      SHEET {selected + 1} / {sheets.length} · {activeSheet.scale}
                    </span>
                  </div>
                </div>
              </>
            )}
          </aside>

          {/* Bottom quick bay selector dock */}
          <div className="su3d-dock-wrap">
            <div className="su3d-dock" role="group" aria-label="快捷选择载荷舱">
              {sheets.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  className={`su3d-dock-btn ${selected === idx ? 'is-active' : ''}`}
                  aria-pressed={selected === idx}
                  disabled={busy}
                  onClick={() => (selected === idx ? sceneRef.current?.closeBay() : sceneRef.current?.selectBay(idx))}
                  onMouseEnter={() => sceneRef.current?.setHoverBay(idx)}
                  onMouseLeave={() => sceneRef.current?.setHoverBay(-1)}
                >
                  <span className="su3d-dock-no">{pad2(s.bayNo)}</span>
                  <span>{s.title}</span>
                </button>
              ))}
            </div>
            {sheets.length < 3 && (
              <p className="su3d-dock-standby">
                0{sheets.length + 1}–03 货舱待机，后续添置设备
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="su3d-list-wrap">
          {sheets.map((sheet, idx) => (
            <section key={sheet.id} className="su3d-list-card">
              <div className="su3d-list-head">
                <span className="su3d-eyebrow">
                  PAYLOAD {pad2(sheet.bayNo)} · {sheet.code}
                </span>
                <h2>{sheet.title}</h2>
                <p>{sheet.lede}</p>
              </div>
              <ol className="su3d-bom-list">
                {sheet.specs.map((item) => (
                  <li key={item.partNo} className="su3d-bom-row is-static">
                    <span className="su3d-bom-no">{item.partNo}</span>
                    <span className="su3d-bom-name">{item.name}</span>
                    <span className="su3d-bom-spec">{item.spec}</span>
                  </li>
                ))}
              </ol>
              {!webglFailed && (
                <button
                  type="button"
                  className="su3d-btn is-signal"
                  disabled={webglSession === null}
                  onClick={() => {
                    if (webglSession === null) return;
                    listSelection.current = { index: idx, session: webglSession };
                    setViewMode('bay3d');
                  }}
                >
                  在 3D 货舱中机械臂抓取展开 ↗
                </button>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
