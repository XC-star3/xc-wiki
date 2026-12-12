import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BLOG_EVENTS,
  dispatchThemeChange,
  readDomThemeSnapshot,
  subscribeThemeChange,
  type CelestialTheme,
  type EarthTimeTheme,
  type OpenToolbarDetail,
  type ToolbarThemeSnapshot,
} from '@xc-wiki/toolbar-core';
import { toolbarRegistry } from './registry';
import { ReactHost, ToolBoundary } from './hosts/ReactHost';
import { IframeHost } from './hosts/IframeHost';
import { WebComponentHost } from './hosts/WebComponentHost';
import { ToolLifecycle, type ToolState } from './runtime/lifecycle';
import './ToolbarShell.css';

interface SearchHit {
  title: string;
  excerpt: string;
  url: string;
  section?: string;
}

interface PaletteAction {
  id: string;
  group: 'TOOLS' | 'SEARCH' | 'NAVIGATE' | 'THEME';
  title: string;
  meta: string;
  subtitle?: string;
  run: () => void;
}

interface FallbackRecord {
  title: string;
  description: string;
  url: string;
  section: string;
  tags?: string[];
}

type PagefindModule = {
  search: (query: string) => Promise<{
    results: Array<{
      data: () => Promise<{ url: string; meta?: { title?: string }; excerpt?: string }>;
    }>;
  }>;
};

export interface ToolbarController {
  openToolbar: (detail?: OpenToolbarDetail) => void;
  openCommandPalette: (toggle?: boolean) => void;
}

interface ToolbarShellProps {
  onReady: (controller: ToolbarController) => void;
}

function applyRootTheme(celestial: CelestialTheme, earthTime?: EarthTimeTheme) {
  const root = document.documentElement;
  const nextTime = earthTime ?? (root.getAttribute('data-earth-time') === 'sunset' ? 'sunset' : 'dawn');
  root.classList.add('theme-switching');
  root.setAttribute('data-celestial', celestial);
  root.setAttribute('data-earth-time', nextTime);
  try {
    localStorage.setItem('xc-celestial', celestial);
    localStorage.setItem('xc-earth-time', nextTime);
  } catch {
    // ignore
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute(
      'content',
      celestial === 'rigel' ? '#0B0F17' : nextTime === 'sunset' ? '#FBF7F0' : '#F8FAFC',
    );
  }
  dispatchThemeChange(readDomThemeSnapshot());
  window.setTimeout(() => root.classList.remove('theme-switching'), 420);
}

