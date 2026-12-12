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

```text
apps/blog/src/toolbar  →  @xc-wiki/toolbar-core
  └─ adapters/robostudio/RoboStudioAdapter
       ├─ theme.ts 和 edgeAuth.ts  →  博客主题与 ESA 服务
       └─ @xc-wiki/xc-workbench  →  @xc-wiki/xc-core
```

在提供可用宽高的 React 容器中，直接挂载默认组件即可独立使用。

```tsx
import XcRoboStudio from '@xc-wiki/xc-workbench';

export default function App() {
  return <div style={{ height: '100dvh' }}><XcRoboStudio /></div>;
}
```

- 默认使用 Mock 仿真，跟随系统深浅色。没有 `requestToken` 时隐藏宿主授权入口，保留档案配置和本地回放。`initialTransport="replay"` 可直接打开回放模式。
- 博客使用 [RoboStudioAdapter](../apps/blog/src/toolbar/adapters/robostudio/RoboStudioAdapter.tsx) 注入 `colorScheme`、`themeLabel`、`authLabel`、`requestToken` 和窗口回调。清晨与夕阳映射为浅色，参宿七映射为深色。`mode="embedded"` 时由工具栏绘制窗口按钮。
- 本地预览没有 ESA 服务时仍可使用 Mock 仿真。授权请求失败、返回的权限等级不匹配或凭证已过期时，适配器会报告错误，不会用模拟凭证替代边缘授权。
- 注册 ID 为 `xc-robostudio`。原文章 URL、设备标识、`profile_store_v5` 和 `xc_robostudio_dockview_v2_` 布局键保持兼容。选择 MCAP 时自动应用回放布局，退出后恢复此前的非回放布局。
- Mock 直接提供结构化数据。Foxglove 和 MCAP 走单一解码路径，Worker 不可用时在主线程异步处理。三维场景直接消费解码结果，仪表默认每 100 毫秒合并一次更新。回放首帧包含起始时间戳的全部消息，连续播放使用左开右闭区间，公开的 `emitWindow()` 保留闭区间查询。

### 后续迁移

1. 在独立 `XC-RoboStudio` 仓库确认组件和核心包的公开接口、React 兼容版本、样式作用域与 Worker 资源路径。
2. 版本化发布后，在博客安装对应版本，替换适配器及授权类型的导入。计划包名为 `@xc-robostudio/studio` 和 `@xc-robostudio/core`，当前构建仍使用本地工作区包。
3. 运行 `pnpm test`、`pnpm typecheck`、`pnpm build`。在 `pnpm preview` 中核对独立挂载、旧档案、三套主题、布局恢复、200 条示例消息和 WebGL 交接。确认没有其他调用方后再移除本地重复实现。

## 本次重构的构建记录

以下是同一工作区改造前后生产构建的独立 JS 分片字节数，已压缩代码，未使用 gzip 或 Brotli。共享代码可能在构建时移动到其他分片，单个分片的差值不能代表页面总下载量。

| 分片 | 改造前 | 改造后 | 变化 |
| --- | ---: | ---: | ---: |
| `ToolbarBootstrap` | 2,795 | 3,912 | +1,117 |
| `mountToolbar` | 11,167 | 13,775 | +2,608 |
| `CelestialHero` | 24,447 | 23,423 | −1,024 |
| React DOM 客户端 | 211,109 | 211,109 | 0 |
| `three.module` | 509,550 | 509,550 | 0 |
| 工作台入口，现为 `RoboStudioAdapter` | 548,785 | 552,208 | +3,423 |
| `telemetry.worker` | 74,693 | 74,702 | +9 |

本次构建另有 `usePageWebGL` 564 字节、`messaging` 404 字节和 `site.config` 1,014 字节等共享分片。三篇文章的静态 HTML 都只直接引用 `ToolbarBootstrap` 这一份外部 JS，没有 React 岛屿，也没有预加载工作台或 Three.js 的 JS 分片。页面会直接加载 `mountToolbar` 和 `RoboStudioAdapter` 的样式表。Vite 仍会提示 Three.js 与工作台入口超过 500 kB。
