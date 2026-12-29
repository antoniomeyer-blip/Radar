-- =============================================================================
-- 005: aquecimento automático dos canais
-- Só acrescenta colunas. Canais que já existem continuam no modo manual.
-- =============================================================================
BEGIN;

ALTER TABLE outbound_engine.channels
  ADD COLUMN warmup_auto       boolean     NOT NULL DEFAULT false,
  ADD COLUMN warmup_target     integer     NOT NULL DEFAULT 60 CHECK (warmup_target BETWEEN 1 AND 1000),
  ADD COLUMN warmup_good_days  smallint    NOT NULL DEFAULT 0 CHECK (warmup_good_days >= 0),
  ADD COLUMN warmup_checked_at timestamptz NOT NULL DEFAULT now();

GRANT SELECT (warmup_auto, warmup_target, warmup_good_days, warmup_checked_at),
      INSERT (warmup_auto, warmup_target),
      UPDATE (warmup_auto, warmup_target)
  ON outbound_engine.channels TO authenticated;

COMMIT;