export default function ToolbarShell({ onReady }: ToolbarShellProps) {
  const apps = useMemo(() => toolbarRegistry.list(), []);
  const [theme, setTheme] = useState<ToolbarThemeSnapshot>(() => readDomThemeSnapshot());

  const [state, setState] = useState<ToolState | null>(null);
  const [runtime] = useState(() => new ToolLifecycle(setState));
  const [expanded, setExpanded] = useState(false);
  const activeManifest = state?.manifest;
  const closeToolbar = runtime.close;
  useEffect(() => runtime.dispose, [runtime]);

  // Command palette state
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchSource, setSearchSource] = useState<'pagefind' | 'fallback' | 'idle'>('idle');
  const pagefindRef = useRef<PagefindModule | null>(null);
  const fallbackIndexRef = useRef<FallbackRecord[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => subscribeThemeChange(setTheme), []);

  const openToolbar = useCallback((detail: OpenToolbarDetail = {}) => {
    const manifest = detail.appId ? toolbarRegistry.get(detail.appId) : apps[0];
    if (!manifest) return;
    setCmdkOpen(false);
    setExpanded(!!manifest.allowFullscreen && (detail.fullscreen ?? !!manifest.defaultFullscreen));
    runtime.open(manifest);
  }, [apps, runtime]);

  const openCommandPalette = useCallback((toggle = false) => {
    setCmdkOpen(open => toggle ? !open : true);
    setQuery('');
    setSelectedIdx(0);
  }, []);

  useEffect(() => {
    if (cmdkOpen) inputRef.current?.focus();
  }, [cmdkOpen]);

  useEffect(() => {
    onReady({ openToolbar, openCommandPalette });
  }, [onReady, openToolbar, openCommandPalette]);

  // Ctrl+K is handled only by the lightweight bootstrap, including on first load.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (cmdkOpen) setCmdkOpen(false);
      else if (activeManifest) closeToolbar();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(BLOG_EVENTS.CLOSE_TOOLBAR, closeToolbar);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(BLOG_EVENTS.CLOSE_TOOLBAR, closeToolbar);
    };
  }, [cmdkOpen, activeManifest, closeToolbar]);

  // Search Pagefind (production static index) with automatic fallback to /search-index.json (dev server)
  useEffect(() => {
    if (!cmdkOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchHits([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        if (!pagefindRef.current) {
          const pagefindPath = '/pagefind/pagefind.js';
          const pf = (await import(/* @vite-ignore */ pagefindPath)) as PagefindModule;
          pagefindRef.current = pf;
        }
        const res = await pagefindRef.current.search(trimmed);
        const top = await Promise.all(res.results.slice(0, 6).map((r) => r.data()));
        if (!cancelled) {
          setSearchSource('pagefind');
          setSearchHits(
            top.map((item) => ({
              title: item.meta?.title || item.url,
              excerpt: (item.excerpt || '').replace(/<[^>]+>/g, ''),
              url: item.url,
              section: 'PAGEFIND',
            })),
          );
        }
        return;
      } catch {
        // Pagefind bundle only exists after production build; fall back seamlessly to /search-index.json
      }

      try {
        if (!fallbackIndexRef.current) {
          const res = await fetch('/search-index.json');
          if (res.ok) fallbackIndexRef.current = (await res.json()) as FallbackRecord[];
        }
        const records = fallbackIndexRef.current ?? [];
        const needle = trimmed.toLowerCase();
        const hits = records
          .filter(
            (r) =>
              r.title.toLowerCase().includes(needle) ||
              r.description.toLowerCase().includes(needle) ||
              (r.tags ?? []).some((t) => t.toLowerCase().includes(needle)),
          )
          .slice(0, 6);
        if (!cancelled) {
          setSearchSource('fallback');
          setSearchHits(
            hits.map((h) => ({
              title: h.title,
              excerpt: h.description,
              url: h.url,
              section: h.section,
            })),
          );
        }
      } catch {
        if (!cancelled) setSearchHits([]);
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cmdkOpen, query]);

  const actions = useMemo<PaletteAction[]>(() => {
    const q = query.trim().toLowerCase();
    const matchText = (text: string) => !q || text.toLowerCase().includes(q);

    const list: PaletteAction[] = [];

    // 1. Search hits from Pagefind / static index
    for (const hit of searchHits) {
      list.push({
        id: `hit:${hit.url}`,
        group: 'SEARCH',
        title: hit.title,
        subtitle: hit.excerpt,
        meta: hit.section ?? 'PAGE',
        run: () => {
          setCmdkOpen(false);
          window.location.href = hit.url;
        },
      });
    }

    // 2. Registered Toolbar Apps
    for (const app of apps) {
      const hay = `${app.id} ${app.name} ${app.description ?? ''} ${(app.keywords ?? []).join(' ')}`;
      if (matchText(hay)) {
        list.push({
          id: `tool:${app.id}`,
          group: 'TOOLS',
          title: `打开 ${app.name}`,
          subtitle: app.description,
          meta: app.defaultFullscreen ? 'FULLSCREEN' : app.mountMode.toUpperCase(),
          run: () => void openToolbar({ appId: app.id }),
        });
        if (app.allowFullscreen) {
          list.push({
            id: `tool-fs:${app.id}`,
            group: 'TOOLS',
            title: app.defaultFullscreen ? `抽屉模式打开 ${app.name}` : `全屏展开 ${app.name}`,
            meta: app.defaultFullscreen ? 'DRAWER' : 'FULLSCREEN',
            run: () => void openToolbar({ appId: app.id, fullscreen: !app.defaultFullscreen }),
          });
        }
      }
    }

    // 3. Navigation routes
    const routes = [
      { title: '首页 · 双天体轨道门面', meta: '/', href: '/', kw: 'home index 首页 地球 参宿七' },
      { title: '手记 · 技术文章归档', meta: '/notes', href: '/notes', kw: 'notes blog 文章 手记' },
      { title: '作品 · 开源与工程项目', meta: '/works', href: '/works', kw: 'works projects 作品' },
      { title: '装备 · 航天工程蓝图', meta: '/setup', href: '/setup', kw: 'setup hardware 装备 蓝图' },
      { title: '关于 · 站点志与开源合规', meta: '/about', href: '/about', kw: 'about colophon 关于 agpl' },
      { title: 'llms.txt · 大模型全站索引', meta: '/llms.txt', href: '/llms.txt', kw: 'llms ai 索引' },
    ];
    for (const r of routes) {
      if (matchText(`${r.title} ${r.kw}`)) {
        list.push({
          id: `nav:${r.href}`,
          group: 'NAVIGATE',
          title: r.title,
          meta: r.meta,
          run: () => {
            setCmdkOpen(false);
            window.location.href = r.href;
          },
        });
      }
    }

    // 4. Two-layer theme commands
    const themes: Array<{ id: string; title: string; meta: string; kw: string; c: CelestialTheme; t?: EarthTimeTheme }> = [
      { id: 't-dawn', title: '主题：地球 · 清晨（冷纸白 + 克莱因蓝）', meta: 'EARTH-DAWN', kw: 'earth dawn light 浅色 清晨', c: 'earth', t: 'dawn' },
      { id: 't-sunset', title: '主题：地球 · 夕阳（暖米纸 + 落日琥珀）', meta: 'EARTH-SUNSET', kw: 'earth sunset warm 暖色 夕阳', c: 'earth', t: 'sunset' },
      { id: 't-rigel', title: '主题：参宿七（深空暗色 + 蓝超巨星）', meta: 'RIGEL', kw: 'rigel dark 暗色 参宿七', c: 'rigel' },
    ];
    for (const t of themes) {
      if (matchText(`${t.title} ${t.kw}`)) {
        list.push({
          id: t.id,
          group: 'THEME',
          title: t.title,
          meta: t.meta,
          run: () => {
            applyRootTheme(t.c, t.t);
            setCmdkOpen(false);
          },
        });
      }
    }

    return list;
  }, [apps, openToolbar, query, searchHits]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, searchHits.length]);

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => (actions.length ? (i + 1) % actions.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => (actions.length ? (i - 1 + actions.length) % actions.length : 0));
    } else if (e.key === 'Enter' && actions[selectedIdx]) {
      e.preventDefault();
      actions[selectedIdx].run();
    }
  };

  const failTool = useCallback((error: Error) => {
    if (state) runtime.fail(state.manifest, state.revision, error);
  }, [runtime, state]);

  return (
    <>
      {/* ── Ctrl+K Global Command Palette & Pagefind Search ── */}
      {cmdkOpen && (
        <div className="cmdk-backdrop" onClick={() => setCmdkOpen(false)} role="dialog" aria-modal="true" aria-label="全局命令与全文搜索">
          <div className="cmdk-wrap" onClick={(e) => e.stopPropagation()}>
            <div className="cmdk-input-row">
              <span className="cmdk-prompt" aria-hidden="true">&gt;</span>
              <input
                ref={inputRef}
                type="text"
                className="cmdk-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onInputKeyDown}
                placeholder="搜索手记、启动工具或切换天体主题…"
                aria-label="输入搜索词或指令"
              />
              <kbd>ESC</kbd>
            </div>

            <div className="cmdk-list" role="listbox">
              {actions.length === 0 ? (
                <div className="cmdk-empty">未找到匹配的文章或工具指令</div>
              ) : (
                actions.map((item, idx) => {
                  const prevGroup = idx > 0 ? actions[idx - 1].group : null;
                  const showHeading = item.group !== prevGroup;
                  const selected = idx === selectedIdx;
                  return (
                    <div key={item.id}>
                      {showHeading && (
                        <div className="cmdk-group">
                          <span>
                            {item.group === 'SEARCH'
                              ? `FULL-TEXT SEARCH (${searchSource.toUpperCase()})`
                              : item.group}
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`cmdk-item ${selected ? 'is-selected' : ''}`}
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={item.run}
                      >
                        <span className="cmdk-dot" aria-hidden="true" />
                        <span className="cmdk-item-text">
                          <span className="cmdk-item-title">{item.title}</span>
                          {item.subtitle && <span className="cmdk-item-sub">{item.subtitle}</span>}
                        </span>
                        <span className="cmdk-meta">{item.meta}</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="cmdk-foot">
              <span>↑↓ 选择 · ENTER 执行 · ESC 关闭</span>
              <span>@xc-wiki/toolbar-core + Pagefind</span>
            </div>
          </div>
        </div>
      )}

      {/* ── On-Demand Toolbar Drawer / Fullscreen Workbench Host ── */}
      {state && activeManifest && (
        <div className={`tb-layer ${expanded ? 'is-fullscreen' : ''}`} role="dialog" aria-label={activeManifest.name}>
          <div className="tb-scrim" onClick={closeToolbar} aria-hidden="true" />
          <aside
            className="tb-panel"
            style={!expanded && activeManifest.defaultWidth ? { width: `min(${activeManifest.defaultWidth}px, 96vw)` } : undefined}
          >
            <header className="tb-header">
              <div className="tb-tabs" role="tablist" aria-label="已注册工具">
                {apps.map((app) => (
                  <button
                    key={app.id}
                    type="button"
                    role="tab"
                    aria-selected={app.id === activeManifest.id}
                    className={`tb-tab ${app.id === activeManifest.id ? 'is-active' : ''}`}
                    onClick={() => {
                      if (app.id !== activeManifest.id) openToolbar({ appId: app.id, fullscreen: expanded });
                    }}
                  >
                    <span className="tb-tab-dot" aria-hidden="true" />
                    <span>{app.shortLabel ?? app.name}</span>
                  </button>
                ))}
              </div>
              <div className="tb-controls">
                {activeManifest.allowFullscreen && (
                  <button type="button" className="tb-ctrl-btn" onClick={() => setExpanded((v) => !v)}>
                    {expanded ? '抽屉' : '全屏'}
                  </button>
                )}
                <button type="button" className="tb-ctrl-btn" onClick={closeToolbar} aria-label="关闭工具栏">
                  关闭 ✕
                </button>
              </div>
            </header>

            <div className="tb-body">
              {state.status === 'loading' && <div className="tb-state" role="status">正在加载 {activeManifest.name}…</div>}
              {state.status === 'failed' && (
                <div className="tb-state is-err" role="alert">
                  <p>工具加载失败，{state.message}</p>
                  <button type="button" className="tb-ctrl-btn" onClick={() => runtime.open(activeManifest)}>重试</button>
                </div>
              )}
              {state.status === 'ready' && (
                <ToolBoundary key={state.revision} onError={failTool}>
                  {state.tool.kind === 'react' && <ReactHost tool={state.tool} host={{
                    theme, expanded, onClose: closeToolbar,
                    onToggleExpand: () => activeManifest.allowFullscreen && setExpanded(v => !v),
                  }} />}
                  {state.tool.kind === 'frame' && <IframeHost config={state.tool.config}
                    title={activeManifest.name} theme={theme} onError={failTool} />}
                  {state.tool.kind === 'element' && <WebComponentHost config={state.tool.config} theme={theme} />}
                </ToolBoundary>
              )}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
