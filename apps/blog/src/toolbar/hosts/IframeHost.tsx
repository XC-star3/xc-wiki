import { useEffect, useRef, useState } from 'react';
import { createIframeThemeMessage, type IframeSandboxConfig, type ToolbarThemeSnapshot } from '@xc-wiki/toolbar-core';

export function IframeHost({ config, title, theme, onError }: {
  config: IframeSandboxConfig;
  title: string;
  theme: ToolbarThemeSnapshot;
  onError: (error: Error) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const sandbox = config.sandbox ?? 'allow-scripts';
  const origin = sandbox.split(/\s+/).includes('allow-same-origin')
    ? new URL(config.src, document.baseURI).origin : '*';

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => onError(new Error('页面加载超时')), 30_000);
    return () => clearTimeout(timer);
  }, [ready, onError]);

  function sendTheme() {
    if (config.syncTheme) {
      frame.current?.contentWindow?.postMessage(createIframeThemeMessage(theme), origin);
    }
  }
  useEffect(() => { if (ready) sendTheme(); }, [ready, theme, config.syncTheme, origin]);

  return (
    <>
      {!ready && <div className="tb-state" role="status">正在加载 {title}…</div>}
      <iframe ref={frame} className="tb-iframe" title={title} src={config.src}
        sandbox={sandbox} allow={config.allow}
        onLoad={() => ready ? sendTheme() : setReady(true)}
        onError={() => onError(new Error('页面加载失败'))} />
    </>
  );
}
