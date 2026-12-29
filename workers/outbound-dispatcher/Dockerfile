# Instância isolada: outbound-dispatcher (fila outbound_engine.outbound_queue)
# Build a partir da RAIZ do monorepo:
#   docker build -f workers/outbound-dispatcher/Dockerfile -t radar/outbound-dispatcher .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY workers/outbound-dispatcher ./workers/outbound-dispatcher
RUN pnpm install --frozen-lockfile --filter @radar/outbound-dispatcher...
RUN pnpm --filter @radar/outbound-dispatcher build

# Runtime mínimo: um único bundle ESM, sem node_modules.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production TZ=UTC
RUN addgroup -S oe && adduser -S oe -G oe
COPY --from=build --chown=oe:oe /repo/workers/outbound-dispatcher/dist ./dist
USER oe
HEALTHCHECK --interval=60s --timeout=5s CMD pgrep -f "node dist/index.js" >/dev/null || exit 1
CMD ["node", "dist/index.js"]
