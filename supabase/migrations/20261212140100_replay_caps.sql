-- A night kept is a row for good, so the keeping has a limit and a pace.
--
-- replay_prune keeps every starred or shared row for ever, and nothing
-- bounded how many a player could make: replay_star and replay_share are
-- callable straight through PostgREST, every call is one UPDATE, and a loop
-- could star a hundred thousand nights (and mint as many public codes) out of
-- fifty ordinary saves refreshed one at a time. Saving was just as free: the
-- edge function walked the whole log before it asked anything, so a flood of
-- saves was a flood of engine runs.
--
--   * A player keeps at most 50 nights (starred, or shared in any way). The
--     fifty-first is refused with 'full'. A night already kept takes no new
--     place, so it can be shared again or starred again at the limit.
--     Unstarring frees a place only for a night that was never shared: a
--     shared night stays kept, since nothing unshares one. The count is taken
--     under a per-player lock, so two requests that arrive together cannot
--     both read 49.
--   * replay_star and replay_share share one pace, 30 a 10 minutes, and say
--     'slow' past it. Both live here and not in the edge function, because a
--     signed-in player can call them without it.
--   * replay_throttle is the pace for saving, 60 an hour. The edge function
--     asks it before it walks a log, so a flood costs a counter and not an
--     engine run. It is a bucket of its own: match_log is the played-match
--     log's, and sharing it would have a night of saves refuse the board.
--
-- replay_put is not limited here. A brawl's tape is written by the server
-- when a match ends, once per match and paced by the brawl's own limits, and
-- the edge function's saves have asked replay_throttle before they get here.
--
-- replay_share is the version from 20261212140000 (it refuses a privacy it
-- does not know) with the pace and the limit added; replay_star gains an
-- answer for a caller with no account, as replay_mine and replay_feed have.
--
-- Idempotent. Function bodies only. Safe on a live database: rows already
-- over the limit are not touched, they simply cannot keep another.

CREATE OR REPLACE FUNCTION public.replay_throttle(p_uid UUID, p_action TEXT)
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
    WHEN 'replay_save' THEN v_max := 60; v_window := 3600;
    WHEN 'replay_keep' THEN v_max := 30; v_window := 600;
    ELSE RETURN FALSE;
  END CASE;

  RETURN public.consume_rate_limit(p_uid, p_action, v_max, v_window);
END;
$$;

-- TRUE when keeping p_id would be one night too many for p_uid. FALSE for a
-- night that is not theirs (the caller answers 'missing') and for one they
-- already keep. The lock is held to the end of the caller's transaction, so
-- the UPDATE that follows is counted by whoever comes next.
CREATE OR REPLACE FUNCTION public.replay_keep_full(p_uid UUID, p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_kept BOOLEAN;
BEGIN
  IF p_uid IS NULL THEN
    RETURN FALSE;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('replay-keep'),
    pg_catalog.hashtext(p_uid::text)
  );
  SELECT (r.starred OR r.share_code IS NOT NULL) INTO v_kept
  FROM public.match_replays r
  WHERE r.id = p_id AND r.owner_id = p_uid;
  IF NOT FOUND OR v_kept THEN
    RETURN FALSE;
  END IF;
  RETURN (
    SELECT pg_catalog.count(*)
    FROM public.match_replays k
    WHERE k.owner_id = p_uid AND (k.starred OR k.share_code IS NOT NULL)
  ) >= 50;
END;
$$;

CREATE OR REPLACE FUNCTION public.replay_star(p_id UUID, p_on BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'auth');
  END IF;
  IF NOT public.replay_throttle(v_uid, 'replay_keep') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'slow');
  END IF;
  -- Only a star can add to the nights kept; taking one off never says 'full'.
  IF COALESCE(p_on, FALSE) AND public.replay_keep_full(v_uid, p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'full');
  END IF;
  UPDATE public.match_replays
  SET starred = COALESCE(p_on, FALSE)
  WHERE id = p_id AND owner_id = v_uid;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.replay_share(p_id UUID, p_privacy TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_code TEXT;
BEGIN
  IF p_privacy IS NULL OR p_privacy NOT IN ('participants', 'friends', 'public') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'bad');
  END IF;
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'auth');
  END IF;
  IF NOT public.replay_throttle(v_uid, 'replay_keep') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'slow');
  END IF;
  IF public.replay_keep_full(v_uid, p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'full');
  END IF;
  UPDATE public.match_replays
  SET privacy = p_privacy,
      share_code = COALESCE(share_code, pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 12))
  WHERE id = p_id AND owner_id = v_uid
  RETURNING share_code INTO v_code;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'code', v_code, 'privacy', p_privacy);
END;
$$;

ALTER FUNCTION public.replay_throttle(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.replay_keep_full(UUID, UUID) OWNER TO postgres;

-- A new function is born executable by anon, authenticated and service_role
-- through default privileges, and REVOKE FROM PUBLIC does not take a direct
-- grant away, so each role is named. The pace is spent by the edge function
-- as service_role; the limit is read only by the two functions above.
REVOKE ALL ON FUNCTION public.replay_throttle(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replay_throttle(UUID, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.replay_keep_full(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.replay_star(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_star(UUID, BOOLEAN) TO authenticated;
REVOKE ALL ON FUNCTION public.replay_share(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_share(UUID, TEXT) TO authenticated;
