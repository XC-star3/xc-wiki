import { BLOG_EVENTS, type OpenToolbarDetail, type ToolbarThemeSnapshot } from './contracts';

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
    payload: { celestial: theme.celestial, earthTime: theme.earthTime, colorScheme: theme.colorScheme, themeVariant: theme.themeVariant },
  } as const;
}
