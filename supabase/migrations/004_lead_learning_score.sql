-- =============================================================================
-- Radar · Migration 004 · Interesse em cursos (nota 0-100 por lead)
-- -----------------------------------------------------------------------------
-- O scraper-worker (job 'profile') lê Instagram, LinkedIn e Google Meu Negócio;
-- o app extrai os sinais com IA e calcula a nota. Uma linha por lead.
-- `sources` guarda o texto lido só até a nota sair: depois ficam a contagem e o
-- status de cada rede. Opt-out apaga a avaliação (LGPD).
-- Aditiva: nenhuma tabela existente muda. Rodar antes de publicar o código.
-- =============================================================================
BEGIN;

CREATE TABLE outbound_engine.lead_learning_scores (
  lead_id       uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  -- informados pelo vendedor
  linkedin_url  text CHECK (linkedin_url IS NULL OR linkedin_url ~ '^https://([a-z]{2,3}\.)?linkedin\.com/in/[^/?#\s]+/?$'),
  linkedin_text text CHECK (length(linkedin_text) <= 20000),
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'collected', 'scored', 'insufficient', 'failed')),
  score         smallint CHECK (score BETWEEN 0 AND 100),          -- NULL = sem base para pontuar
  history_score smallint CHECK (history_score BETWEEN 0 AND 100),  -- já faz cursos
  intent_score  smallint CHECK (intent_score BETWEEN 0 AND 100),   -- expectativa de fazer novos
  band          text CHECK (band IN ('high', 'medium', 'low')),
  confidence    text CHECK (confidence IN ('high', 'medium', 'low')),
  summary       text,
  signals       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(signals) = 'array'),
  sources       jsonb NOT NULL DEFAULT '{}'::jsonb,
  model_meta    jsonb NOT NULL DEFAULT '{}'::jsonb,
  error         text,
  collected_at  timestamptz,
  scored_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, lead_id)
    REFERENCES outbound_engine.leads (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX lead_learning_scores_rank_idx
  ON outbound_engine.lead_learning_scores (workspace_id, score DESC NULLS LAST);
CREATE TRIGGER lead_learning_scores_updated_at BEFORE UPDATE ON outbound_engine.lead_learning_scores
  FOR EACH ROW EXECUTE FUNCTION outbound_engine.tg_set_updated_at();

-- Opt-out: apaga a avaliação junto.
CREATE OR REPLACE FUNCTION outbound_engine.tg_opt_out_drop_learning()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM outbound_engine.lead_learning_scores WHERE lead_id = NEW.id;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION outbound_engine.tg_opt_out_drop_learning() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER leads_opt_out_drop_learning AFTER UPDATE OF opt_out ON outbound_engine.leads
  FOR EACH ROW WHEN (NEW.opt_out AND NOT OLD.opt_out)
  EXECUTE FUNCTION outbound_engine.tg_opt_out_drop_learning();

-- O usuário só informa o LinkedIn; nota e sinais são escritos pelo service_role.
REVOKE ALL ON outbound_engine.lead_learning_scores FROM anon, authenticated;
GRANT SELECT ON outbound_engine.lead_learning_scores TO authenticated;
GRANT INSERT (lead_id, workspace_id, linkedin_url, linkedin_text),
      UPDATE (linkedin_url, linkedin_text) ON outbound_engine.lead_learning_scores TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON outbound_engine.lead_learning_scores TO service_role;

ALTER TABLE outbound_engine.lead_learning_scores ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_learning_scores_select ON outbound_engine.lead_learning_scores FOR SELECT TO authenticated
  USING (outbound_engine.is_member(workspace_id));
CREATE POLICY lead_learning_scores_insert ON outbound_engine.lead_learning_scores FOR INSERT TO authenticated
  WITH CHECK (outbound_engine.can_write(workspace_id));
CREATE POLICY lead_learning_scores_update ON outbound_engine.lead_learning_scores FOR UPDATE TO authenticated
  USING (outbound_engine.can_write(workspace_id)) WITH CHECK (outbound_engine.can_write(workspace_id));
CREATE POLICY lead_learning_scores_service_role ON outbound_engine.lead_learning_scores FOR ALL TO service_role
  USING (true) WITH CHECK (true);

COMMIT;

-- Job do scraper-worker que lê as redes do lead (fora da transação: ADD VALUE).
ALTER TYPE outbound_engine.scrape_job_kind ADD VALUE IF NOT EXISTS 'profile';
