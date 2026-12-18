-- =============================================================================
-- Radar · Migration 001 · Schema dedicado `outbound_engine`
-- -----------------------------------------------------------------------------
-- Isolamento total: nada aqui toca o schema `public`. Toda tabela, enum, função,
-- trigger, política RLS e grant vive em `outbound_engine`.
--
-- Depois de aplicar, exponha o schema na Data API do Supabase:
--   Dashboard → Settings → API → Exposed schemas → adicionar `outbound_engine`
--   (ou `supabase/config.toml` → [api] schemas = ["outbound_engine", ...])
-- e use no cliente: supabase.schema('outbound_engine').from('leads')...
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 0. Schema, extensões e privilégios
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS outbound_engine;
COMMENT ON SCHEMA outbound_engine IS
  'Radar: motor de prospecção multicanal (e-mail + WhatsApp). Isolado de public.';

CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_bytes / pgp_sym_*

REVOKE ALL ON SCHEMA outbound_engine FROM PUBLIC;
GRANT USAGE ON SCHEMA outbound_engine TO anon, authenticated, service_role;

-- anon não lê nada (sem políticas para anon); authenticated passa sempre pela RLS;
-- service_role (workers) ignora RLS por definição no Supabase.
ALTER DEFAULT PRIVILEGES IN SCHEMA outbound_engine
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA outbound_engine
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA outbound_engine
  GRANT EXECUTE ON FUNCTIONS TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA outbound_engine
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 1. Tipos enumerados
-- -----------------------------------------------------------------------------
CREATE TYPE outbound_engine.workspace_role AS ENUM ('owner', 'admin', 'member', 'viewer');

CREATE TYPE outbound_engine.channel_type AS ENUM
  ('email', 'whatsapp_unofficial', 'whatsapp_official');

CREATE TYPE outbound_engine.channel_status AS ENUM
  ('active', 'paused_risk', 'disconnected');

CREATE TYPE outbound_engine.email_status AS ENUM
  ('valid', 'catch_all', 'invalid', 'unverified');

CREATE TYPE outbound_engine.phone_source AS ENUM
  ('google_maps', 'instagram_bio', 'website', 'cnpj_filtered');

CREATE TYPE outbound_engine.audit_type AS ENUM
  ('local_presence', 'website_conversion', 'booking_gap', 'broken_funnel');

CREATE TYPE outbound_engine.campaign_status AS ENUM
  ('draft', 'active', 'paused', 'completed', 'archived');

CREATE TYPE outbound_engine.campaign_lead_state AS ENUM
  ('pending_approval', 'scheduled', 'waiting_event', 'awaiting_permission',
   'replied_ai', 'replied_human', 'completed', 'opted_out');

CREATE TYPE outbound_engine.intent_classification AS ENUM
  ('hot', 'positive_permission', 'objection', 'later', 'not_interested', 'opt_out');

CREATE TYPE outbound_engine.queue_status AS ENUM
  ('queued', 'processing', 'sent', 'failed', 'cancelled');

CREATE TYPE outbound_engine.message_direction AS ENUM ('outbound', 'inbound');

CREATE TYPE outbound_engine.message_kind AS ENUM
  ('email', 'wpp_text', 'wpp_image', 'wpp_audio', 'wpp_document');

CREATE TYPE outbound_engine.lead_event_type AS ENUM
  ('email_sent', 'email_delivered', 'email_opened', 'link_clicked', 'email_bounced',
   'email_replied', 'wpp_sent', 'wpp_delivered', 'wpp_read', 'wpp_replied',
   'wpp_failed', 'opt_out');

