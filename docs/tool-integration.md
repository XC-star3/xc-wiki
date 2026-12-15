# XC.WIKI 工具接入指南

工具已有可嵌入的网页、无必填参数的 React 默认组件或自注册的 Web Component 时，在 [registry.ts](../apps/blog/src/toolbar/registry.ts) 增加一项配置就能完成基础接入。独立工具无需安装 `@xc-wiki/toolbar-core`。下面的示例名称和地址仅用于说明，接入时换成实际入口。

## 选择入口

| 已有产物 | `mountMode` | 博客侧准备 |
| --- | --- | --- |
| 可嵌入的网页 | `iframe-sandbox` | 配置 `src`，确认服务允许嵌入且沙箱权限足够 |
| React 默认导出组件 | `react-component` | 确保博客构建时可解析模块，使用兼容的 React 实例 |
| 已注册或可自行注册的自定义元素 | `web-component` | 提供含连字符的标签名，按需导入注册模块 |

工具会出现在标签栏和 `Ctrl+K` 命令面板。`id` 应唯一且稳定，`keywords` 用于搜索，`shortLabel` 控制标签文字。`allowFullscreen` 启用全屏切换，`defaultFullscreen` 控制默认打开方式，`defaultWidth` 是抽屉宽度，单位为像素。使用三维渲染的工具可声明 `requiresWebGL: true`。

### 独立网页

```ts
toolbarRegistry.register({
  id: 'xc-logviewer',
  name: '日志查看器',
  icon: 'terminal',
  mountMode: 'iframe-sandbox',
  src: 'https://log.example.com/',
  allowFullscreen: true,
});
```

默认沙箱为 `allow-scripts`。按页面需要配置 `sandbox` 和 `allow`。也可将 `src` 等页面配置统一放入 `loader: async () => ({ src: '/tools/logs/' })` 的返回值，注册时两种写法任选一种。宿主能处理等待超时和浏览器报告的加载错误。跨域页面的 HTTP 状态和内部异常通常对父页面不可见，`load` 事件不能证明业务功能可用。

主题同步默认关闭。配置 `syncTheme: true` 后，宿主在页面加载和主题变化时发送 `postMessage`，消息仅含展示字段。接收方可参考 [沙箱示例](../apps/blog/public/tools/sandbox-demo.html)。

```json
{
  "type": "blog:theme-change",
  "payload": {
    "celestial": "earth",
    "earthTime": "sunset",
    "colorScheme": "light",
    "themeVariant": "earth-sunset"
  }
}
```

### React 组件

```ts
toolbarRegistry.register({
  id: 'xc-modelviewer',
  name: '模型查看器',
  icon: 'layers',
  keywords: ['模型', '3d'],
  mountMode: 'react-component',
  requiresWebGL: true,
  allowFullscreen: true,
  loader: () => import('@xc/modelviewer'),
});
```

`ReactHost` 默认渲染 `<App />`。组件按容器尺寸布局，样式限定在组件根节点下，卸载时清理自己的定时器、订阅、Worker 和图形资源。只有命名导出时，可在 `loader` 内将其映射为 `{ default: module.Viewer }`。需要额外参数时可使用下文的博客侧适配器。

### Web Component

```ts
toolbarRegistry.register({
  id: 'xc-viewer',
  name: '资源查看器',
  icon: 'layers',
  mountMode: 'web-component',
  tagName: 'xc-viewer',
  attributes: { model: 'demo' },
  themeAttribute: 'scheme',
  loader: () => import('@xc/viewer'),
});
```

如果页面已经注册了该元素，可以省略 `loader`。宿主等待 `customElements.whenDefined()`，先写入字符串属性，再挂载实例。`themeAttribute` 可选，填写工具本身支持的属性名，主题变化时原地更新为 `light` 或 `dark`。关闭后宿主移除节点，工具通过 `disconnectedCallback()` 释放资源。自定义元素注册在该页面内持续有效。

## 何时写博客侧适配器

需要将博客主题、授权服务或窗口回调转换为工具已有的参数时，在 `apps/blog/src/toolbar/adapters/<工具名>/` 编写一个 React 包装组件。只有显式配置 `passHostProps: true` 的注册项会收到 `theme`、`expanded`、`onClose`、`onToggleExpand`。工具本身仍可在其他站点使用。

```tsx
import type { ToolbarAppProps } from '@xc-wiki/toolbar-core';
import Viewer from '@xc/viewer-react';

export default function ViewerAdapter({ theme, onClose }: ToolbarAppProps) {
  return <Viewer dark={theme.colorScheme === 'dark'} onExit={onClose} />;
}
```

在该工具的 React 注册项中加入 `passHostProps: true`，并将 `loader` 指向 `() => import('./adapters/viewer/ViewerAdapter')`。宿主只依赖统一注册契约，工具需要的特殊转换都放在适配器中。

## 页面、窗口和资源生命周期

