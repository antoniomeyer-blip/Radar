-- =============================================================================
-- Radar · Migration 002 · Login próprio, ativos binários, jobs de raspagem,
-- alertas de circuit breaker e heartbeats dos workers.
-- -----------------------------------------------------------------------------
-- Substitui o que o Neon não oferece (Supabase Auth / Storage / pg_cron / Realtime):
--   * auth.users ganha senha (scrypt, calculada no BFF) e controle de sessão.
--   * outbound_engine.assets guarda screenshots e cards (bytea) com RLS por workspace.
--   * outbound_engine.scrape_jobs é a fila da instância scraper-worker (SKIP LOCKED).
--   * outbound_engine.channel_alerts registra disparos do circuit breaker (/health).
--   * outbound_engine.worker_heartbeats mostra se as instâncias estão vivas.
--   * outbound_engine.phone_observations alimenta o filtro anti-contador.
-- Roda igual no Supabase (lá auth.users já existe: as colunas novas são ignoradas
-- pelo GoTrue) e no Neon depois da 000.
-- =============================================================================
BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Login próprio (e-mail + senha) sobre auth.users
-- -----------------------------------------------------------------------------
ALTER TABLE auth.users
  ADD COLUMN IF NOT EXISTS password_hash        text,
  ADD COLUMN IF NOT EXISTS display_name         text,
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS session_version      integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS failed_attempts      integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until         timestamptz,
  ADD COLUMN IF NOT EXISTS last_sign_in_at      timestamptz;

-- Hash de senha nunca é lido por authenticated: só o BFF (service_role) consulta.
REVOKE ALL ON auth.users FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON auth.users TO service_role;

-- Nome/e-mail dos colegas de workspace (Inbox mostra quem enviou), sem expor o hash.
CREATE OR REPLACE VIEW outbound_engine.workspace_people
WITH (security_invoker = false) AS
SELECT m.workspace_id, m.user_id, m.role, u.email, u.display_name
  FROM outbound_engine.workspace_members m
  JOIN auth.users u ON u.id = m.user_id
 WHERE outbound_engine.is_member(m.workspace_id);
GRANT SELECT ON outbound_engine.workspace_people TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Ativos binários (substitui os buckets outbound-audit-raw / -assets)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.assets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  lead_id      uuid,
  bucket       text NOT NULL CHECK (bucket IN ('outbound-audit-raw', 'outbound-audit-assets')),
  kind         text NOT NULL CHECK (kind IN ('mobile_screenshot', 'trojan_card', 'raw_html', 'audio', 'other')),
  mime_type    text NOT NULL,
  byte_size    integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  sha256       text NOT NULL,
  content      bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX assets_lead_idx ON outbound_engine.assets (workspace_id, lead_id, kind);

-- -----------------------------------------------------------------------------
-- 3. Fila da instância scraper-worker
-- -----------------------------------------------------------------------------
CREATE TYPE outbound_engine.scrape_job_kind AS ENUM ('collect', 'audit', 'validate');
CREATE TYPE outbound_engine.scrape_job_status AS ENUM ('queued', 'running', 'done', 'failed', 'cancelled');

