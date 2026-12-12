import type { ComponentType } from 'react';

export type CelestialTheme = 'earth' | 'rigel';
export type EarthTimeTheme = 'dawn' | 'sunset';
export type ColorScheme = 'light' | 'dark';
export type ThemeVariant = 'earth-dawn' | 'earth-sunset' | 'rigel';

export interface ToolbarThemeSnapshot {
  celestial: CelestialTheme;
  earthTime: EarthTimeTheme;
  colorScheme: ColorScheme;
  themeVariant: ThemeVariant;
}

export interface ToolbarAppProps {
  theme: ToolbarThemeSnapshot;
  expanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
}

export interface IframeSandboxConfig {
  src: string;
  sandbox?: string;
  allow?: string;
  syncTheme?: boolean;
}

export interface WebComponentConfig {
  tagName: string;
  attributes?: Record<string, string>;
  themeAttribute?: string;
  /** Import a self-registering element. The module's exports aren't consumed. */
  loader?: () => Promise<void | object>;
}

interface ToolMetadata {
  id: string;
  name: string;
  shortLabel?: string;
  description?: string;
  keywords?: string[];
  icon: 'robot' | 'orbit' | 'terminal' | 'compass' | 'layers';
  defaultWidth?: number;
  allowFullscreen?: boolean;
  defaultFullscreen?: boolean;
  requiresWebGL?: boolean;
}

export type ReactToolbarModule<Props = {}> = { default: ComponentType<Props> };

export type ToolbarAppManifest = ToolMetadata & (
  | { mountMode: 'react-component'; passHostProps?: false; loader: () => Promise<ReactToolbarModule> }
  | { mountMode: 'react-component'; passHostProps: true; loader: () => Promise<ReactToolbarModule<ToolbarAppProps>> }
  | ({ mountMode: 'iframe-sandbox'; loader?: never } & IframeSandboxConfig)
  | { mountMode: 'iframe-sandbox'; src?: never; loader: () => Promise<IframeSandboxConfig> }
  | ({ mountMode: 'web-component' } & WebComponentConfig)
);

export type ToolbarMountMode = ToolbarAppManifest['mountMode'];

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
