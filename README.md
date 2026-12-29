# Radar · Motor de prospecção multicanal (`outbound_engine`)

Prospecção B2B por e-mail e WhatsApp com Cavalo de Troia (diagnóstico em 2 etapas), Cadência Líquida,
Inbox Unificada com copiloto de IA e proteção anti-ban. Fases 1 a 5 implementadas.

## Árvore

```
radar/
├── supabase/
│   ├── migrations/
│   │   ├── 000_neon_compat.sql                   roles anon/authenticated/service_role + auth.uid() (fora do Supabase)
│   │   ├── 001_create_outbound_engine_schema.sql schema, tabelas, RLS, fila, triggers
│   │   └── 002_auth_assets_jobs.sql              login próprio, assets (PNG), fila do scraper, anti-contador, alertas, heartbeats
│   └── tests/001_outbound_engine_smoke.sql
├── scripts/
│   ├── migrate.mjs                 pnpm db:migrate (registra em outbound_engine.schema_migrations)
│   └── create-user.mjs             pnpm user:create: cria login + workspace (senha temporária)
├── packages/
│   ├── shared/     @radar/shared   Zod (payload da fila, cadência, ICP), humanização, horário comercial, AES-GCM, tracking, telefone BR, máquina de estados, circuit breaker
│   ├── db/         @radar/db       cliente postgres.js tipado no schema outbound_engine (asUser com RLS / asService) + operações de fila
│   └── providers/  @radar/providers WhatsAppProvider (Evolution, WAHA, Cloud API) e EmailProvider (Gmail, Microsoft 365, Resend, SES)
├── apps/web/                        Next.js 16 (App Router) · Tailwind 4 · componentes estilo shadcn
│   └── src/
│       ├── proxy.ts                 sessão obrigatória (exceto webhooks, tracking, OG e rotas internas)
│       ├── app/(auth)/              /login, /trocar-senha, /sem-workspace
│       ├── app/(dashboard)/         /approvals, /inbox, /campaigns, /campaigns/new, /channels, /health
│       ├── app/api/webhooks/        whatsapp/{evolution,waha,cloud}, email/{inbound,events}
│       ├── app/api/t/               o (pixel), c (clique), u (descadastro)
│       ├── app/api/og/trojan-card/  card PNG 1080x1350 (next/og = @vercel/og), URL assinada
│       ├── app/api/oauth/           Google / Microsoft
│       ├── app/api/internal/        callback do scraper → IA
│       ├── app/api/realtime/        SSE (substitui o Supabase Realtime)
│       └── lib/                     auth, ai/{trojan-analyzer,intent-classifier,voice-cloner}, cadence/engine, webhooks, og
├── workers/outbound-dispatcher/     INSTÂNCIA DEDICADA (Node/TS, bundle único com esbuild)
│   ├── Dockerfile · docker-compose.yml · .env.example (OE_*)
│   └── src/{job,scheduler,circuit-breaker}/ supervisor, cadence-ticker, maintenance
└── services/scraper-worker/         INSTÂNCIA DEDICADA (Python · FastAPI · Playwright · HTTPX · dnspython)
    ├── Dockerfile · docker-compose.yml · .env.example (OE_*)
    ├── app/collectors/  google_maps (Places API New), website, cnpj (BrasilAPI), instagram, learning (nota de cursos)
    ├── app/filters.py   anti-contador (> 3 CNPJs de raízes distintas) e fixos (2-5 após o DDD)
    ├── app/audit/       broken_funnel (wa.me, link da bio, agendamento: status + erro exato), screenshot mobile
    ├── app/validation/  email (MX + handshake SMTP + catch-all), whatsapp (checkNumberStatus pelo chip do workspace)
    └── app/jobs.py      collect → validate → audit → callback da IA → /approvals
```

## Fluxo

1. `/campaigns/new` grava a campanha e um job `collect` em `outbound_engine.scrape_jobs`.
2. O **scraper-worker** busca no Maps, lê o site e o CNPJ, aplica anti-contador e filtro de fixos, cria o lead
   e encadeia `validate` (MX/SMTP e checkNumberStatus) e `audit` (Detector de Furo + screenshot).
3. A auditoria chama `POST /api/internal/audits/:id/analyze`; o `trojan-analyzer` (Claude Opus 5.5, saída estruturada)
   escolhe **no máximo 2 gargalos factuais** e escreve `hook_bubbles` (pedido de permissão, sem link) e `delivery_bubbles`.
4. O lead aparece em `/approvals`. Enter aprova e enfileira o 1º toque em `outbound_queue`.
5. O **outbound-dispatcher** processa cada canal com concorrência 1: digitando por balão
   (`min(6000, max(1500, len*40))` ms), jitter de 45–180 s, horário comercial (fora dele: próximo dia útil 08:30–09:30),
   circuit breakers (e-mail: bounce > 3% em 50 → `paused_risk` + redistribuição; WhatsApp: 3 falhas → limite/2 + pausa 4 h).
6. Webhooks gravam a resposta, o banco cancela os jobs `queued` do lead, o `intent-classifier` (Claude Haiku 5.5) classifica;
   `positive_permission` em `awaiting_permission` enfileira na hora o card PNG + `delivery_bubbles`; opt-out é automático;
   o copiloto deixa um rascunho na Inbox no estilo do Modo Sombra. 2 aberturas ou 1 clique antecipam o próximo passo.