CREATE TABLE outbound_engine.scrape_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  campaign_id  uuid,
  lead_id      uuid,
  kind         outbound_engine.scrape_job_kind NOT NULL,
  input        jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       outbound_engine.scrape_job_status NOT NULL DEFAULT 'queued',
  attempts     smallint NOT NULL DEFAULT 0,
  result       jsonb NOT NULL DEFAULT '{}'::jsonb,
  error        text,
  locked_by    text,
  run_after    timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  created_by   uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, campaign_id)
    REFERENCES outbound_engine.campaigns (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX scrape_jobs_ready_idx ON outbound_engine.scrape_jobs (run_after) WHERE status = 'queued';
CREATE INDEX scrape_jobs_ws_idx    ON outbound_engine.scrape_jobs (workspace_id, created_at DESC);
CREATE TRIGGER scrape_jobs_updated_at BEFORE UPDATE ON outbound_engine.scrape_jobs
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

CREATE OR REPLACE FUNCTION outbound_engine.claim_scrape_job(p_worker_id text)
RETURNS SETOF outbound_engine.scrape_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  SELECT j.id INTO v_id FROM outbound_engine.scrape_jobs j
   WHERE j.status = 'queued' AND j.run_after <= now()
   ORDER BY j.run_after
   LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  UPDATE outbound_engine.scrape_jobs
     SET status = 'running', locked_by = p_worker_id, started_at = now(), attempts = attempts + 1
   WHERE id = v_id RETURNING *;
END $$;
REVOKE EXECUTE ON FUNCTION outbound_engine.claim_scrape_job(text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION outbound_engine.claim_scrape_job(text) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Filtro anti-contador: telefones observados por CNPJ
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.phone_observations (
  workspace_id uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  phone_e164   text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  cnpj         char(14) NOT NULL CHECK (cnpj ~ '^[0-9]{14}$'),
  cnpj_root    char(8) GENERATED ALWAYS AS (left(cnpj, 8)) STORED,
  source       text NOT NULL,
  seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, phone_e164, cnpj)
);
CREATE INDEX phone_observations_phone_idx ON outbound_engine.phone_observations (phone_e164);

-- -----------------------------------------------------------------------------
-- 5. Alertas de circuit breaker & heartbeats (/health)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.channel_alerts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  channel_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('email_bounce_breaker', 'wpp_failure_breaker', 'disconnected', 'dns')),
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  FOREIGN KEY (workspace_id, channel_id)
    REFERENCES outbound_engine.channels (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX channel_alerts_ws_idx ON outbound_engine.channel_alerts (workspace_id, created_at DESC);

CREATE TABLE outbound_engine.worker_heartbeats (
  worker_id  text PRIMARY KEY,
  instance   text NOT NULL,           -- outbound-dispatcher | scraper-worker
  meta       jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_seen  timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 6. Índices para o "Realtime" por SSE (cursor por updated_at/created_at)
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS messages_ws_created_idx       ON outbound_engine.messages (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS lead_events_ws_created_idx    ON outbound_engine.lead_events (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS campaign_leads_ws_updated_idx ON outbound_engine.campaign_leads (workspace_id, updated_at);
CREATE INDEX IF NOT EXISTS channels_ws_updated_idx       ON outbound_engine.channels (workspace_id, updated_at);

-- -----------------------------------------------------------------------------
-- 7. Grants + RLS das tabelas novas
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON outbound_engine.assets, outbound_engine.scrape_jobs,
  outbound_engine.phone_observations, outbound_engine.channel_alerts, outbound_engine.worker_heartbeats
  TO service_role;
GRANT SELECT ON outbound_engine.assets, outbound_engine.channel_alerts, outbound_engine.worker_heartbeats
  TO authenticated;
GRANT SELECT, INSERT, UPDATE ON outbound_engine.scrape_jobs TO authenticated;
GRANT UPDATE (resolved_at) ON outbound_engine.channel_alerts TO authenticated;
REVOKE ALL ON outbound_engine.assets, outbound_engine.scrape_jobs, outbound_engine.phone_observations,
  outbound_engine.channel_alerts, outbound_engine.worker_heartbeats FROM anon;

ALTER TABLE outbound_engine.assets             ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.scrape_jobs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.phone_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.channel_alerts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.worker_heartbeats  ENABLE ROW LEVEL SECURITY;

CREATE POLICY assets_select ON outbound_engine.assets FOR SELECT TO authenticated
  USING (outbound_engine.is_member(workspace_id));
CREATE POLICY scrape_jobs_select ON outbound_engine.scrape_jobs FOR SELECT TO authenticated
  USING (outbound_engine.is_member(workspace_id));
CREATE POLICY scrape_jobs_insert ON outbound_engine.scrape_jobs FOR INSERT TO authenticated
  WITH CHECK (outbound_engine.can_write(workspace_id));
CREATE POLICY scrape_jobs_update ON outbound_engine.scrape_jobs FOR UPDATE TO authenticated
  USING (outbound_engine.can_write(workspace_id)) WITH CHECK (outbound_engine.can_write(workspace_id));
CREATE POLICY channel_alerts_select ON outbound_engine.channel_alerts FOR SELECT TO authenticated
  USING (outbound_engine.is_member(workspace_id));
CREATE POLICY channel_alerts_update ON outbound_engine.channel_alerts FOR UPDATE TO authenticated
  USING (outbound_engine.is_admin(workspace_id)) WITH CHECK (outbound_engine.is_admin(workspace_id));
CREATE POLICY worker_heartbeats_select ON outbound_engine.worker_heartbeats FOR SELECT TO authenticated
  USING (true);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assets','scrape_jobs','phone_observations','channel_alerts','worker_heartbeats'] LOOP
    EXECUTE format('CREATE POLICY %1$s_service_role ON outbound_engine.%1$I FOR ALL TO service_role
                      USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 8. Funções de apoio usadas pelo worker (circuit breaker / redistribuição)
-- -----------------------------------------------------------------------------
-- Redistribui leads com jobs pendentes de uma caixa pausada para a caixa de e-mail
-- ativa mais saudável do mesmo workspace. Retorna quantos jobs foram movidos.
CREATE OR REPLACE FUNCTION outbound_engine.redistribute_email_jobs(p_channel_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_ws uuid;
  v_target uuid;
  v_count integer := 0;
BEGIN
  SELECT workspace_id INTO v_ws FROM outbound_engine.channels WHERE id = p_channel_id;
  SELECT c.id INTO v_target FROM outbound_engine.channels c
   WHERE c.workspace_id = v_ws AND c.type = 'email' AND c.status = 'active' AND c.id <> p_channel_id
     AND (c.paused_until IS NULL OR c.paused_until <= now())
   ORDER BY c.health_score DESC, (c.daily_limit - c.sent_today) DESC
   LIMIT 1;
  IF v_target IS NULL THEN RETURN 0; END IF;

  UPDATE outbound_engine.outbound_queue
     SET channel_id = v_target
   WHERE channel_id = p_channel_id AND status = 'queued';
  GET DIAGNOSTICS v_count = ROW_COUNT;

  UPDATE outbound_engine.campaign_leads
     SET assigned_email_channel_id = v_target
   WHERE assigned_email_channel_id = p_channel_id
     AND state NOT IN ('completed', 'opted_out');
  RETURN v_count;
END $$;
REVOKE EXECUTE ON FUNCTION outbound_engine.redistribute_email_jobs(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION outbound_engine.redistribute_email_jobs(uuid) TO service_role;

COMMIT;