-- -----------------------------------------------------------------------------
-- 2. Funções utilitárias
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION outbound_engine.tg_set_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Multitenancy: workspaces & workspace_members
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  slug        text UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,64}$'),
  timezone    text NOT NULL DEFAULT 'America/Sao_Paulo',
  settings    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by  uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbound_engine.workspace_members (
  workspace_id uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role         outbound_engine.workspace_role NOT NULL DEFAULT 'member',
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON outbound_engine.workspace_members (user_id);

-- Helpers de RLS: SECURITY DEFINER evita recursão de políticas em workspace_members.
CREATE OR REPLACE FUNCTION outbound_engine.is_member(p_workspace_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM outbound_engine.workspace_members m
    WHERE m.workspace_id = p_workspace_id AND m.user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION outbound_engine.has_role(
  p_workspace_id uuid, p_roles outbound_engine.workspace_role[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM outbound_engine.workspace_members m
    WHERE m.workspace_id = p_workspace_id AND m.user_id = auth.uid()
      AND m.role = ANY (p_roles)
  );
$$;

-- "pode operar": owner/admin/member (viewer só lê)
CREATE OR REPLACE FUNCTION outbound_engine.can_write(p_workspace_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT outbound_engine.has_role(p_workspace_id,
    ARRAY['owner','admin','member']::outbound_engine.workspace_role[]);
$$;

CREATE OR REPLACE FUNCTION outbound_engine.is_admin(p_workspace_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT outbound_engine.has_role(p_workspace_id,
    ARRAY['owner','admin']::outbound_engine.workspace_role[]);
$$;

-- Criador do workspace vira owner automaticamente.
CREATE OR REPLACE FUNCTION outbound_engine.tg_workspace_add_owner()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO outbound_engine.workspace_members (workspace_id, user_id, role)
  VALUES (NEW.id, NEW.created_by, 'owner')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;

CREATE TRIGGER workspaces_add_owner AFTER INSERT ON outbound_engine.workspaces
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_workspace_add_owner();
CREATE TRIGGER workspaces_updated_at BEFORE UPDATE ON outbound_engine.workspaces
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Voice profiles (Modo Sombra)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.voice_profiles (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  owner_user_id      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name               text NOT NULL,
  -- { greetings[], avg_bubble_chars, avg_bubbles_per_turn, slang[], regionalisms[],
  --   objection_style, emoji_rate, signoff[], examples[] }
  tone_rules         jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_sample_size integer NOT NULL DEFAULT 0 CHECK (source_sample_size >= 0),
  trained_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX voice_profiles_ws_idx ON outbound_engine.voice_profiles (workspace_id);
CREATE TRIGGER voice_profiles_updated_at BEFORE UPDATE ON outbound_engine.voice_profiles
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. Channels (chips WhatsApp / caixas de e-mail)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.channels (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  type                  outbound_engine.channel_type NOT NULL,
  identifier            text NOT NULL,          -- e-mail ou número E.164
  display_name          text,
  provider              text NOT NULL,          -- evolution | waha | cloud_api | google | microsoft | smtp_resend | smtp_ses
  -- Cifrado na aplicação (AES-256-GCM, chave fora do banco). Nunca exposto ao browser.
  credentials_encrypted bytea,
  daily_limit           integer NOT NULL DEFAULT 30 CHECK (daily_limit >= 0),
  sent_today            integer NOT NULL DEFAULT 0 CHECK (sent_today >= 0),
  warmup_stage          smallint NOT NULL DEFAULT 0 CHECK (warmup_stage BETWEEN 0 AND 10),
  health_score          smallint NOT NULL DEFAULT 100 CHECK (health_score BETWEEN 0 AND 100),
  status                outbound_engine.channel_status NOT NULL DEFAULT 'active',
  paused_until          timestamptz,             -- circuit breaker WhatsApp (pausa 4h)
  consecutive_failures  integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  -- { "tz": "America/Sao_Paulo", "days": { "mon": [["08:30","18:00"]], ... }, "holidays": [] }
  business_hours        jsonb NOT NULL DEFAULT
    '{"tz":"America/Sao_Paulo","days":{"mon":[["08:30","18:00"]],"tue":[["08:30","18:00"]],"wed":[["08:30","18:00"]],"thu":[["08:30","18:00"]],"fri":[["08:30","18:00"]]}}'::jsonb,
  voice_clone_id        uuid,
  dns_health            jsonb NOT NULL DEFAULT '{}'::jsonb, -- { spf, dkim, dmarc, checked_at }
  last_sent_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, type, identifier),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, voice_clone_id)
    REFERENCES outbound_engine.voice_profiles (workspace_id, id) ON DELETE SET NULL (voice_clone_id)
);
CREATE INDEX channels_ws_status_idx ON outbound_engine.channels (workspace_id, type, status);
CREATE TRIGGER channels_updated_at BEFORE UPDATE ON outbound_engine.channels
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. Leads
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.leads (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  cnpj                char(14) CHECK (cnpj ~ '^[0-9]{14}$'),
  cnpj_root           char(8) GENERATED ALWAYS AS (left(cnpj, 8)) STORED, -- anti-contador / filiais
  company_name        text NOT NULL,
  trade_name          text,
  decision_maker_name text,
  role                text,
  email               text CHECK (email IS NULL OR email = lower(email)),
  email_status        outbound_engine.email_status NOT NULL DEFAULT 'unverified',
  whatsapp_e164       text CHECK (whatsapp_e164 IS NULL OR whatsapp_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  whatsapp_valid      boolean,                   -- NULL = ainda não checado
  whatsapp_checked_at timestamptz,
  phone_source        outbound_engine.phone_source,
  website_url         text,
  instagram_handle    text,
  city                text,
  state               char(2),
  enrichment_data     jsonb NOT NULL DEFAULT '{}'::jsonb,
  opt_out             boolean NOT NULL DEFAULT false,
  opt_out_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT leads_ws_whatsapp_uniq UNIQUE (workspace_id, whatsapp_e164),
  CONSTRAINT leads_ws_email_uniq    UNIQUE (workspace_id, email),
  CHECK (email IS NOT NULL OR whatsapp_e164 IS NOT NULL OR cnpj IS NOT NULL)
);
CREATE INDEX leads_ws_cnpj_idx      ON outbound_engine.leads (workspace_id, cnpj);
CREATE INDEX leads_ws_cnpj_root_idx ON outbound_engine.leads (workspace_id, cnpj_root);
CREATE INDEX leads_ws_created_idx   ON outbound_engine.leads (workspace_id, created_at DESC);
CREATE INDEX leads_enrichment_gin   ON outbound_engine.leads USING gin (enrichment_data jsonb_path_ops);
CREATE TRIGGER leads_updated_at BEFORE UPDATE ON outbound_engine.leads
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 7. Campaigns
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.campaigns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  name             text NOT NULL,
  icp_config       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- CNAEs, região, porte, sinais
  offer_context    text,
  trojan_enabled   boolean NOT NULL DEFAULT true,
  gap_detector_enabled boolean NOT NULL DEFAULT true,
  -- { steps: [{ channel, delay_h, template }], accelerate_on: { opens: 2, click: true }, stop_on_reply: true }
  cadence_rules    jsonb NOT NULL DEFAULT '{}'::jsonb,
  voice_profile_id uuid,
  status           outbound_engine.campaign_status NOT NULL DEFAULT 'draft',
  created_by       uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, voice_profile_id)
    REFERENCES outbound_engine.voice_profiles (workspace_id, id) ON DELETE SET NULL (voice_profile_id)
);
CREATE INDEX campaigns_ws_status_idx ON outbound_engine.campaigns (workspace_id, status);
CREATE TRIGGER campaigns_updated_at BEFORE UPDATE ON outbound_engine.campaigns
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 8. Trojan audits (Modo Cavalo de Troia)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.trojan_audits (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  lead_id          uuid NOT NULL,
  campaign_id      uuid,
  audit_type       outbound_engine.audit_type NOT NULL,
  -- { url, http_status, error, checked_at, screenshot_path, wa_me_link: {status, error}, ... }
  raw_evidence     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- exatamente as 2 dores verificáveis: [{ title, evidence_ref, severity }]
  detected_gaps    jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(detected_gaps) = 'array' AND jsonb_array_length(detected_gaps) <= 2),
  screenshot_path  text,  -- bucket outbound-audit-raw
  asset_image_url  text,  -- bucket outbound-audit-assets (card PNG 1080x1350)
  hook_bubbles     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(hook_bubbles) = 'array'),
  delivery_bubbles jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(delivery_bubbles) = 'array'),
  asset_delivered  boolean NOT NULL DEFAULT false,
  delivered_at     timestamptz,
  model_meta       jsonb NOT NULL DEFAULT '{}'::jsonb, -- modelo, versão do prompt, custo
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, campaign_id)
    REFERENCES outbound_engine.campaigns (workspace_id, id) ON DELETE SET NULL (campaign_id)
);
CREATE INDEX trojan_audits_lead_idx     ON outbound_engine.trojan_audits (workspace_id, lead_id);
CREATE INDEX trojan_audits_campaign_idx ON outbound_engine.trojan_audits (workspace_id, campaign_id);
CREATE TRIGGER trojan_audits_updated_at BEFORE UPDATE ON outbound_engine.trojan_audits
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 9. Campaign leads (máquina de estados da Cadência Líquida)
--    workspace_id desnormalizado para RLS barata + FKs compostas (sem vazamento entre tenants)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.campaign_leads (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id              uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  campaign_id               uuid NOT NULL,
  lead_id                   uuid NOT NULL,
  trojan_audit_id           uuid,
  assigned_email_channel_id uuid,
  assigned_wpp_channel_id   uuid,
  current_step              smallint NOT NULL DEFAULT 0 CHECK (current_step >= 0),
  state                     outbound_engine.campaign_lead_state NOT NULL DEFAULT 'pending_approval',
  intent_classification     outbound_engine.intent_classification,
  intent_confidence         real CHECK (intent_confidence IS NULL OR intent_confidence BETWEEN 0 AND 1),
  next_action_at            timestamptz,
  context_summary           text,
  email_open_count          integer NOT NULL DEFAULT 0,
  last_event_at             timestamptz,
  approved_by               uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at               timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, lead_id),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, campaign_id)
    REFERENCES outbound_engine.campaigns (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, trojan_audit_id)
    REFERENCES outbound_engine.trojan_audits (workspace_id, id) ON DELETE SET NULL (trojan_audit_id),
  FOREIGN KEY (workspace_id, assigned_email_channel_id)
    REFERENCES outbound_engine.channels (workspace_id, id) ON DELETE SET NULL (assigned_email_channel_id),
  FOREIGN KEY (workspace_id, assigned_wpp_channel_id)
    REFERENCES outbound_engine.channels (workspace_id, id) ON DELETE SET NULL (assigned_wpp_channel_id)
);
CREATE INDEX campaign_leads_ws_state_idx ON outbound_engine.campaign_leads (workspace_id, state);
CREATE INDEX campaign_leads_lead_idx     ON outbound_engine.campaign_leads (workspace_id, lead_id);
CREATE INDEX campaign_leads_next_action_idx ON outbound_engine.campaign_leads (next_action_at)
  WHERE state IN ('scheduled', 'waiting_event');
