import { BLOG_EVENTS, type CelestialTheme, type EarthTimeTheme, type ThemeVariant, type ToolbarThemeSnapshot, type ColorScheme } from './contracts';

export function resolveThemeVariant(
  celestial: CelestialTheme,
  earthTime: EarthTimeTheme,
): ThemeVariant {
  if (celestial === 'rigel') return 'rigel';
  return earthTime === 'sunset' ? 'earth-sunset' : 'earth-dawn';
}

export const DEFAULT_THEME: ToolbarThemeSnapshot = {
  celestial: 'earth',
  earthTime: 'dawn',
  colorScheme: 'light',
  themeVariant: 'earth-dawn',
};

export function readDomThemeSnapshot(): ToolbarThemeSnapshot {
  if (typeof document === 'undefined') return { ...DEFAULT_THEME };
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
