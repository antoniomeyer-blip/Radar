# Radar · os dois workers num container só (Render, plano grátis = 1 web service).
#   - outbound-dispatcher (Node, bundle único)  -> processo em segundo plano
#   - scraper-worker (FastAPI + Playwright)      -> porta web ($PORT) com /healthz
# Build a partir da RAIZ do monorepo:
#   docker build -f deploy/render/Dockerfile -t radar/workers .

FROM node:22-bookworm-slim AS dispatcher
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY workers/outbound-dispatcher ./workers/outbound-dispatcher
RUN pnpm install --frozen-lockfile --filter @radar/outbound-dispatcher...
RUN pnpm --filter @radar/outbound-dispatcher build

FROM node:22-bookworm-slim AS node

FROM mcr.microsoft.com/playwright/python:v1.66.0-noble
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 NODE_ENV=production TZ=UTC \
    OE_CONCURRENCY=1 OE_MAX_BROWSER_CONTEXTS=1
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY services/scraper-worker/pyproject.toml ./
COPY services/scraper-worker/app ./app
RUN pip install --no-cache-dir . && useradd -m oe
COPY --from=dispatcher /repo/workers/outbound-dispatcher/dist ./dispatcher
COPY deploy/render/start.sh ./start.sh
RUN chmod +x start.sh && chown -R oe /app
USER oe
EXPOSE 10000
CMD ["./start.sh"]
