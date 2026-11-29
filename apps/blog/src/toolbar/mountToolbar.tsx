import { createRoot } from 'react-dom/client';
import type { OpenToolbarDetail } from '@xc-wiki/toolbar-sdk';
import ToolbarShell, { type ToolbarController } from './ToolbarShell';

let controllerPromise: Promise<ToolbarController> | null = null;

function ensureMounted(): Promise<ToolbarController> {
  if (controllerPromise) return controllerPromise;

  controllerPromise = new Promise<ToolbarController>((resolve) => {
    let container = document.getElementById('xc-toolbar-portal');
    if (!container) {
      container = document.createElement('div');
      container.id = 'xc-toolbar-portal';
      document.body.appendChild(container);
    }
    const root = createRoot(container);
    root.render(<ToolbarShell onReady={resolve} />);
  });

  return controllerPromise;
}

export async function openToolbar(detail?: OpenToolbarDetail): Promise<void> {
  const ctrl = await ensureMounted();
  ctrl.openToolbar(detail);
}

export async function openCommandPalette(): Promise<void> {
  const ctrl = await ensureMounted();
  ctrl.openCommandPalette();
}
