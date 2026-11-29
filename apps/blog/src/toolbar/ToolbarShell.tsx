import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  BLOG_EVENTS,
  createIframeThemeMessage,
  dispatchThemeChange,
  readDomThemeSnapshot,
  subscribeThemeChange,
  type CelestialTheme,
  type EarthTimeTheme,
  type IframeSandboxConfig,
  type OpenToolbarDetail,
  type ReactToolbarModule,
  type ToolbarAppManifest,
  type ToolbarAppProps,
  type ToolbarThemeSnapshot,
} from '@xc-wiki/toolbar-sdk';
import { toolbarRegistry } from './registry';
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
  openCommandPalette: () => void;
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

  // Drawer state
  const [activeAppId, setActiveAppId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loadingApp, setLoadingApp] = useState(false);
  const [loadedReactComp, setLoadedReactComp] = useState<ComponentType<ToolbarAppProps> | null>(null);
  const [loadedIframeCfg, setLoadedIframeCfg] = useState<IframeSandboxConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const webglReleasedRef = useRef(false);

  // Command palette state
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searchSource, setSearchSource] = useState<'pagefind' | 'fallback' | 'idle'>('idle');
  const pagefindRef = useRef<PagefindModule | null>(null);
  const fallbackIndexRef = useRef<FallbackRecord[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const activeManifest: ToolbarAppManifest | undefined = activeAppId
    ? toolbarRegistry.get(activeAppId)
    : undefined;

  // Keep synced with two-layer theme changes
  useEffect(() => {
    setTheme(readDomThemeSnapshot());
    return subscribeThemeChange((next) => {
      setTheme(next);
      if (iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(createIframeThemeMessage(next), '*');
      }
    });
  }, []);

  const releaseHomepageWebGL = useCallback(() => {
    if (!webglReleasedRef.current) {
      webglReleasedRef.current = true;
      window.dispatchEvent(new CustomEvent(BLOG_EVENTS.WEBGL_RELEASE));
    }
  }, []);

  const restoreHomepageWebGL = useCallback(() => {
    if (webglReleasedRef.current) {
      webglReleasedRef.current = false;
      window.dispatchEvent(new CustomEvent(BLOG_EVENTS.WEBGL_RESTORE));
    }
  }, []);

  const closeToolbar = useCallback(() => {
    setActiveAppId(null);
    setExpanded(false);
    setLoadedReactComp(null);
    setLoadedIframeCfg(null);
    setLoadError(null);
    restoreHomepageWebGL();
  }, [restoreHomepageWebGL]);

  const openToolbar = useCallback(
    async (detail: OpenToolbarDetail = {}) => {
      const targetId = detail.appId ?? apps[0]?.id;
      if (!targetId) return;
      const manifest = toolbarRegistry.get(targetId);
      if (!manifest) return;

      setCmdkOpen(false);
      setActiveAppId(manifest.id);
      setExpanded(Boolean(detail.fullscreen));
      setLoadingApp(true);
      setLoadError(null);
      setLoadedReactComp(null);
      setLoadedIframeCfg(null);

      // Coordinate WebGL memory handoff with homepage 3D scene BEFORE mounting heavy GPU tools
      if (manifest.requiresWebGL) {
        releaseHomepageWebGL();
      } else {
        restoreHomepageWebGL();
      }

      try {
        const mod = await manifest.loader();
        if (manifest.mountMode === 'react-component') {
          const reactMod = mod as ReactToolbarModule;
          setLoadedReactComp(() => reactMod.default as ComponentType<ToolbarAppProps>);
        } else if (manifest.mountMode === 'iframe-sandbox') {
          setLoadedIframeCfg(mod as IframeSandboxConfig);
        } else {
          setLoadError(`mountMode "${manifest.mountMode}" 已预留扩展接口，尚未注册自定义元素适配器。`);
        }
      } catch (err) {
        setLoadError(`工具模块加载失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoadingApp(false);
      }
    },
    [apps, releaseHomepageWebGL, restoreHomepageWebGL],
  );

  const openCommandPalette = useCallback(() => {
    setCmdkOpen(true);
    setQuery('');
    setSelectedIdx(0);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, []);

  useEffect(() => {
    onReady({
      openToolbar: (detail) => void openToolbar(detail),
      openCommandPalette,
    });
  }, [onReady, openToolbar, openCommandPalette]);

  // Global keyboard shortcuts (Ctrl+K / Cmd+K & Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((open) => {
          const next = !open;
          if (next) window.setTimeout(() => inputRef.current?.focus(), 20);
          return next;
        });
      } else if (e.key === 'Escape') {
        if (cmdkOpen) setCmdkOpen(false);
        else if (activeAppId) closeToolbar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cmdkOpen, activeAppId, closeToolbar]);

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
      const hay = `${app.name} ${app.description} ${(app.keywords ?? []).join(' ')}`;
      if (matchText(hay)) {
        list.push({
          id: `tool:${app.id}`,
          group: 'TOOLS',
          title: `打开 ${app.name}`,
          subtitle: app.description,
          meta: app.mountMode.toUpperCase(),
          run: () => void openToolbar({ appId: app.id, fullscreen: false }),
        });
        if (app.allowFullscreen) {
          list.push({
            id: `tool-fs:${app.id}`,
            group: 'TOOLS',
            title: `全屏展开 ${app.name}`,
            meta: 'FULLSCREEN',
            run: () => void openToolbar({ appId: app.id, fullscreen: true }),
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

  const ActiveReactComponent = loadedReactComp;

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
                placeholder="搜索手记全文、启动 XC Robot 工作台或切换天体主题…"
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
              <span>@xc-wiki/toolbar-sdk + Pagefind</span>
            </div>
          </div>
        </div>
      )}

      {/* ── On-Demand Toolbar Drawer / Fullscreen Workbench Host ── */}
      {activeManifest && (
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
                    onClick={() => void openToolbar({ appId: app.id, fullscreen: expanded })}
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
              {loadingApp && <div className="tb-state">正在按需加载 {activeManifest.name} 分片…</div>}
              {loadError && <div className="tb-state is-err">{loadError}</div>}

              {!loadingApp && !loadError && activeManifest.mountMode === 'react-component' && ActiveReactComponent && (
                <ActiveReactComponent
                  theme={theme}
                  expanded={expanded}
                  onToggleExpand={() => setExpanded((v) => !v)}
                  onClose={closeToolbar}
                />
              )}

              {!loadingApp && !loadError && activeManifest.mountMode === 'iframe-sandbox' && loadedIframeCfg && (
                <iframe
                  ref={iframeRef}
                  src={loadedIframeCfg.src}
                  sandbox={loadedIframeCfg.sandbox ?? 'allow-scripts'}
                  allow={loadedIframeCfg.allow}
                  title={activeManifest.name}
                  className="tb-iframe"
                  onLoad={() => {
                    iframeRef.current?.contentWindow?.postMessage(createIframeThemeMessage(theme), '*');
                  }}
                />
              )}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
