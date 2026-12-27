# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS build
WORKDIR /workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
COPY apps/blog/package.json apps/blog/
COPY apps/server/package.json apps/server/
COPY packages/shared-ui/package.json packages/shared-ui/
COPY packages/toolbar-core/package.json packages/toolbar-core/
COPY vendor/robostudio/ vendor/robostudio/
RUN cd vendor/robostudio && sha256sum --check SHA256SUMS && cd ../.. && pnpm install --frozen-lockfile
COPY packages/ packages/
COPY apps/blog/ apps/blog/
ARG SITE_URL=https://xc.wiki
ARG PUBLIC_ICP_NUMBER=琼ICP备2026017847号-1
ARG PUBLIC_GISCUS_REPO
ARG PUBLIC_GISCUS_REPO_ID
ARG PUBLIC_GISCUS_CATEGORY=Announcements
ARG PUBLIC_GISCUS_CATEGORY_ID
RUN pnpm --filter blog build

FROM node:26-bookworm-slim AS api
WORKDIR /app
RUN mkdir /data /backups && chown node:node /data /backups
COPY apps/server/package.json apps/server/*.ts ./
ENV NODE_ENV=production DATA_DIR=/data BACKUP_DIR=/backups
USER node
EXPOSE 3000
CMD ["node", "index.ts"]

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /workspace/apps/blog/dist/ /srv/
