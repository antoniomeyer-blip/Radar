# Radar · Motor de prospecção multicanal (`outbound_engine`)

Fase 1: estrutura do monorepo + schema dedicado `outbound_engine`.
Arquivos marcados com ✅ já existem; os demais são o mapa das fases 2 a 5.

## Árvore de diretórios

```
radar/
├── package.json                      ✅ pnpm workspaces + scripts
├── pnpm-workspace.yaml               ✅
├── .gitignore                        ✅
├── README.md                         ✅
│
├── supabase/
│   ├── config.toml                   ✅ [api] schemas = ["outbound_engine", ...]
│   ├── migrations/
│   │   ├── 000_neon_compat.sql                     ✅ só fora do Supabase: roles + auth.users/auth.uid()
│   │   ├── 001_create_outbound_engine_schema.sql   ✅ schema, tabelas, RLS, fila, triggers, storage, cron
│   │   └── 002_…                     (fases seguintes)
│   ├── tests/
│   │   └── 001_outbound_engine_smoke.sql           ✅ RLS, fila, opt-out, cross-tenant
│   └── seed.sql                      (fase 2)
│
├── packages/
│   ├── db-types/                     (fase 2) tipos gerados: supabase gen types --schema outbound_engine
│   │   └── src/outbound-engine.ts
│   └── shared/                       (fase 2) schemas Zod compartilhados (payload da fila, bubbles, tone_rules)
│       └── src/{queue-payload,bubbles,voice-profile}.ts
│
├── apps/
│   └── web/                          Next.js 16 · App Router · TS strict · Tailwind · Shadcn/UI
│       ├── .env.example              ✅
│       ├── next.config.ts
│       ├── components.json           (shadcn)
│       ├── src/
│       │   ├── app/
│       │   │   ├── (auth)/login/page.tsx
│       │   │   ├── (dashboard)/
│       │   │   │   ├── layout.tsx
│       │   │   │   ├── channels/page.tsx          QR Code, OAuth/SMTP, semáforo SPF/DKIM/DMARC, Modo Sombra
│       │   │   │   ├── campaigns/new/page.tsx     ICP/Região · Gatilhos · Cadência Líquida
│       │   │   │   ├── approvals/page.tsx         fila estilo Tinder (Enter / E / Backspace)
│       │   │   │   ├── inbox/page.tsx             Inbox Unificada + Copiloto (Realtime)
│       │   │   │   └── health/page.tsx            consumo por chip/caixa, bounce, circuit breaker
│       │   │   └── api/
│       │   │       ├── og/trojan-card/route.tsx   @vercel/og 1080x1350
│       │   │       ├── webhooks/
│       │   │       │   ├── whatsapp/evolution/route.ts
│       │   │       │   ├── whatsapp/waha/route.ts
│       │   │       │   ├── whatsapp/cloud/route.ts
│       │   │       │   ├── email/inbound/route.ts
│       │   │       │   └── email/events/route.ts  bounce, delivered (Resend/SES)
│       │   │       └── t/
│       │   │           ├── o/[token]/route.ts     pixel de abertura
│       │   │           └── c/[token]/route.ts     redirect de clique
│       │   ├── lib/
│       │   │   ├── supabase/{client,server,admin}.ts   .schema('outbound_engine')
│       │   │   ├── og/trojan-card.tsx
│       │   │   ├── ai/{trojan-analyzer,intent-classifier,voice-cloner}.ts
│       │   │   ├── cadence/state-machine.ts
│       │   │   └── crypto/credentials.ts          AES-256-GCM p/ credentials_encrypted
│       │   └── components/{ui,approvals,inbox,channels,health}/
│       └── package.json
│
├── workers/
│   └── outbound-dispatcher/          NOVA INSTÂNCIA DEDICADA (Node.js/TS)
│       ├── Dockerfile                ✅ multi-stage, usuário não-root
│       ├── docker-compose.yml        ✅ projeto compose próprio, rede outbound_engine_net
│       ├── .env.example              ✅ variáveis exclusivas OE_*
│       ├── package.json              ✅
│       ├── tsconfig.json             ✅ strict
│       └── src/
│           ├── index.ts              ✅ (stub) bootstrap + graceful shutdown
│           ├── config.ts             Zod sobre process.env
│           ├── db.ts                 supabase-js service_role .schema('outbound_engine')
│           ├── scheduler/
│           │   ├── channel-loop.ts   1 loop por channel_id → claim_next_job()
│           │   ├── jitter.ts         45–180 s entre leads
│           │   └── business-hours.ts reagenda p/ próximo dia útil 08:30–09:30 + offset
│           ├── humanizer/composing.ts  min(6000, max(1500, len*40)) ms por balão
│           ├── circuit-breaker/
│           │   ├── email.ts          hard_bounce > 3% em 50 envios → paused_risk + redistribui
│           │   └── whatsapp.ts       3 falhas seguidas → daily_limit/2 + pausa 4 h
│           └── providers/
│               ├── whatsapp/{provider.ts,evolution.ts,waha.ts,cloud-api.ts}
│               └── email/{provider.ts,gmail-oauth.ts,ms365-oauth.ts,resend.ts,ses.ts}
│
└── services/
    └── scraper-worker/               NOVA INSTÂNCIA DEDICADA (Python)
        ├── Dockerfile                ✅ imagem Playwright, usuário não-root, healthcheck
        ├── docker-compose.yml        ✅ projeto compose próprio, shm 1 GB
        ├── .env.example              ✅ variáveis exclusivas OE_*
        ├── pyproject.toml            ✅ FastAPI, Playwright, HTTPX, dnspython
        └── app/
            ├── main.py               ✅ (stub) /healthz
            ├── config.py
            ├── routers/{collect,audit,validate}.py
            ├── collectors/{cnpj,google_maps,instagram}.py
            ├── filters/
            │   ├── anti_contador.py  telefone em > 3 CNPJs de raízes distintas → descarta
            │   └── landline.py       1º dígito pós-DDD 2–5 → fora da trilha WhatsApp
            ├── audit/
            │   ├── broken_funnel.py  wa.me / link da bio / agendamento: status HTTP + erro exato
            │   └── mobile_screenshot.py
            ├── validation/{smtp_mx.py,whatsapp_check.py}
            └── storage.py            upload p/ outbound-audit-raw
```

