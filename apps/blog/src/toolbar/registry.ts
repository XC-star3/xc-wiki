import { ToolbarRegistry, type IframeSandboxConfig } from '@xc-wiki/toolbar-sdk';

export const toolbarRegistry = new ToolbarRegistry();

// 1. Primary native React workbench (shares three.js chunk & Klein Workbench theme tokens)
toolbarRegistry.register({
  id: 'xc-robot',
  name: 'XC Robot 工作台',
  shortLabel: 'XC ROBOT',
  description: '四足与机械臂遥测面板、3D 姿态感知画布与边缘分级鉴权（react-component 模式）',
  keywords: ['robot', 'xc', 'telemetry', 'webrtc', '3d', '机器人', '工作台'],
  icon: 'robot',
  mountMode: 'react-component',
  defaultWidth: 520,
  allowFullscreen: true,
  requiresWebGL: true,
  loader: () => import('@xc-wiki/xc-workbench'),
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
  }),
});