CREATE INDEX campaign_leads_approval_idx ON outbound_engine.campaign_leads (workspace_id, created_at)
  WHERE state = 'pending_approval';
CREATE INDEX campaign_leads_intent_idx   ON outbound_engine.campaign_leads (workspace_id, intent_classification, last_event_at DESC);
CREATE TRIGGER campaign_leads_updated_at BEFORE UPDATE ON outbound_engine.campaign_leads
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 10. Outbound queue (fila transacional; consumida pela instância outbound-dispatcher)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.outbound_queue (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  campaign_lead_id uuid,
  channel_id       uuid NOT NULL,
  channel_type     outbound_engine.channel_type NOT NULL,
  payload          jsonb NOT NULL DEFAULT
    '{"bubbles": [], "image_url": null, "audio_url": null, "email_subject": null, "email_html": null}'::jsonb,
  scheduled_for    timestamptz NOT NULL DEFAULT now(),
  status           outbound_engine.queue_status NOT NULL DEFAULT 'queued',
  priority         smallint NOT NULL DEFAULT 100,   -- menor = antes (entrega Troia = 10)
  attempts         smallint NOT NULL DEFAULT 0,
  max_attempts     smallint NOT NULL DEFAULT 3,
  idempotency_key  text NOT NULL UNIQUE,
  locked_by        text,
  locked_at        timestamptz,
  error_log        jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_message_ids text[],
  sent_at          timestamptz,
  cancelled_reason text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(payload) = 'object' AND jsonb_typeof(payload -> 'bubbles') = 'array'),
  FOREIGN KEY (workspace_id, campaign_lead_id)
    REFERENCES outbound_engine.campaign_leads (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id)
    REFERENCES outbound_engine.channels (workspace_id, id) ON DELETE CASCADE
);
-- Concorrência estrita = 1 por canal, garantida pelo próprio banco.
CREATE UNIQUE INDEX outbound_queue_one_processing_per_channel
  ON outbound_engine.outbound_queue (channel_id) WHERE status = 'processing';
