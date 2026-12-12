import { ToolbarRegistry, type IframeSandboxConfig } from '@xc-wiki/toolbar-core';
import { ROBOSTUDIO_APP_ID } from '../site.config';

export const toolbarRegistry = new ToolbarRegistry();

// 1. Primary native React workbench (shares three.js chunk & Klein Workbench theme tokens)
toolbarRegistry.register({
  id: ROBOSTUDIO_APP_ID,
  name: 'XC-RoboStudio 工作台',
  shortLabel: 'ROBOSTUDIO',
  description: 'WebGL2 3D 感知、WHEP 低延迟图传、MCAP 按需回放与 ESA 边缘分级鉴权（react-component 模式）',
  keywords: ['robot', 'robostudio', 'xc', 'telemetry', 'webrtc', 'whep', 'mcap', '3d', '机器人', '工作台'],
  icon: 'robot',
  mountMode: 'react-component',
  defaultWidth: 1160,
  allowFullscreen: true,
  defaultFullscreen: true,
  requiresWebGL: true,
  passHostProps: true,
  loader: () => import('./adapters/robostudio/RoboStudioAdapter'),
});

// 2. Reference iframe-sandbox micro-app demonstrating postMessage theme synchronization
toolbarRegistry.register({
  id: 'orbital-sandbox',
  name: '沙箱工具演示（iframe-sandbox）',
  shortLabel: 'SANDBOX',
  description: '展示异构微应用隔离挂载与 postMessage 双层主题实时同步（iframe-sandbox 模式）',
  keywords: ['iframe', 'sandbox', 'demo', 'wasm', '沙箱', '微应用'],
  icon: 'orbit',
  mountMode: 'iframe-sandbox',
  defaultWidth: 440,
  allowFullscreen: true,
  requiresWebGL: false,
  loader: async (): Promise<IframeSandboxConfig> => ({
    src: '/tools/sandbox-demo.html',
    sandbox: 'allow-scripts',
    syncTheme: true,
  }),
});
