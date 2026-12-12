import { createRoot } from 'react-dom/client';
import ToolbarShell, { type ToolbarController } from './ToolbarShell';

export function mountToolbar(): Promise<ToolbarController> {
  return new Promise((resolve, reject) => {
    let container = document.getElementById('xc-toolbar-portal');
    if (!container) {
      container = document.createElement('div');
      container.id = 'xc-toolbar-portal';
      document.body.appendChild(container);
    }
    const root = createRoot(container, {
      onUncaughtError(error) {
        // Release the failed root before the bootstrap offers a fresh mount.
        queueMicrotask(() => root.unmount());
        reject(error);
      },
    });
    root.render(<ToolbarShell onReady={resolve} />);
  });
}