CREATE INDEX outbound_queue_ready_idx
  ON outbound_engine.outbound_queue (channel_id, priority, scheduled_for) WHERE status = 'queued';
CREATE INDEX outbound_queue_campaign_lead_idx
  ON outbound_engine.outbound_queue (campaign_lead_id) WHERE status = 'queued';
CREATE INDEX outbound_queue_ws_status_idx
  ON outbound_engine.outbound_queue (workspace_id, status, scheduled_for DESC);
CREATE TRIGGER outbound_queue_updated_at BEFORE UPDATE ON outbound_engine.outbound_queue
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- Garante que channel_type do job bate com o canal.
CREATE OR REPLACE FUNCTION outbound_engine.tg_queue_check_channel_type()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_type outbound_engine.channel_type;
BEGIN
  SELECT c.type INTO v_type FROM outbound_engine.channels c WHERE c.id = NEW.channel_id;
  IF v_type IS DISTINCT FROM NEW.channel_type THEN
    RAISE EXCEPTION 'channel_type % não corresponde ao canal % (%)', NEW.channel_type, NEW.channel_id, v_type;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outbound_queue_check_channel_type
  BEFORE INSERT OR UPDATE OF channel_id, channel_type ON outbound_engine.outbound_queue
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_queue_check_channel_type();

