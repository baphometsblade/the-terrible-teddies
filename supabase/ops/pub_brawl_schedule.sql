-- Pub Brawl's clock and replay retention, scheduled inside Postgres.
-- The functions and the pvp-timeout / cron-detail-prune jobs also live in
-- supabase/migrations/20261214235900_pvp_timeout_cheap_cron.sql, which is
-- what CI applies. This file still creates pg_cron, pg_net and the jobs for
-- a database that has not enabled them. Re-running it is safe: a named job
-- is unscheduled before it is scheduled again.
--
-- The scratch Postgres in scripts/check-migrations.sh has no pg_cron, pg_net
-- or Vault, so this file is not a migration by itself. Apply it once per
-- project, after the functions are deployed, through the SQL editor or the
-- Management API, if the migration's schedule step reported that pg_cron
-- was not installed.
--
-- Vault holds the values; nothing secret is written here. Before running:
--   select vault.create_secret('<random 32+ bytes>', 'tt_pvp_cron_secret');
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1', 'tt_functions_url');
-- The same random value is the PVP_CRON_SECRET function secret.
-- pvp-timeout returns before reading those secrets when no active match is
-- past its deadline and nobody is in the queue. Keep that branch in step with
-- the newest migration that defines it (20261228130000, whose seen_at column
-- it reads: without that file this one stops here and changes nothing, so
-- apply the migrations first).

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net;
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
  )
  OR EXISTS (
    SELECT 1
    FROM public.pvp_queue
    WHERE status = 'waiting'
      AND seen_at >= pg_catalog.now() - INTERVAL '5 minutes'
  )
  OR EXISTS (
    SELECT 1
    FROM public.pvp_queue
    WHERE status = 'claimed'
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
  -- Cheap path: an idle minute does no HTTP. Same branch as the migration.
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

-- Unschedule first so a re-run replaces the command instead of leaving the
-- old one, which posted on every minute.
DO $unschedule$
DECLARE
  v_jobid bigint;
BEGIN
  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname IN ('pvp-timeout', 'replay-prune', 'cron-detail-prune')
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
END
$unschedule$;

-- Turns also end lazily on the next sync or move. This sweep catches seats
-- where both players have gone quiet. The function itself returns before
-- the HTTP call when pvp_timeout_due() is false.
SELECT cron.schedule('pvp-timeout', '* * * * *', $$SELECT private.pvp_cron_call('pvp-timeout')$$);
-- 03:17 UTC is 13:17 in Brisbane: a quiet hour for the bar.
SELECT cron.schedule('replay-prune', '17 3 * * *', $$SELECT private.pvp_cron_call('replay-prune')$$);
-- 04:15 UTC. cron.job_run_details otherwise keeps every minute forever.
SELECT cron.schedule('cron-detail-prune', '15 4 * * *', $$SELECT private.prune_cron_run_details()$$);

-- 04:40 UTC: the nightly prune of spent reward tickets. 20261215120000
-- schedules it itself, but only when pg_cron was already installed at the
-- moment that migration ran. A project that turns pg_cron on afterwards (this
-- file's route) gets the job here, and nothing prunes the tickets until it
-- does. Re-running replaces the job rather than stacking it. Without the
-- function (that migration is not applied yet) there is nothing to schedule.
DO $reward_prune$
DECLARE
  v_jobid bigint;
BEGIN
  IF to_regprocedure('private.prune_reward_tickets()') IS NULL THEN
    RAISE NOTICE 'private.prune_reward_tickets() is not there (20261215120000 is not applied); reward-ticket-prune was not scheduled';
    RETURN;
  END IF;
  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'reward-ticket-prune'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
  PERFORM cron.schedule('reward-ticket-prune', '40 4 * * *', 'SELECT private.prune_reward_tickets()');
END
$reward_prune$;
