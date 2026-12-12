import { BLOG_EVENTS } from '@xc-wiki/toolbar-core';

// The DOM flag also covers islands that hydrate after a tool has already opened.
export function setToolWebGL(active: boolean): void {
  const root = document.documentElement;
  if (root.hasAttribute('data-tool-webgl') === active) return;
  root.toggleAttribute('data-tool-webgl', active);
  window.dispatchEvent(new CustomEvent(active ? BLOG_EVENTS.WEBGL_RELEASE : BLOG_EVENTS.WEBGL_RESTORE));
}