-- -----------------------------------------------------------------------------
-- 11. Messages (histórico unificado bidirecional) & lead_events (telemetria)
-- -----------------------------------------------------------------------------
CREATE TABLE outbound_engine.messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  lead_id             uuid NOT NULL,
  campaign_lead_id    uuid,
  channel_id          uuid,
  queue_id            uuid REFERENCES outbound_engine.outbound_queue(id) ON DELETE SET NULL,
  direction           outbound_engine.message_direction NOT NULL,
  kind                outbound_engine.message_kind NOT NULL,
  subject             text,
  body_text           text,
  body_html           text,
  media_url           text,
  provider_message_id text,
  thread_ref          text,          -- Message-ID/In-Reply-To ou chat_id do WhatsApp
  is_ai_draft         boolean NOT NULL DEFAULT false,  -- rascunho do Copiloto (não enviado)
  sent_by             uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  occurred_at         timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, campaign_lead_id)
    REFERENCES outbound_engine.campaign_leads (workspace_id, id) ON DELETE SET NULL (campaign_lead_id),
  FOREIGN KEY (workspace_id, channel_id)
    REFERENCES outbound_engine.channels (workspace_id, id) ON DELETE SET NULL (channel_id)
);
CREATE UNIQUE INDEX messages_provider_uniq
  ON outbound_engine.messages (channel_id, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX messages_lead_timeline_idx ON outbound_engine.messages (workspace_id, lead_id, occurred_at);
CREATE INDEX messages_campaign_lead_idx ON outbound_engine.messages (campaign_lead_id, occurred_at);

CREATE TABLE outbound_engine.lead_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  lead_id          uuid NOT NULL,
  campaign_lead_id uuid,
  message_id       uuid REFERENCES outbound_engine.messages(id) ON DELETE SET NULL,
  channel_id       uuid,
  event_type       outbound_engine.lead_event_type NOT NULL,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,  -- url clicada, user-agent, bounce code...
  dedupe_key       text UNIQUE,                          -- id do webhook do provedor
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, campaign_lead_id)
    REFERENCES outbound_engine.campaign_leads (workspace_id, id) ON DELETE SET NULL (campaign_lead_id),
  FOREIGN KEY (workspace_id, channel_id)
    REFERENCES outbound_engine.channels (workspace_id, id) ON DELETE SET NULL (channel_id)
);
CREATE INDEX lead_events_lead_idx    ON outbound_engine.lead_events (workspace_id, lead_id, occurred_at);
CREATE INDEX lead_events_channel_idx ON outbound_engine.lead_events (channel_id, event_type, occurred_at DESC);
CREATE INDEX lead_events_cl_idx      ON outbound_engine.lead_events (campaign_lead_id, event_type);

-- -----------------------------------------------------------------------------
-- 12. Regras de negócio no banco (Cadência Líquida / opt-out / fila)
-- -----------------------------------------------------------------------------

-- 12.1 Qualquer resposta inbound cancela imediatamente os jobs `queued` do campaign_lead.
CREATE OR REPLACE FUNCTION outbound_engine.tg_inbound_cancels_queue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.direction = 'inbound' AND NOT NEW.is_ai_draft THEN
    UPDATE outbound_engine.outbound_queue q
       SET status = 'cancelled', cancelled_reason = 'lead_replied'
     WHERE q.status = 'queued'
       AND (
         (NEW.campaign_lead_id IS NOT NULL AND q.campaign_lead_id = NEW.campaign_lead_id)
         OR q.campaign_lead_id IN (
           SELECT cl.id FROM outbound_engine.campaign_leads cl
           WHERE cl.workspace_id = NEW.workspace_id AND cl.lead_id = NEW.lead_id)
       );

    UPDATE outbound_engine.campaign_leads cl
       SET last_event_at = NEW.occurred_at, next_action_at = NULL
     WHERE cl.workspace_id = NEW.workspace_id AND cl.lead_id = NEW.lead_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_inbound_cancels_queue AFTER INSERT ON outbound_engine.messages
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_inbound_cancels_queue();

