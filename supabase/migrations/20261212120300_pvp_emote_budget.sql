-- Emotes get a budget of their own.
--
-- An emote is legal at any time, from either seat, and every one bumps the
-- match version. Every move must carry the exact current version, so an
-- opponent mashing the emote button (the action budget allows ten a second)
-- made the mover's clicks come back stale over and over, each needing a
-- re-sync and a retry on a 90 second clock. Dropping the version bump would
-- change every state hash and strand the stored replays, so the engine is left
-- alone and the emote is rationed instead: 6 in any 30 seconds, per player.
-- That is plenty of banter for a table, and at most a dozen version bumps a
-- minute from one seat where the action budget allowed six hundred.
--
-- pvp_rate with its body as it was (the three buckets from
-- 20261205191000_atomic_rate_limits.sql) plus the new one. Apply this before
-- the pvp-action function that spends it: an action pvp_rate does not know
-- answers FALSE, so until then every emote would read as "slow".
--
-- Idempotent. Same grants as before (service role only).

CREATE OR REPLACE FUNCTION public.pvp_rate(p_uid UUID, p_action TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max    INTEGER;
  v_window INTEGER;
BEGIN
  IF p_uid IS NULL THEN
    RETURN FALSE;
  END IF;
  CASE p_action
    WHEN 'pvp_queue' THEN v_max := 30; v_window := 600;
    WHEN 'pvp_action' THEN v_max := 600; v_window := 60;
    WHEN 'pvp_invite' THEN v_max := 20; v_window := 600;
    WHEN 'pvp_emote' THEN v_max := 6; v_window := 30;
    ELSE RETURN FALSE;
  END CASE;

  RETURN public.consume_rate_limit(p_uid, p_action, v_max, v_window);
END;
$$;

REVOKE ALL ON FUNCTION public.pvp_rate(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_rate(UUID, TEXT) TO service_role;
