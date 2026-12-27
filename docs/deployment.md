# XC.WIKI 部署与恢复

推荐在 GitHub Actions 构建镜像，杭州 ECS 只拉取和运行镜像。服务器只需 Docker Engine 和 Compose 插件。Caddy 处理 HTTPS、静态文件、压缩、缓存和自定义 404，Node.js 26 提供同域服务，SQLite 从空库开始计数。

## 1. 先在本地预览

在仓库根目录执行以下命令。已有 `.env` 时跳过复制。

```bash
cp -n .env.example .env
docker compose config -q
docker compose up -d --build --wait
docker compose ps
```

访问 [本地首页](http://127.0.0.1:8080)。预览默认只绑定本机，使用 HTTP。只有在一次性测试环境才运行 `node deploy/smoke.mjs`，它会写入测试计数并假设工作台授权未启用。

源码开发可使用 Node.js 26.x 和 pnpm 12.23.0。执行 `pnpm install --frozen-lockfile`，在两个终端分别启动 `pnpm dev:api` 与 `pnpm dev`。仅开发时使用本机 3000 端口和 `.data/` 数据目录。`pnpm build` 同时生成 Astro 站点和 Pagefind 索引。

## 2. 在 ACR 和 GitHub 配置镜像发布

1. 在[阿里云容器镜像服务](https://cr.console.aliyun.com/)选择杭州地域，创建命名空间和两个镜像仓库 `xc-wiki-web`、`xc-wiki-api`。使用实例控制台提供的公网 Registry 地址。登录名和仓库凭据见 [ACR 推送与拉取说明](https://help.aliyun.com/zh/acr/user-guide/use-a-container-registry-personal-edition-instance-to-push-and-pull-images)。
2. 打开 GitHub 仓库的 **Settings → Secrets and variables → Actions**。在 Variables 和 Secrets 中分别配置下表内容。
3. 推送到 `main` 或从 Actions 在 `main` 上手动运行 **Verify and publish XC.WIKI**。先完成测试和临时 Compose 验证，再为两个镜像分别发布 `linux/amd64` 和 `linux/arm64`。未填写 Registry 或命名空间时，工作流只验证。拉取请求只做验证。
4. 确认两个发布任务均成功。每个镜像包含完整提交 SHA 和 `latest` 两个标签。上线时使用相同的完整 SHA，避免两次推送之间切到不同版本。

| GitHub 类型 | 名称 | 填写方式 |
|---|---|---|
| Variable | `ACR_REGISTRY` | ACR 公网主机名，省略协议、路径和末尾斜线 |
| Variable | `ACR_NAMESPACE` | 两个仓库共用的命名空间 |
| Secret | `ACR_USERNAME`、`ACR_PASSWORD` | 有权推送上述两个镜像的 ACR 登录凭据 |
| Variable | `SITE_URL` | 默认 `https://xc.wiki`，用于规范链接、站点地图、RSS 和 llms.txt |
| Variable | `PUBLIC_ICP_NUMBER` | 默认 `琼ICP备2026017847号-1`，如需覆盖可填写新的网站备案号（含网站序号） |
| Variable | `PUBLIC_GISCUS_REPO`、`PUBLIC_GISCUS_REPO_ID`、`PUBLIC_GISCUS_CATEGORY`、`PUBLIC_GISCUS_CATEGORY_ID` | 可选，来自 [Giscus](https://giscus.app/)，默认分类 Announcements |

公开参数在构建时写入静态站。使用 ACR 时修改 GitHub Variables 后重新构建并拉取 web 镜像。使用本地构建时在仓库根目录的 `.env` 中配置后执行 `docker compose up -d --build --wait`。预构建镜像不会读取 ECS 上后改的公开参数。请在正式发布前填写实际备案号，并检查页脚的[工信部链接](https://beian.miit.gov.cn/)。

## 3. 准备 Ubuntu 26.04 ECS

先确认磁盘空间、端口使用情况与现有容器。已有 Docker Engine 和 Compose 插件时可跳过安装。空白 Ubuntu 主机可以按照 [Docker 官方安装指南](https://docs.docker.com/engine/install/ubuntu/)配置软件源。

```bash
df -h /
free -h
sudo ss -lnt
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker compose version
```

- 将 `xc.wiki` 的 `@` A 记录指向 ECS 公网 IPv4。只在 IPv6 可达时保留 AAAA 记录。
- 确认 ECS 安全组和主机防火墙允许 TCP 80、443，且没有其他服务占用。管理端口按现有运维策略限制来源。API 和内部检查端口不映射到主机。
- 生产域名生效后，Caddy 会[自动申请和续期证书](https://caddyserver.com/docs/automatic-https)。保留 `caddy_data` 和 `caddy_config` 卷，减少不必要的重复签发。当前配置只服务主域名。
- 该服务器按公网出流量计费，建议在阿里云控制台配置流量和费用告警。

## 4. 首次上线

将与镜像同一提交的 `compose.yaml` 和 `.env.example` 放在服务器 `/opt/xc-wiki/`。使用预构建镜像时无需上传源码或安装 pnpm。以下命令在这个目录中执行。

```bash
cd /opt/xc-wiki
umask 077
cp -n .env.example .env
chmod 600 .env
nano .env
```

将下列占位内容替换为实际 Registry、命名空间及已经发布的完整提交 SHA。`IMAGE_PREFIX` 末尾是 `xc-wiki`，Compose 会自行拼接 `-web` 和 `-api`。

```dotenv
SITE_ADDRESS=xc.wiki
HTTP_BIND=80
HTTPS_BIND=443
IMAGE_PREFIX=<Registry主机名>/<命名空间>/xc-wiki
IMAGE_TAG=<完整提交SHA>
```

机器人授权默认关闭，不影响模拟工作台或静态页面。需要使用时，仅在服务器的私有 `.env` 中配置 `ROBOT_SIGNING_SECRET`，启用运动控制还需独立的 `ROBOT_CONTROL_PASSPHRASE`。`ROBOT_WEBRTC_URL` 可选。不要把这些值放进公开构建参数或提交到 Git。服务端配置改变后执行 `sudo docker compose up -d --no-build --pull never --wait api`。预览环境请保持这些变量为空。

```bash
read -rp 'ACR Registry 主机名 ' REGISTRY
read -rp 'ACR 登录名 ' ACR_USER
sudo docker login "$REGISTRY" --username "$ACR_USER"
sudo docker compose config -q
sudo docker compose pull
sudo docker compose up -d --no-build --pull never --wait --wait-timeout 120
sudo docker compose ps
curl -I https://xc.wiki/
curl -fsS https://xc.wiki/stats/astro-pure-mpa-architecture
```

首次签发可能需要等待 DNS 生效。若证书未就绪，先查 `sudo docker compose logs --tail 100 web`，核对解析、端口和系统时间。两项内部健康检查只验证静态文件及数据库可读，仍需单独检查公网 HTTPS。

| 请求 | 作用 |
|---|---|
| `GET /stats/:slug` | 读取文章计数，未记录时为零 |
| `POST /stats/:slug` | 空请求或 `{"action":"view"}` 增加阅读量，`{"action":"like"}` 增加点赞 |
| `POST /robot/token` | 由工作台设置面板调用。未配置签名时返回 503 |
| `GET /health` | 仅在 API 容器内检查服务和数据库，公网返回 404 |

在浏览器检查手记计数、搜索、RoboStudio 的四套主题和设置面板中的分级授权。访问不存在的页面应返回自定义 404。API 暂停时文章仍能打开，计数隐藏，工作台可使用本地仿真。

## 5. 更新、回滚和监控

更新前记下原提交 SHA 并手动备份。同步新版本的 Compose 文件，保持项目名 `xc-wiki` 不变，修改 `.env` 的 `IMAGE_TAG` 后执行以下命令。

```bash
sudo docker compose config -q
sudo docker compose pull
sudo docker compose up -d --no-build --pull never --wait --wait-timeout 120
sudo docker compose ps
sudo docker compose logs --tail 80
sudo docker stats --no-stream
```

拉取失败时保留当前运行版。回滚时恢复上一版 Compose 和 SHA，再执行同一组命令。两个容器的内存上限分别为 256 MiB 和 384 MiB，日志各保留 3 个 10 MiB 文件。进程退出后按 `unless-stopped` 策略重启。健康检查失败但进程还在时，应查看日志并排查。维护可使用 `sudo docker compose stop`，不要使用会删除数据卷的 `down -v`。

## 6. SQLite 备份与恢复

统计保存在 `stats` 卷的 `/data/stats.sqlite`。API 启动时检查当天快照，以北京时间 03:00 为日界线，每五分钟检查一次，错过时补做当期快照。`backups` 卷保留最近七份 `daily-*.sqlite`，手动备份单独保留。快照通过 SQLite 在线备份生成，校验后才改为正式文件名。

```bash
sudo docker compose exec -T api node maintenance.ts backup
sudo docker compose exec -T api ls -lh /backups
```

复制输出的实际文件名。以下示例在 ECS 上导出快照，随后从管理电脑使用 `scp` 将该文件取回异机保存。同机数据卷无法覆盖整盘故障。定期检查手动备份占用。

```bash
SNAP=manual-实际时间戳.sqlite
sudo docker compose cp "api:/backups/$SNAP" "./$SNAP"
sudo chown "$(id -u):$(id -g)" "./$SNAP"
sudo chmod 600 "./$SNAP"
```

恢复前先停写，避免运行中的 API 继续持有原数据库。首次恢复到新服务器时，先按首次上线步骤创建容器和卷。如果文件来自异机，先把文件传回部署目录，将 `SNAP` 设为该文件名，然后执行下方导入命令。若快照已在备份卷中，跳过导入。

```bash
sudo docker compose exec -T api sh -c 'umask 077; cat > /backups/import.sqlite' < "$SNAP"
SNAP=import.sqlite
```

```bash
sudo docker compose stop api
sudo docker compose run --rm --no-deps --pull never api node maintenance.ts restore "$SNAP"
sudo docker compose up -d --no-build --pull never --wait api
curl -fsS https://xc.wiki/stats/astro-pure-mpa-architecture
```

恢复程序会先备份现有数据库，检查目标文件的完整性和统计表结构，再替换数据库。失败时保留原快照并检查日志。建议先在独立测试卷演练恢复。