-- 12.2 Opt-out: cancela fila e encerra todas as campanhas do lead.
CREATE OR REPLACE FUNCTION outbound_engine.tg_lead_opt_out()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.opt_out AND NOT COALESCE(OLD.opt_out, false) THEN
    NEW.opt_out_at := COALESCE(NEW.opt_out_at, now());

    UPDATE outbound_engine.outbound_queue q
       SET status = 'cancelled', cancelled_reason = 'opt_out'
      FROM outbound_engine.campaign_leads cl
     WHERE q.campaign_lead_id = cl.id AND cl.lead_id = NEW.id AND q.status = 'queued';

    UPDATE outbound_engine.campaign_leads
       SET state = 'opted_out', intent_classification = 'opt_out', next_action_at = NULL
     WHERE lead_id = NEW.id AND state <> 'opted_out';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER leads_opt_out BEFORE UPDATE OF opt_out ON outbound_engine.leads
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_lead_opt_out();

-- 12.3 Bloqueia enfileirar para lead com opt-out.
CREATE OR REPLACE FUNCTION outbound_engine.tg_queue_block_opt_out()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.campaign_lead_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM outbound_engine.campaign_leads cl
       JOIN outbound_engine.leads l ON l.id = cl.lead_id
       WHERE cl.id = NEW.campaign_lead_id AND l.opt_out) THEN
    RAISE EXCEPTION 'lead com opt_out não pode ser enfileirado (campaign_lead %)', NEW.campaign_lead_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outbound_queue_block_opt_out BEFORE INSERT ON outbound_engine.outbound_queue
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_queue_block_opt_out();

-- 12.4 Claim atômico do próximo job de um canal (FOR UPDATE SKIP LOCKED).
--      Retorna 0 linhas se o canal já tem job em `processing`, está pausado,
--      estourou o limite diário ou não há job pronto.
CREATE OR REPLACE FUNCTION outbound_engine.claim_next_job(p_channel_id uuid, p_worker_id text)
RETURNS SETOF outbound_engine.outbound_queue
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_channel outbound_engine.channels;
  v_job_id  uuid;
BEGIN
  SELECT * INTO v_channel FROM outbound_engine.channels
   WHERE id = p_channel_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND
     OR v_channel.status <> 'active'
     OR (v_channel.paused_until IS NOT NULL AND v_channel.paused_until > now())
     OR v_channel.sent_today >= v_channel.daily_limit THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM outbound_engine.outbound_queue
              WHERE channel_id = p_channel_id AND status = 'processing') THEN
    RETURN;
  END IF;

  SELECT q.id INTO v_job_id
    FROM outbound_engine.outbound_queue q
   WHERE q.channel_id = p_channel_id AND q.status = 'queued' AND q.scheduled_for <= now()
   ORDER BY q.priority, q.scheduled_for
   LIMIT 1
   FOR UPDATE SKIP LOCKED;
  IF v_job_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  UPDATE outbound_engine.outbound_queue
     SET status = 'processing', locked_by = p_worker_id, locked_at = now(), attempts = attempts + 1
   WHERE id = v_job_id
  RETURNING *;
END $$;

-- 12.5 Recupera jobs presos em `processing` (worker morreu).
CREATE OR REPLACE FUNCTION outbound_engine.release_stale_jobs(p_older_than interval DEFAULT '10 minutes')
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_count integer;
BEGIN
  UPDATE outbound_engine.outbound_queue
     SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END::outbound_engine.queue_status,
         locked_by = NULL, locked_at = NULL,
         error_log = error_log || jsonb_build_array(jsonb_build_object('at', now(), 'error', 'stale_lock_released'))
   WHERE status = 'processing' AND locked_at < now() - p_older_than;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

-- 12.6 Reset diário dos contadores (agendado via pg_cron abaixo).
CREATE OR REPLACE FUNCTION outbound_engine.reset_daily_limits()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE outbound_engine.channels SET sent_today = 0 WHERE sent_today <> 0;
$$;

-- Funções operacionais da fila: só a instância de worker (service_role) executa.
REVOKE EXECUTE ON FUNCTION outbound_engine.claim_next_job(uuid, text)    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION outbound_engine.release_stale_jobs(interval)   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION outbound_engine.reset_daily_limits()           FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION outbound_engine.claim_next_job(uuid, text)    TO service_role;
GRANT  EXECUTE ON FUNCTION outbound_engine.release_stale_jobs(interval)   TO service_role;
GRANT  EXECUTE ON FUNCTION outbound_engine.reset_daily_limits()           TO service_role;

-- -----------------------------------------------------------------------------
-- 13. View de saúde (/health) — security_invoker respeita a RLS de quem consulta
-- -----------------------------------------------------------------------------
CREATE VIEW outbound_engine.channel_health
WITH (security_invoker = true) AS
SELECT
  c.id AS channel_id, c.workspace_id, c.type, c.identifier, c.status, c.health_score,
  c.daily_limit, c.sent_today, c.paused_until, c.consecutive_failures,
  last50.sent_count,
  last50.bounce_count,
  CASE WHEN last50.sent_count > 0
       THEN round(100.0 * last50.bounce_count / last50.sent_count, 2) END AS bounce_rate_last50