## Nota de interesse em cursos

Cada lead captado recebe uma nota de 0 a 100 que responde "já faz cursos?" e "tende a fazer novos?", com peso maior para
cursos de melhoria pessoal. Aparece em `/leads` (lista ordenada pela nota) e em `/approvals`.

1. O job `profile` do scraper-worker lê as redes (`app/collectors/learning.py`):

| Rede | Como lê | Precisa de |
|---|---|---|
| Instagram | API oficial da Meta (Business Discovery): bio e até 50 posts de contas comerciais e de criador. Sem token, tenta só a bio pública. | `OE_INSTAGRAM_TOKEN`, `OE_INSTAGRAM_USER_ID` |
| LinkedIn | Texto colado pelo vendedor em `/leads` ou o resumo do perfil no Brave Search. O Radar não acessa o LinkedIn: os termos proíbem coleta automática. Homônimo é descartado. | nada, ou `OE_BRAVE_API_KEY` |
| Google | Descrição e avaliações pela Places API (New). | `OE_GOOGLE_MAPS_API_KEY` |

2. O app extrai os sinais com o Claude (`learning-analyzer`). Sinal sem citação literal no texto lido é descartado.
3. A conta é fixa e fica em `packages/shared/src/learning-score.ts`: 40% histórico, 60% expectativa; sinal antigo, deduzido
   ou só técnico pesa menos. Sem rede para ler, o lead fica "sem dados" em vez de nota baixa.

O texto lido é apagado quando a análise termina; ficam a nota, as citações e o status de cada rede. Opt-out apaga tudo.
Aplique a migration 004 antes de publicar o código.

## LGPD por lead

Em `/leads`, cada lead mostra a origem de cada dado, a data da captação e a base legal (legítimo interesse por padrão; o
vendedor troca e anota). O botão **Descadastrar lead** cancela a fila, encerra as campanhas e registra quem fez.

O descadastro vale para o contato: `suppressed_contacts` guarda só o hash do e-mail e do telefone, por workspace. Se a empresa
for captada de novo, o cadastro é desfeito (`descadastrado` no resultado da captação). Leads de teste e da demonstração não
entram na lista. Aplique a migration 006 antes de publicar o código.

## Banco: Neon Free (substitutos do Supabase)

| Supabase | No Radar |
|---|---|
| Auth | Login próprio: `auth.users` com hash scrypt, sessão JWT (HS256) em cookie httpOnly, bloqueio após 5 erros, troca obrigatória da senha temporária. `auth.uid()` lê o `sub`, então o RLS é o mesmo. |
| Realtime | `/api/realtime` (SSE) consulta a última alteração sob RLS a cada 3 s e a tela se atualiza. |
| Storage | Tabela `outbound_engine.assets` (bytea, até 10 MB); o card PNG é gerado sob demanda por URL assinada. |
| pg_cron | O dispatcher faz o reset diário (meia-noite de São Paulo), devolve jobs travados, varre breakers e grava heartbeat. |

Projeto Neon: org **Radar**, projeto **radar** (`damp-art-06656617`), São Paulo, branch `production`, banco `neondb`.

## Rodar

```bash
pnpm install
DATABASE_URL=... pnpm db:migrate --baseline 001   # só na 1ª vez no Neon (000 e 001 já foram aplicadas à mão)
DATABASE_URL=... pnpm db:migrate
DATABASE_URL=... pnpm user:create --email voce@exemplo.com --name "Seu Nome" --workspace "Radar"
pnpm --filter @radar/web dev                      # apps/web/.env.example lista as variáveis
docker compose -f workers/outbound-dispatcher/docker-compose.yml up -d --build
docker compose -f services/scraper-worker/docker-compose.yml up -d --build
```

Sem acesso direto ao banco, `node scripts/migrate.mjs --print 002` e `node scripts/create-user.mjs ... --sql`
imprimem o SQL para colar no SQL Editor do Neon.

## Publicação (tudo grátis)

| Parte | Onde | Como |
|---|---|---|
| App (`apps/web`) | Cloudflare Workers | `pnpm --filter @radar/web cf:deploy` (OpenNext). Segredos com `wrangler secret put`. |
| Dispatcher + scraper | Render, 1 web service grátis | `render.yaml` + `deploy/render/Dockerfile` (os dois processos num container) |
| Manter a Render acordada | Cloudflare cron | `deploy/keepalive` chama o `/healthz` a cada 10 min |
| Banco | Neon Free | `pnpm db:migrate` |

Limites que moldaram o código: o Workers grátis dá 10 ms de CPU por requisição, então o hash de senha
(bcrypt, `auth.hash_password`) roda no Postgres e o card PNG é desenhado pelo scraper (job `card`);
cada transação abre a própria conexão. A Render grátis só tem web service (750 h/mês), por isso um container só.

## Testes

```bash
pnpm -r exec tsc --noEmit -p .
pnpm --filter @radar/shared exec vitest run
pnpm --filter @radar/providers exec vitest run
OE_TEST_DATABASE_URL=postgres://... pnpm --filter @radar/outbound-dispatcher exec vitest run
cd services/scraper-worker && pip install -e '.[dev]' && OE_TEST_DATABASE_URL=postgres://... pytest
```