1. Astro 输出静态多页站点。文章页只提前加载轻量的 `ToolbarBootstrap.astro` 引导脚本。快捷键、带 `data-toolbar-trigger="工具 ID"` 的按钮或 `requestOpenToolbar({ appId })` 触发宿主懒加载。后者供博客组件使用。
2. 引导脚本在首次下载宿主和挂载 React 期间只保留最后一次打开请求。按 `Esc` 或发送 `blog:close-toolbar` 可取消请求。再次按 `Ctrl+K` 或 `Cmd+K` 可取消尚未打开的命令面板。
3. 如果宿主脚本下载失败，浏览器可能在当前页面内缓存失败结果。点击“刷新并重试”会将目标工具和窗口模式或命令面板请求暂存到当前页面的 `history.state`，刷新后先清除记录，再尝试打开一次。再次失败时不会自动刷新。若脚本已下载但 React 首次挂载失败，点击“重试”即可在当前页面重新挂载。
4. `ToolbarShell` 提供搜索、抽屉和全屏。首次打开工具时，`runtime/lifecycle.ts` 选择对应宿主，同一时刻只挂载一个工具。切换工具或关闭窗口后，过期的异步加载结果会被忽略。切换窗口尺寸不会重新加载工具。
5. `requiresWebGL` 由 `runtime/resourceManager.ts` 协调。首页天体 `CelestialHero` 和装备页 `SetupBay3D` 属于博客展示层，各自拥有场景和动画循环。它们通过 `usePageWebGL` 响应 `blog:webgl-release` 和 `blog:webgl-restore`。如果工具先打开，后水合的页面组件会先检查 `data-tool-webgl`，避免重复创建上下文。
6. 切到普通工具、关闭或加载失败都会恢复页面场景。工具模块加载超时为 30 秒，iframe 的页面加载另有 30 秒等待时间。宿主提供重试按钮，React 错误边界隔离组件渲染异常。工具自己的异步任务仍需自行取消或忽略过期结果。
7. 装备页让出 WebGL 或切换到清单时会停止机械臂、过渡动画和排队的选择。恢复 3D 时默认回到货舱总览，清空选中项、图纸面板、忙碌状态和零件高亮。只有点击清单里某张图纸的展开按钮，才会在新场景舱门完全打开后自动抓取指定载荷。中途离开该场景会取消这次选择。

## XC-RoboStudio

[独立源码仓库](https://github.com/XC-star3/XC-RoboStudio) 统一维护工作台和机器人业务代码。博客根目录的 `vendor/robostudio/` 保存版本化的 Core、Studio 和 SHA256SUMS。首次迁移版本为 1.0.1，当前为 1.0.3，协议和档案版本不变。

```text
ToolbarShell → ReactHost → RoboStudioAdapter
                           ├── theme.ts 和 robotAuth.ts
                           └── @xc-robostudio/studio → @xc-robostudio/core
```

以下示例在可用高度为 100dvh 的容器里嵌入工作台。Web 应用使用 React 18.3 或 19，构建时需要保留包内的 Worker 资源。组件支持默认导出和命名导出。

```tsx
import XcRoboStudio from '@xc-robostudio/studio';
import '@xc-robostudio/studio/styles.css';

export default function App() {
  return <div style={{ height: '100dvh' }}><XcRoboStudio mode="embedded" /></div>;
}
```

- [博客适配器](../apps/blog/src/toolbar/adapters/robostudio/RoboStudioAdapter.tsx) 在首次打开时加载，工具 ID 仍为 `xc-robostudio`。宿主负责关闭、抽屉和全屏。切换窗口尺寸或主题时保留同一工作台会话。文章 HTML 可能直接引用工作台样式，工作台 JS 仍按需加载。
- `colorScheme` 和 `themeLabel` 将清晨与夕阳映射为浅色，参宿七映射为深色。工作台自动配色分别使用 Klein 和 Cyber。用户可在设置中任选克莱因蓝、赛博青、工业橙或信号黄，修改仅在本次打开期间生效。
- 若需固定选项，可在适配器传入 `palette="industrial"`、`density="compact"` 或 `viewportTheme="dark"`。只锁定已传入的选项。宿主无需修改内部 CSS 变量或持久化工具外观。
- `authProvider` 将设置面板中的授权入口连接到博客的 `POST /robot/token`。Caddy 将请求转发给内网 Node.js 服务。无 Provider 时隐藏入口。凭据和临时视频地址只保存在内存中，档案中已有的视频地址优先。授权失败可继续使用 Mock。
- 博客默认使用主舞台，保留多窗格、操控与图传和回放，并增加现场诊断。原有 `profile_store_v5` 与 `xc_robostudio_dockview_v2_` 布局键继续生效，窄屏单栏另存。退出 MCAP 回放后恢复原布局，实际设备需手动重连。

### 版本升级与回退

1. 在工具仓库统一更新版本，运行 `pnpm pack:web`。也可以取得同一发布版本的两个 tarball 与 SHA256SUMS。只使用可信来源，校验和用于验证文件一致性。
2. 在博客根目录运行 `pnpm update:robostudio -- ../XC-RoboStudio/release-artifacts`。脚本核对包名、版本、Core 依赖和 SHA-256，替换发布包并更新应用依赖、工作区 Core 覆盖规则与锁文件。正常安装和部署无需此步骤。
3. 运行 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm typecheck`、`pnpm build`。用 `pnpm preview` 验证工具入口、三套主题、旧布局、200 条内置消息及 WebGL 交接。提交同一次升级的所有文件。
4. 回退时用上一版本完整的发布目录再次运行更新命令并复测。保留版本对应的源码和许可证，已发布的版本使用不可变产物。