FROM outbound_engine.channels c
LEFT JOIN LATERAL (
  SELECT count(*) AS sent_count,
         count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM outbound_engine.lead_events e
           WHERE e.message_id = m.id AND e.event_type = 'email_bounced'
             AND COALESCE(e.metadata ->> 'bounce_type', 'hard') = 'hard')) AS bounce_count
  FROM (SELECT id FROM outbound_engine.messages
         WHERE channel_id = c.id AND direction = 'outbound' AND NOT is_ai_draft
         ORDER BY occurred_at DESC LIMIT 50) m
) last50 ON true;

-- -----------------------------------------------------------------------------
-- 14. Grants explícitos + proteção de credenciais
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA outbound_engine TO authenticated, service_role;
GRANT SELECT ON outbound_engine.channel_health TO authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA outbound_engine FROM anon;

-- credentials_encrypted nunca sai para o browser: privilégio por coluna.
REVOKE SELECT, INSERT, UPDATE ON outbound_engine.channels FROM authenticated;
GRANT SELECT (id, workspace_id, type, identifier, display_name, provider, daily_limit, sent_today,
              warmup_stage, health_score, status, paused_until, consecutive_failures,
              business_hours, voice_clone_id, dns_health, last_sent_at, created_at, updated_at)
  ON outbound_engine.channels TO authenticated;
GRANT INSERT (id, workspace_id, type, identifier, display_name, provider, daily_limit, warmup_stage,
              business_hours, voice_clone_id)
  ON outbound_engine.channels TO authenticated;
GRANT UPDATE (display_name, daily_limit, warmup_stage, status, business_hours, voice_clone_id)
  ON outbound_engine.channels TO authenticated;

-- -----------------------------------------------------------------------------
-- 15. Row-Level Security por workspace_id
-- -----------------------------------------------------------------------------
ALTER TABLE outbound_engine.workspaces        ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.voice_profiles    ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.channels          ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.leads             ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.campaigns         ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.trojan_audits     ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.campaign_leads    ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.outbound_queue    ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.messages          ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_engine.lead_events       ENABLE ROW LEVEL SECURITY;

-- workspaces
-- created_by: permite INSERT ... RETURNING antes do trigger que adiciona o owner.
CREATE POLICY ws_select ON outbound_engine.workspaces FOR SELECT TO authenticated
  USING (outbound_engine.is_member(id) OR created_by = (SELECT auth.uid()));
CREATE POLICY ws_insert ON outbound_engine.workspaces FOR INSERT TO authenticated
  WITH CHECK (created_by = (SELECT auth.uid()));
CREATE POLICY ws_update ON outbound_engine.workspaces FOR UPDATE TO authenticated
  USING (outbound_engine.is_admin(id)) WITH CHECK (outbound_engine.is_admin(id));
CREATE POLICY ws_delete ON outbound_engine.workspaces FOR DELETE TO authenticated
  USING (outbound_engine.has_role(id, ARRAY['owner']::outbound_engine.workspace_role[]));

-- workspace_members
CREATE POLICY wm_select ON outbound_engine.workspace_members FOR SELECT TO authenticated
  USING (outbound_engine.is_member(workspace_id));
CREATE POLICY wm_insert ON outbound_engine.workspace_members FOR INSERT TO authenticated
  WITH CHECK (outbound_engine.is_admin(workspace_id) AND role <> 'owner');
CREATE POLICY wm_update ON outbound_engine.workspace_members FOR UPDATE TO authenticated
  USING (outbound_engine.is_admin(workspace_id) AND role <> 'owner')
  WITH CHECK (outbound_engine.is_admin(workspace_id) AND role <> 'owner');
CREATE POLICY wm_delete ON outbound_engine.workspace_members FOR DELETE TO authenticated
  USING ((outbound_engine.is_admin(workspace_id) AND role <> 'owner') OR user_id = (SELECT auth.uid()) AND role <> 'owner');

-- Tabelas de domínio: leitura para membros; escrita conforme papel.
DO $$
DECLARE
  t text;
  -- tabela -> escrita exige admin?
  admin_tables text[] := ARRAY['channels', 'voice_profiles'];
  member_tables text[] := ARRAY['leads', 'campaigns', 'trojan_audits', 'campaign_leads',
                                'outbound_queue', 'messages', 'lead_events'];
