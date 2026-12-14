-- pvp-timeout was the top database-time consumer: pg_cron called it every
-- minute, and private.pvp_cron_call always read Vault and posted through
-- pg_net, including the minutes when nobody's clock had run out.
--
-- The minute schedule stays. When nothing is due the function returns
-- before Vault and before net.http_post. A match that really times out is
-- still posted on the next tick, within about a minute. replay-prune is
-- unchanged: it does not take this early return.
--
-- Live matches are status = 'active'. One whose deadline has passed stays
-- active until this job finishes it — that row is the pending timeout.
-- Finished rows are not due. There is no separate pending status on
-- pvp_matches (the check allows active and finished only).
--
-- The EXISTS is covered by the partial index from
-- 20261110130000_pvp_matches.sql:
--   pvp_matches_due_idx ON public.pvp_matches (deadline) WHERE status = 'active'
-- A second index on the same predicate would be written on every clock
-- update, so this migration does not add one. scripts/check-migrations.sh
-- fails if the plan stops using that index.
--
-- Secrets stay in Vault, read the same way as supabase/ops/pub_brawl_schedule.sql.
-- Nothing named PVP_CRON_SECRET is written here.
--
-- Idempotent. pg_cron is not on the scratch Postgres in
-- scripts/check-migrations.sh; scheduling is skipped there and applied
-- where the extension is already installed (hosted projects, and the ops
-- file, which creates it). Re-running unschedules the named jobs first.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.pvp_timeout_due()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public.pvp_matches
    WHERE status = 'active'
      AND deadline IS NOT NULL
      AND deadline <= pg_catalog.now()
  );
$fn$;

CREATE OR REPLACE FUNCTION private.pvp_cron_call(p_function text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_base text;
  v_secret text;
BEGIN
  IF p_function NOT IN ('pvp-timeout', 'replay-prune') THEN
    RAISE EXCEPTION 'pvp_cron_call: % is not a scheduled function', p_function;
  END IF;
  -- Cheap path: an idle minute does no HTTP. See the comment block below.
  IF p_function = 'pvp-timeout' AND NOT private.pvp_timeout_due() THEN
    RETURN NULL;
  END IF;
  SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'tt_functions_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'tt_pvp_cron_secret';
  IF v_base IS NULL OR v_base = '' OR v_secret IS NULL OR v_secret = '' THEN
    RAISE WARNING 'pvp cron vault secrets missing';
    RETURN NULL;
  END IF;
  RETURN net.http_post(
    url := rtrim(v_base, '/') || '/' || p_function,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-pvp-cron-secret', v_secret),
    timeout_milliseconds := 10000
  );
END;
$fn$;

-- Nightly. cron.job_run_details keeps every minute of pvp-timeout forever
-- unless something deletes it. 04:15 UTC is a quiet hour after replay-prune.
CREATE OR REPLACE FUNCTION private.prune_cron_run_details()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_n bigint;
BEGIN
  DELETE FROM cron.job_run_details
  WHERE end_time < pg_catalog.now() - INTERVAL '7 days';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

REVOKE ALL ON FUNCTION private.pvp_timeout_due() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.pvp_cron_call(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.prune_cron_run_details() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Early-return path. Executed by scripts/check-migrations.sh on the scratch
-- database, which has no vault and no pg_net:
--
--   SELECT private.pvp_timeout_due();
--   -- false when no active match has deadline <= now(). The EXISTS uses
--   -- pvp_matches_due_idx.
--
--   SELECT private.pvp_cron_call('pvp-timeout');
--   -- NULL. Returns on the branch above, before vault.decrypted_secrets
--   -- and before net.http_post. If that branch were missing, this call
--   -- would raise invalid_schema_name (vault is not installed).
--
--   -- Insert an active row with deadline <= now(): pvp_timeout_due() is
--   -- true, and pvp_cron_call('pvp-timeout') takes the Vault/net path, so
--   -- a real timeout is still handled on the same minute schedule.
--   -- A finished row, or an active row whose deadline is still ahead,
--   -- stays on the cheap path. replay-prune never takes it.
-- ---------------------------------------------------------------------------

DO $schedule$
DECLARE
  v_jobid bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron is not installed; pvp-timeout and cron-detail-prune were not scheduled';
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job
    WHERE jobname IN ('pvp-timeout', 'replay-prune', 'cron-detail-prune')
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  PERFORM cron.schedule(
    'pvp-timeout',
    '* * * * *',
    'SELECT private.pvp_cron_call(''pvp-timeout'')'
  );
  -- 03:17 UTC is 13:17 in Brisbane: a quiet hour for the bar. Same command
  -- as before; unschedule-then-schedule keeps a re-run from stacking jobs.
  PERFORM cron.schedule(
    'replay-prune',
    '17 3 * * *',
    'SELECT private.pvp_cron_call(''replay-prune'')'
  );
  PERFORM cron.schedule(
    'cron-detail-prune',
    '15 4 * * *',
    'SELECT private.prune_cron_run_details()'
  );
END
$schedule$;
