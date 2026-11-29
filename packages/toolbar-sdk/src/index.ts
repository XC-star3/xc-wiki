/**
 * @xc-wiki/toolbar-sdk
 * Unified registration contract, two-layer theme synchronization,
 * and WebGL context coordination protocol for on-demand MPA toolbar apps.
 */

export type CelestialTheme = 'earth' | 'rigel';
export type EarthTimeTheme = 'dawn' | 'sunset';
export type ColorScheme = 'light' | 'dark';
export type ThemeVariant = 'earth-dawn' | 'earth-sunset' | 'rigel';

export type ToolbarMountMode =
  | 'react-component'   // Shared runtime & three chunk (e.g. XC Robot Workbench)
  | 'web-component'     // Reserved for future Lynx (<lynx-view>) or Custom Elements
  | 'iframe-sandbox';   // Heterogeneous or independently hosted Web/WASM micro-apps

export interface ToolbarThemeSnapshot {
  celestial: CelestialTheme;
  earthTime: EarthTimeTheme;
  colorScheme: ColorScheme;
  themeVariant: ThemeVariant;
  /**
   * Safety-isolated workbench color scheme:
   * Both earth-dawn and earth-sunset map to crisp high-contrast 'light' (Klein Workbench),
   * preventing warm sunset hues from interfering with E-stop / alert indicator legibility.
   */
  workbenchScheme: ColorScheme;
}

export interface ToolbarAppProps {
  theme: ToolbarThemeSnapshot;
  expanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
}

export type ReactToolbarModule = {
  default: (props: ToolbarAppProps) => unknown;
};

export interface IframeSandboxConfig {
  src: string;
  sandbox?: string;
  allow?: string;
}

export interface WebComponentConfig {
  tagName: string;
  attributes?: Record<string, string>;
}

export interface ToolbarAppManifest {
  id: string;
  name: string;
  shortLabel?: string;
  description: string;
  keywords?: string[];
  icon: 'robot' | 'orbit' | 'terminal' | 'compass' | 'layers';
  mountMode: ToolbarMountMode;
  defaultWidth?: number;
  allowFullscreen?: boolean;
  /**
   * When true and opened on the homepage, the host dispatches `blog:webgl-release`
   * so the 3D celestial scene disposes its WebGL context first (protecting Safari/mobile limits),
   * and dispatches `blog:webgl-restore` once the tool closes.
   */
  requiresWebGL?: boolean;
  loader: () => Promise<ReactToolbarModule | IframeSandboxConfig | WebComponentConfig | unknown>;
}

export const BLOG_EVENTS = {
  THEME_CHANGE: 'blog:theme-change',
  OPEN_TOOLBAR: 'blog:open-toolbar',
  CLOSE_TOOLBAR: 'blog:close-toolbar',
  OPEN_CMDK: 'blog:open-cmdk',
  WEBGL_RELEASE: 'blog:webgl-release',
  WEBGL_RESTORE: 'blog:webgl-restore',
} as const;

export interface OpenToolbarDetail {
  appId?: string;
  fullscreen?: boolean;
}

export function resolveThemeVariant(
  celestial: CelestialTheme,
  earthTime: EarthTimeTheme,
): ThemeVariant {
  if (celestial === 'rigel') return 'rigel';
  return earthTime === 'sunset' ? 'earth-sunset' : 'earth-dawn';
}

export function readDomThemeSnapshot(): ToolbarThemeSnapshot {
  if (typeof document === 'undefined') {
    return {
      celestial: 'earth',
      earthTime: 'dawn',
      colorScheme: 'light',
      themeVariant: 'earth-dawn',
      workbenchScheme: 'light',
    };
  }
  const root = document.documentElement;
  const celestial: CelestialTheme =
    root.getAttribute('data-celestial') === 'rigel' ? 'rigel' : 'earth';
  const earthTime: EarthTimeTheme =
    root.getAttribute('data-earth-time') === 'sunset' ? 'sunset' : 'dawn';
  const colorScheme: ColorScheme = celestial === 'rigel' ? 'dark' : 'light';
  return {
    celestial,
    earthTime,
    colorScheme,
    themeVariant: resolveThemeVariant(celestial, earthTime),
    workbenchScheme: colorScheme,
  };
}

export function dispatchThemeChange(snapshot?: ToolbarThemeSnapshot): void {
  if (typeof window === 'undefined') return;
  const detail = snapshot ?? readDomThemeSnapshot();
  window.dispatchEvent(new CustomEvent<ToolbarThemeSnapshot>(BLOG_EVENTS.THEME_CHANGE, { detail }));
}

export function subscribeThemeChange(listener: (theme: ToolbarThemeSnapshot) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const custom = event as CustomEvent<ToolbarThemeSnapshot>;
    listener(custom.detail ?? readDomThemeSnapshot());
  };
  window.addEventListener(BLOG_EVENTS.THEME_CHANGE, handler);
  return () => window.removeEventListener(BLOG_EVENTS.THEME_CHANGE, handler);
}

export function requestOpenToolbar(detail: OpenToolbarDetail = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenToolbarDetail>(BLOG_EVENTS.OPEN_TOOLBAR, { detail }));
}

export function requestOpenCommandPalette(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(BLOG_EVENTS.OPEN_CMDK));
}

export function createIframeThemeMessage(theme: ToolbarThemeSnapshot) {
  return {
    type: BLOG_EVENTS.THEME_CHANGE,
    payload: theme,
  } as const;
}

export class ToolbarRegistry {
  private readonly apps = new Map<string, ToolbarAppManifest>();

  register(manifest: ToolbarAppManifest): this {
    this.apps.set(manifest.id, manifest);
    return this;
  }

  get(id: string): ToolbarAppManifest | undefined {
    return this.apps.get(id);
  }

  list(): ToolbarAppManifest[] {
    return Array.from(this.apps.values());
  }
}
