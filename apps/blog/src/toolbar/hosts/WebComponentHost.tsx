import { useLayoutEffect, useRef } from 'react';
import type { WebComponentConfig, ToolbarThemeSnapshot } from '@xc-wiki/toolbar-core';

export function WebComponentHost({ config, theme }: {
  config: WebComponentConfig;
  theme: ToolbarThemeSnapshot;
}) {
  const container = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const node = document.createElement(config.tagName);
    for (const [key, value] of Object.entries(config.attributes ?? {})) node.setAttribute(key, value);
    if (config.themeAttribute) node.setAttribute(config.themeAttribute, theme.colorScheme);
    element.current = node;
    container.current!.appendChild(node);
    return () => {
      node.remove();
      element.current = null;
    };
  }, [config]);
  useLayoutEffect(() => {
    if (config.themeAttribute && element.current?.getAttribute(config.themeAttribute) !== theme.colorScheme) {
      element.current?.setAttribute(config.themeAttribute, theme.colorScheme);
    }
  }, [config, theme.colorScheme]);
  return <div ref={container} className="tb-element" />;
}
