-- The idle-skip gate must not skip the matchmaker's minute.
--
-- 20261214235900_pvp_timeout_cheap_cron.sql made private.pvp_cron_call return
-- before Vault and before net.http_post on any minute with no overdue match.
-- The pvp-timeout function does more than end overdue matches, though
-- (handleTimeout in supabase/functions/_shared/pvp.ts): once a minute it also
--   * pairs the stools in the queue, "as a net under both": a hidden tab polls
--     nothing (src/lib/pvp/timing.js), so two players who both switched away
--     were only ever matched by this minute, and
--   * puts a claim older than twenty seconds back in the queue
--     (pvp_claim_pairs does it before it pairs), so a claim a crashed call
--     left behind does not hold a stool out for good.
-- With the gate, neither ran while no clock had run out anywhere: both stools
-- stayed 'waiting' until a tab came back to the front and polled.
--
-- So a minute is due when a match is overdue (as before) or when anyone is in
-- the queue, waiting or claimed. That is the minute the matchmaker needs and
-- no other: an empty queue and no overdue match is still an idle minute with
-- no HTTP. The overdue test keeps pvp_matches_due_idx; the waiting test keeps
-- pvp_queue_waiting_idx; the claimed one reads a table that holds only the
-- people searching right now.
--
-- An orphaned match (a seat deleted out of band) is still ended by its own
-- deadline, which the first test covers, so the sweep's orphan pass runs then.
--
-- A new file rather than an edit: 20261214235900 may already be applied, and
-- CREATE OR REPLACE below needs nothing from it but the function's name.
-- supabase/ops/pub_brawl_schedule.sql carries the same body.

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
  )
  OR EXISTS (
    SELECT 1
    FROM public.pvp_queue
    WHERE status = 'claimed'
  );
$fn$;

REVOKE ALL ON FUNCTION private.pvp_timeout_due() FROM PUBLIC, anon, authenticated;
