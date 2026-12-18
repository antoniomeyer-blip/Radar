# Instância isolada: outbound-dispatcher (fila outbound_engine.outbound_queue)
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile=false
COPY tsconfig.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S oe && adduser -S oe -G oe
COPY --from=build --chown=oe:oe /app/node_modules ./node_modules
COPY --from=build --chown=oe:oe /app/dist ./dist
COPY --chown=oe:oe package.json ./
USER oe
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "process.exit(0)"
CMD ["node", "dist/index.js"]
