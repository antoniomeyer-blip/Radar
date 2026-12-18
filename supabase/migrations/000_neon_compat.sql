-- =============================================================================
-- Radar · Migration 000 · Camada de compatibilidade para Postgres fora do Supabase (Neon)
-- -----------------------------------------------------------------------------
-- NÃO rode no Supabase (lá tudo isto já existe). No Neon, rode antes da 001.
-- Cria o mínimo que a 001 espera do Supabase:
--   * roles anon / authenticated / service_role
--   * schema auth com auth.users e auth.uid()
-- auth.uid() lê o claim `sub` do JWT, no formato que o PostgREST/Neon Data API
-- injeta (request.jwt.claims) ou pelo GUC legado request.jwt.claim.sub.
-- =============================================================================
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')          THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role')  THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;

-- O dono do banco precisa poder assumir os papéis (SET ROLE) para testes e para o BFF.
GRANT anon, authenticated, service_role TO CURRENT_USER;

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ), '')::uuid
$$;

GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
GRANT SELECT ON auth.users TO service_role;

COMMIT;
