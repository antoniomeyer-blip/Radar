-- =============================================================================
-- Radar · Migration 003 · Ajustes para o Cloudflare Workers grátis (bcrypt no banco, job de card)
-- -----------------------------------------------------------------------------
-- O app roda em Cloudflare Workers (plano grátis: 10 ms de CPU por requisição).
-- Um hash forte não cabe nisso, então o bcrypt roda no banco: o Worker só espera
-- a resposta (tempo de espera não conta como CPU).
-- Hashes antigos (scrypt$...) deixam de valer: recrie a senha com create-user.mjs.
-- =============================================================================
BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
-- Supabase já tem pgcrypto em extensions; em outro Postgres ela pode estar em public.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- bcrypt custo 10; o texto da senha só existe como parâmetro da chamada.
CREATE OR REPLACE FUNCTION auth.hash_password(p_password text)
RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, extensions, public AS $$
  SELECT crypt(p_password, gen_salt('bf', 10));
$$;

CREATE OR REPLACE FUNCTION auth.check_password(p_user_id uuid, p_password text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, extensions, public AS $$
  SELECT coalesce(
    (SELECT u.password_hash LIKE '$2_$%' AND u.password_hash = crypt(p_password, u.password_hash)
       FROM auth.users u WHERE u.id = p_user_id),
    false);
$$;

REVOKE EXECUTE ON FUNCTION auth.hash_password(text), auth.check_password(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION auth.hash_password(text), auth.check_password(uuid, text) TO service_role;

COMMIT;

-- Card PNG do Cavalo de Troia passa a ser desenhado pelo scraper-worker (Chromium),
-- não mais no app (Satori estoura os 10 ms de CPU do Workers grátis).
ALTER TYPE outbound_engine.scrape_job_kind ADD VALUE IF NOT EXISTS 'card';