BEGIN
  FOREACH t IN ARRAY admin_tables || member_tables LOOP
    EXECUTE format(
      'CREATE POLICY %1$s_select ON outbound_engine.%1$I FOR SELECT TO authenticated
         USING (outbound_engine.is_member(workspace_id))', t);
  END LOOP;

  FOREACH t IN ARRAY admin_tables LOOP
    EXECUTE format(
      'CREATE POLICY %1$s_insert ON outbound_engine.%1$I FOR INSERT TO authenticated
         WITH CHECK (outbound_engine.is_admin(workspace_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_update ON outbound_engine.%1$I FOR UPDATE TO authenticated
         USING (outbound_engine.is_admin(workspace_id)) WITH CHECK (outbound_engine.is_admin(workspace_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_delete ON outbound_engine.%1$I FOR DELETE TO authenticated
         USING (outbound_engine.is_admin(workspace_id))', t);
  END LOOP;

  FOREACH t IN ARRAY member_tables LOOP
    EXECUTE format(
      'CREATE POLICY %1$s_insert ON outbound_engine.%1$I FOR INSERT TO authenticated
         WITH CHECK (outbound_engine.can_write(workspace_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_update ON outbound_engine.%1$I FOR UPDATE TO authenticated
         USING (outbound_engine.can_write(workspace_id)) WITH CHECK (outbound_engine.can_write(workspace_id))', t);
    EXECUTE format(
      'CREATE POLICY %1$s_delete ON outbound_engine.%1$I FOR DELETE TO authenticated
         USING (outbound_engine.is_admin(workspace_id))', t);
  END LOOP;
END $$;

-- service_role (workers/BFF) acessa tudo. No Supabase ele já ignora RLS (BYPASSRLS);
-- estas políticas tornam a migration portável para Postgres sem esse atributo (ex.: Neon).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workspaces','workspace_members','voice_profiles','channels','leads',
                           'campaigns','trojan_audits','campaign_leads','outbound_queue',
                           'messages','lead_events'] LOOP
    EXECUTE format('CREATE POLICY %1$s_service_role ON outbound_engine.%1$I FOR ALL TO service_role
                      USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- Eventos de telemetria são imutáveis para o usuário (só webhooks/service_role escrevem).
DROP POLICY lead_events_insert ON outbound_engine.lead_events;
DROP POLICY lead_events_update ON outbound_engine.lead_events;
REVOKE INSERT, UPDATE ON outbound_engine.lead_events FROM authenticated;

-- -----------------------------------------------------------------------------
-- 16. Integrações Supabase (aplicadas só se existirem: migration roda também em Postgres puro)
-- -----------------------------------------------------------------------------

-- 16.1 Realtime (Inbox Unificada, fila de aprovação, /health)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE
      outbound_engine.messages,
      outbound_engine.lead_events,
      outbound_engine.campaign_leads,
      outbound_engine.channels,
      outbound_engine.outbound_queue;
  END IF;
END $$;

-- 16.2 Storage: buckets privados (acesso só por signed URL)
--      Convenção de path: <workspace_id>/<lead_id>/<arquivo>
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES
      ('outbound-audit-raw',    'outbound-audit-raw',    false, 10485760,
        ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/json', 'text/html']),
      ('outbound-audit-assets', 'outbound-audit-assets', false, 5242880,
        ARRAY['image/png'])
    ON CONFLICT (id) DO NOTHING;

    EXECUTE $p$
      CREATE POLICY outbound_audit_member_read ON storage.objects FOR SELECT TO authenticated
      USING (
        bucket_id IN ('outbound-audit-raw', 'outbound-audit-assets')
        AND CASE WHEN (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
                 THEN outbound_engine.is_member(((storage.foldername(name))[1])::uuid)
                 ELSE false END
      )
    $p$;
    -- Escrita nos buckets: apenas service_role (scraper-worker / gerador de cards).
  END IF;
END $$;

-- 16.3 pg_cron: reset diário dos limites às 00:00 America/Sao_Paulo (03:00 UTC)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('outbound_engine:reset_daily_limits', '0 3 * * *',
                          'SELECT outbound_engine.reset_daily_limits()');
    PERFORM cron.schedule('outbound_engine:release_stale_jobs', '*/5 * * * *',
                          'SELECT outbound_engine.release_stale_jobs()');
  ELSE
    RAISE NOTICE 'pg_cron não habilitado: ative em Database → Extensions e rode os cron.schedule desta seção.';
  END IF;
END $$;

COMMIT;
