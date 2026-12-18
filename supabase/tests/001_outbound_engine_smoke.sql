-- Smoke test da migration 001 (rodar em banco descartável; tudo em ROLLBACK).
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/001_outbound_engine_smoke.sql
BEGIN;
INSERT INTO auth.users (id) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000002');

-- 1) Usuário A cria workspace via RLS (INSERT ... RETURNING) e vira owner
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', true);
INSERT INTO outbound_engine.workspaces (id, name)
  VALUES ('11111111-0000-0000-0000-000000000001', 'WS A') RETURNING id;
INSERT INTO outbound_engine.channels (id, workspace_id, type, identifier, provider)
  VALUES ('c1111111-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001',
          'whatsapp_unofficial', '+5511999990001', 'evolution');
INSERT INTO outbound_engine.leads (id, workspace_id, company_name, whatsapp_e164, cnpj)
  VALUES ('d1111111-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001',
          'Clínica Sorriso', '+5511988887777', '12345678000199');
INSERT INTO outbound_engine.campaigns (id, workspace_id, name)
  VALUES ('e1111111-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001', 'Clínicas SP');
INSERT INTO outbound_engine.campaign_leads (id, workspace_id, campaign_id, lead_id, assigned_wpp_channel_id)
  VALUES ('f1111111-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001',
          'e1111111-0000-0000-0000-000000000001', 'd1111111-0000-0000-0000-000000000001',
          'c1111111-0000-0000-0000-000000000001');
DO $$ BEGIN
  ASSERT (SELECT role FROM outbound_engine.workspace_members
          WHERE user_id = auth.uid()) = 'owner', 'criador deveria ser owner';
END $$;

-- 2) Credenciais invisíveis para o browser
DO $$ BEGIN
  BEGIN
    PERFORM credentials_encrypted FROM outbound_engine.channels;
    RAISE EXCEPTION 'authenticated NÃO deveria ler credentials_encrypted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

-- 3) Usuário B não enxerga nada do workspace A e não consegue escrever nele
SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-000000000002', true);
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM outbound_engine.workspaces) = 0, 'B vê workspace de A';
  ASSERT (SELECT count(*) FROM outbound_engine.leads) = 0, 'B vê leads de A';
  BEGIN
    INSERT INTO outbound_engine.leads (workspace_id, company_name, email)
      VALUES ('11111111-0000-0000-0000-000000000001', 'Intruso', 'x@y.com');
    RAISE EXCEPTION 'B conseguiu inserir lead em A';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

-- 4) FK composta bloqueia mistura entre tenants
INSERT INTO outbound_engine.workspaces (id, name, created_by)
  VALUES ('22222222-0000-0000-0000-000000000002', 'WS B', 'bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO outbound_engine.leads (id, workspace_id, company_name, email)
  VALUES ('d2222222-0000-0000-0000-000000000002', '11111111-0000-0000-0000-000000000001', 'Outro', 'a@b.com');
DO $$ BEGIN
  BEGIN
    INSERT INTO outbound_engine.campaign_leads (workspace_id, campaign_id, lead_id)
      VALUES ('22222222-0000-0000-0000-000000000002', 'e1111111-0000-0000-0000-000000000001',
              'd2222222-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'FK cross-tenant não bloqueou';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;

-- 5) Fila: concorrência 1 por canal via claim_next_job (service_role)
SET LOCAL ROLE service_role;
INSERT INTO outbound_engine.outbound_queue (workspace_id, campaign_lead_id, channel_id, channel_type, idempotency_key, scheduled_for)
SELECT '11111111-0000-0000-0000-000000000001', 'f1111111-0000-0000-0000-000000000001',
       'c1111111-0000-0000-0000-000000000001', 'whatsapp_unofficial', 'job-' || g, now() - interval '1 min'
FROM generate_series(1, 3) g;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM outbound_engine.claim_next_job('c1111111-0000-0000-0000-000000000001', 'w1')) = 1,
    '1º claim deveria pegar 1 job';
  ASSERT (SELECT count(*) FROM outbound_engine.claim_next_job('c1111111-0000-0000-0000-000000000001', 'w2')) = 0,
    '2º claim deveria voltar vazio (já há job processing no canal)';
  BEGIN
    UPDATE outbound_engine.outbound_queue SET status = 'processing' WHERE idempotency_key = 'job-3';
    RAISE EXCEPTION 'índice parcial deveria impedir 2 jobs processing no mesmo canal';
  EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;

-- 6) Resposta inbound cancela todos os jobs queued do campaign_lead
INSERT INTO outbound_engine.messages (workspace_id, lead_id, campaign_lead_id, channel_id, direction, kind, body_text)
  VALUES ('11111111-0000-0000-0000-000000000001', 'd1111111-0000-0000-0000-000000000001',
          'f1111111-0000-0000-0000-000000000001', 'c1111111-0000-0000-0000-000000000001',
          'inbound', 'wpp_text', 'pode mandar sim');
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM outbound_engine.outbound_queue WHERE status = 'queued') = 0, 'inbound não cancelou a fila';
  ASSERT (SELECT count(*) FROM outbound_engine.outbound_queue WHERE cancelled_reason = 'lead_replied') = 2, 'esperava 2 cancelados';
END $$;

-- 7) Opt-out encerra campanha e bloqueia novos envios
UPDATE outbound_engine.leads SET opt_out = true WHERE id = 'd1111111-0000-0000-0000-000000000001';
DO $$ BEGIN
  ASSERT (SELECT state FROM outbound_engine.campaign_leads WHERE id = 'f1111111-0000-0000-0000-000000000001') = 'opted_out';
  BEGIN
    INSERT INTO outbound_engine.outbound_queue (workspace_id, campaign_lead_id, channel_id, channel_type, idempotency_key)
      VALUES ('11111111-0000-0000-0000-000000000001', 'f1111111-0000-0000-0000-000000000001',
              'c1111111-0000-0000-0000-000000000001', 'whatsapp_unofficial', 'job-optout');
    RAISE EXCEPTION 'enfileirou lead com opt_out';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;

-- 8) authenticated não pode chamar funções operacionais da fila
RESET ROLE; SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM outbound_engine.claim_next_job('c1111111-0000-0000-0000-000000000001', 'hacker');
    RAISE EXCEPTION 'authenticated executou claim_next_job';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SELECT 'OK: todos os testes passaram' AS result;
ROLLBACK;
