# Publicação do Radar

## App (Cloudflare Workers, grátis)
- Projeto `radar-web` conectado ao GitHub (Workers Builds), raiz `/`.
- Build: `pnpm install --frozen-lockfile && pnpm --filter @radar/web exec opennextjs-cloudflare build`
- Deploy: `pnpm --filter @radar/web exec opennextjs-cloudflare deploy`
- Segredos em Settings → Variables and secrets: `DATABASE_URL`, `AUTH_SECRET`, `OE_CREDENTIALS_KEY`,
  `OE_TRACKING_SECRET`, `OE_INTERNAL_API_TOKEN` (+ webhooks/OAuth/IA quando for usar). Variável comum: `APP_URL`.

## Workers (Render, grátis)
- Blueprint `render.yaml` na raiz: um web service Docker com dispatcher + scraper (`deploy/render`).
- Mesmos valores de `OE_CREDENTIALS_KEY`, `OE_TRACKING_SECRET`, `OE_INTERNAL_API_TOKEN`; `OE_APP_URL` = URL do app.

## Manter a Render acordada
- `deploy/keepalive`: worker `radar-keepalive` na Cloudflare (Workers Builds, raiz `/deploy/keepalive`, `npx wrangler deploy`); o cron que chama `/healthz` a cada 10 min está desligado (`crons: []`) para poupar as 750 h grátis da Render.
