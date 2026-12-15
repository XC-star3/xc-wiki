import { ToolbarRegistry, type IframeSandboxConfig } from '@xc-wiki/toolbar-core';
import { ROBOSTUDIO_APP_ID } from '../site.config';

export const toolbarRegistry = new ToolbarRegistry();

// 1. The standalone React workbench owns its palette and panel layouts.
toolbarRegistry.register({
  id: ROBOSTUDIO_APP_ID,
  name: 'XC-RoboStudio 工作台',
  shortLabel: 'ROBOSTUDIO',
  description: '查看三维感知和低延迟图传，诊断遥测中断，回放 MCAP 记录。支持 XC.WIKI 分级授权。',
  keywords: ['robot', 'robostudio', 'xc', 'telemetry', 'webrtc', 'whep', 'mcap', '3d', '机器人', '工作台', '现场诊断', '遥测', '回放', '图传'],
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
