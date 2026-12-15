# XC.WIKI — 个人博客与可扩展工具栏 Monorepo

基于 **Astro 7.4（Pure MPA）+ React Islands + Three.js + Tailwind CSS v4 + Pagefind + Docker Compose + Caddy + Node.js 26 + SQLite** 构建的个人技术博客与可扩展跨端工具栏宿主。

## 核心架构特性

- **纯多页应用（Pure MPA）**：不引入客户端路由（`<ClientRouter />`），文章阅读页默认输出 **0 KB 客户端框架与路由 JS**；可选启用浏览器原生 CSS `@view-transition { navigation: auto; }`。
- **首页按需 3D 天体主题系统**：仅在首页 `client:idle` 水合，提供「**地球（Earth / 浅色）**」与「**参宿七（Rigel / 暗色）**」双天体粒子/刻线交互与 5 轨道导航；支持无 WebGL 或 `prefers-reduced-motion` 自动降级；离开首页自动销毁上下文，首页同页拉起 `XC-RoboStudio` 时通过 `blog:webgl-release` 主动释放显存。
- **双层主题与文章页「清晨 / 夕阳」切换**使用 `data-celestial="earth | rigel"` 和 `data-earth-time="dawn | sunset"`。内联脚本在首帧前恢复外观。XC-RoboStudio 在清晨和夕阳默认使用浅色 Klein，参宿七默认使用深色 Cyber，用户可以在本次工作台会话中调整配色、密度和三维背景。
- **按需懒加载可扩展工具栏 & `Ctrl+K` 全局命令面板**：通过 `@xc-wiki/toolbar-core` 统一注册 `react-component` / `iframe-sandbox` / `web-component` 应用，按下 `Ctrl+K` 或点击入口时才动态 `import()`，融合 Pagefind 静态分片全文搜索与工具一键启动。
- **静态托管与同域服务**由 Caddy 统一提供。Node.js 处理阅读量、点赞和 RoboStudio 分级授权。SQLite 使用独立数据卷，每日自动备份。

## 新增工具

将已有网页、React 默认组件或自定义元素登记到 [工具注册表](apps/blog/src/toolbar/registry.ts)，即可从工具栏和命令面板启动。工具本身无需安装博客依赖。需要主题映射、授权服务等联动时，可以在博客侧增加适配器。

[工具接入指南](docs/tool-integration.md) 提供三种配置示例、生命周期说明、XC-RoboStudio 独立挂载方法和版本升级步骤。首页天体和装备页场景保留在博客展示层，声明 `requiresWebGL` 的工具打开时，页面让出图形上下文，关闭或加载失败后恢复。

## 目录结构

```text
.
├── apps/
│   ├── server/                     # Node.js 26、SQLite 与备份工具
│   └── blog/                       # Astro 7.4 个人博客主站 + 可扩展工具栏宿主
│       ├── src/content/            # Content Layer 集合（notes / works / setup）
│       ├── src/components/celestial/ # 首页按需 3D 天体主题（Earth / Rigel）
│       ├── src/toolbar/            # 工具栏宿主、注册表、Ctrl+K 命令面板与懒加载引导
│       └── astro.config.mjs
├── packages/
│   ├── toolbar-core/               # 工具栏统一注册契约、双层主题同步与 WebGL 生命周期协议
│   └── shared-ui/                  # 设计变量 Token 与零客户端 JS 构建期 MDX 组件
├── vendor/robostudio/              # Core 和 Studio 的版本化发布包与 SHA256SUMS
├── deploy/Caddyfile                # HTTPS、压缩、缓存与路由
├── Dockerfile                      # web 与 api 两个构建目标
├── compose.yaml                    # 容器与持久化卷
├── pnpm-workspace.yaml
└── package.json
```

## 更新 XC-RoboStudio

博客随仓库保存 [XC-RoboStudio](https://github.com/XC-star3/XC-RoboStudio) 的 Core 和 Studio 发布包。首次接入版本为 `1.0.1`，当前为 `1.0.3`。只检出本仓库即可用 `pnpm install --frozen-lockfile` 构建。

在独立仓库运行 `pnpm pack:web`，然后在博客根目录运行以下命令。参数也可以指向下载并核实来源的 Release 文件目录。

```bash
pnpm update:robostudio -- ../XC-RoboStudio/release-artifacts
pnpm test
pnpm typecheck
pnpm build
```

将发布包、校验文件、应用依赖、工作区配置和锁文件一起提交。详见[版本升级与回退](docs/tool-integration.md#版本升级与回退)。

## Docker 部署

使用 Docker Engine 和 Compose 插件，在仓库根目录运行以下命令。已有 `.env` 时请保留原文件。

```bash
cp -n .env.example .env
docker compose up -d --build --wait
```

打开 [本地预览](http://127.0.0.1:8080)。默认只监听本机，机器人签发服务默认关闭。正式上线推荐从阿里云 ACR 拉取同一提交的两个镜像，详见 [Ubuntu 26.04 部署与恢复手册](docs/deployment.md)。

本地源码开发使用 Node.js 26.x 和 pnpm 12.23.0。在两个终端分别运行 `pnpm dev:api` 和 `pnpm dev`，开发服务器自动代理统计和授权请求。

## 常用开发命令

```bash
# 安装全部 Workspace 依赖
pnpm install

# 启动 Astro 7.4 博客开发服务
pnpm --filter blog dev

# 构建静态博客产物与 Pagefind 全文搜索索引
pnpm --filter blog build

# 排查 Astro 7.4 构建期各环节耗时
pnpm --filter blog build -- --timings

# 运行工具宿主和 RoboStudio 接入回归测试
pnpm test

# 类型检查
pnpm typecheck
```

## 开源协议与上游致谢（AGPL-3.0）

本项目代码遵循 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 开源发布。

- 首页 3D 天体视觉语言、刻线/粒子星风 Shader 思路、单色细线排版体系及工程图纸风 Setup 页面设计参考并二次改编自 **[Koimsurai/sora-to-ki](https://github.com/Koimsurai/sora-to-ki)**（AGPL-3.0，Copyright © Koimsurai）。
- 地球 3D 陆地轮廓掩码由公有领域数据 **[Natural Earth](https://www.naturalearthdata.com/)** 生成。
- 本仓库保留上游版权声明与完整 AGPL-3.0 许可证，并在站点全局页脚提供源码获取入口，满足 AGPL-3.0 第 13 条合规要求。