## Decisões tomadas na migration 001

- **Fila transacional no próprio schema** (`outbound_engine.outbound_queue` + `claim_next_job()` com `FOR UPDATE SKIP LOCKED`). A concorrência 1 por canal é garantida pelo banco com um índice único parcial (`channel_id WHERE status = 'processing'`), então não depende de Redis. Se quiser BullMQ depois, o prefixo `outbound_engine:` já está no `.env.example`.
- **`workspace_id` em todas as tabelas de domínio** (inclusive `campaign_leads`, que não tinha no briefing) e **FKs compostas `(workspace_id, id)`**: é impossível ligar lead, campanha, canal ou auditoria de workspaces diferentes.
- **Papéis**: `owner` / `admin` / `member` / `viewer`. Canais e voice profiles só admin altera; leads, campanhas, aprovações e fila qualquer membro (exceto viewer); `lead_events` é só leitura para usuários (quem escreve são os webhooks com service_role).
- **`credentials_encrypted`** tem privilégio por coluna: o browser (`authenticated`) não consegue ler nem gravar; a cifragem é feita na aplicação.
- **Regras no banco**: resposta inbound cancela os jobs `queued` do lead; opt-out encerra todas as campanhas do lead e bloqueia novo enfileiramento; `claim_next_job` respeita `status`, `paused_until` e `daily_limit`.
- **Supabase-específico condicional**: Realtime, buckets privados (+ política de leitura por prefixo `<workspace_id>/`) e `pg_cron` só são aplicados se existirem, então a mesma migration roda em Postgres puro para CI.

## Banco atual: Neon (plano Free)

- Organização Neon **Radar**, projeto **radar** (`damp-art-06656617`), região AWS São Paulo, branch `production`, banco `neondb`.
- Aplicadas pelo SQL Editor em 18/12/2026: `000_neon_compat.sql` e `001_create_outbound_engine_schema.sql`. Smoke test passou no Neon (PostgreSQL 18).
- No Neon não existem Supabase Auth, Realtime nem Storage: as seções condicionais da 001 foram puladas e `pg_cron` não está ativo. O `auth.uid()` da 000 lê o claim `sub` do JWT; falta decidir o provedor de login (Neon Auth/Better Auth, Clerk etc.), o Realtime da Inbox e o storage dos cards.

## Como aplicar

```bash
supabase db push            # ou: psql "$DATABASE_URL" -f supabase/migrations/001_create_outbound_engine_schema.sql
# Depois: Dashboard → Settings → API → Exposed schemas → adicionar outbound_engine
# Se pg_cron não estava ativo: ativar e rodar os dois cron.schedule da seção 16.3
```
