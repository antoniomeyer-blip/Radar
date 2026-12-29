-- =============================================================================
-- Radar · Migration 006 · LGPD por lead (base legal e descadastro por contato)
-- -----------------------------------------------------------------------------
-- `legal_basis`: por que o lead pode ser contatado. O padrão é legítimo interesse,
-- a base usual da prospecção B2B; o vendedor troca e anota o motivo em /leads.
-- `suppressed_contacts`: e-mails e telefones de quem pediu para sair, só como hash.
-- O descadastro passa a valer para o contato: apagar o lead e captar a mesma
-- empresa de novo não reabre a conversa.
-- Aditiva. Rodar antes de publicar o código.
-- =============================================================================
BEGIN;

ALTER TABLE outbound_engine.leads
  ADD COLUMN legal_basis text NOT NULL DEFAULT 'legitimate_interest'
    CHECK (legal_basis IN ('legitimate_interest', 'consent', 'contract')),
  ADD COLUMN legal_basis_note text CHECK (length(legal_basis_note) <= 500);

CREATE TABLE outbound_engine.suppressed_contacts (
  workspace_id uuid NOT NULL REFERENCES outbound_engine.workspaces(id) ON DELETE CASCADE,
  contact_hash text NOT NULL CHECK (contact_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, contact_hash)
);

CREATE OR REPLACE FUNCTION outbound_engine.contact_hash(ws uuid, contact text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT encode(sha256(convert_to(ws::text || ':' || lower(contact), 'UTF8')), 'hex')
$$;

-- Descadastro grava os contatos do lead. Leads de teste e da demonstração ficam de fora.
CREATE OR REPLACE FUNCTION outbound_engine.tg_lead_suppress_contacts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO outbound_engine.suppressed_contacts (workspace_id, contact_hash)
  SELECT NEW.workspace_id, outbound_engine.contact_hash(NEW.workspace_id, c)
    FROM unnest(ARRAY[NEW.email, NEW.whatsapp_e164]) AS c
   WHERE c IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER leads_suppress_contacts AFTER INSERT OR UPDATE OF opt_out, email, whatsapp_e164 ON outbound_engine.leads
  FOR EACH ROW WHEN (NEW.opt_out AND NOT (NEW.enrichment_data ? 'test_lead' OR NEW.enrichment_data ? 'demo'))
  EXECUTE FUNCTION outbound_engine.tg_lead_suppress_contacts();

-- Contato descadastrado entrando de novo, em lead novo ou editado: o lead já nasce descadastrado.
-- O UPDATE separado faz valer as regras de opt-out que já existem (fila, campanhas, avaliação).
CREATE OR REPLACE FUNCTION outbound_engine.tg_lead_check_suppressed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM outbound_engine.suppressed_contacts s
        WHERE s.workspace_id = NEW.workspace_id
          AND s.contact_hash IN (outbound_engine.contact_hash(NEW.workspace_id, NEW.email),
                                 outbound_engine.contact_hash(NEW.workspace_id, NEW.whatsapp_e164))) THEN
    UPDATE outbound_engine.leads SET opt_out = true WHERE id = NEW.id AND NOT opt_out;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER leads_check_suppressed AFTER INSERT OR UPDATE OF email, whatsapp_e164 ON outbound_engine.leads
  FOR EACH ROW WHEN (NOT NEW.opt_out AND NOT (NEW.enrichment_data ? 'test_lead' OR NEW.enrichment_data ? 'demo'))
  EXECUTE FUNCTION outbound_engine.tg_lead_check_suppressed();

REVOKE EXECUTE ON FUNCTION outbound_engine.tg_lead_suppress_contacts(), outbound_engine.tg_lead_check_suppressed()
  FROM PUBLIC, anon, authenticated;

-- Quem já pediu para sair antes desta migração.
INSERT INTO outbound_engine.suppressed_contacts (workspace_id, contact_hash)
SELECT l.workspace_id, outbound_engine.contact_hash(l.workspace_id, c)
  FROM outbound_engine.leads l, unnest(ARRAY[l.email, l.whatsapp_e164]) AS c
 WHERE l.opt_out AND c IS NOT NULL AND NOT (l.enrichment_data ? 'test_lead' OR l.enrichment_data ? 'demo')
ON CONFLICT DO NOTHING;

-- Só as funções acima e o service_role mexem na lista.
REVOKE ALL ON outbound_engine.suppressed_contacts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON outbound_engine.suppressed_contacts TO service_role;
ALTER TABLE outbound_engine.suppressed_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY suppressed_contacts_service_role ON outbound_engine.suppressed_contacts FOR ALL TO service_role
  USING (true) WITH CHECK (true);

COMMIT;
