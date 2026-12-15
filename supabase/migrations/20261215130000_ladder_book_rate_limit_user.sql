-- Hotfix for 20261215120000_ladder_ghost_replay.sql.
-- ladder_book_result rate-limited through social_rate_limit, which reads
-- auth.uid(). The verified ladder path calls it from apply_verified_house_reward
-- as the service role, where auth.uid() is null, so every verified ladder
-- result raised "not signed in" and the edge function answered reason "pay".
-- Rate-limit against p_user instead, with the same 10 per 600 seconds.
-- The attested path still reaches this function through report_ladder_result,
-- where p_user is auth.uid(), so its limit is unchanged.

CREATE OR REPLACE FUNCTION public.ladder_book_result(p_user uuid, p_match_id uuid, p_won boolean, p_forfeit boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_match    public.ladder_matches%ROWTYPE;
  v_won      BOOLEAN;
  v_delta    INTEGER;
  v_theirs   INTEGER;
  v_applied  INTEGER;
  v_low      UUID;
  v_high     UUID;
  v_attested INTEGER;
BEGIN
  IF p_user IS NULL OR p_match_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_match FROM public.ladder_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND OR v_match.challenger_id <> p_user THEN
    IF NOT public.consume_rate_limit(p_user, 'social_result', 10, 600) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_match.status = 'reported' THEN
    RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('replay', true);
  END IF;

  IF NOT public.consume_rate_limit(p_user, 'social_result', 10, 600) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;

  IF v_match.status <> 'open' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'closed');
  END IF;

  -- A forfeit is a loss. The flag never upgrades a result into a win, so it
  -- cannot be used to skip the floor on a victory. Fifteen seconds is the
  -- shortest a dealt fight can honestly be over.
  v_won := COALESCE(p_won, false);
  IF COALESCE(p_forfeit, false) THEN
    v_won := false;
  ELSIF v_match.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
  END IF;

  -- Both ladder rows are locked in uuid order before anything reads or moves
  -- them, so a challenger and a ghost reporting against each other at the
  -- same moment cannot deadlock.
  IF p_user < v_match.ghost_id THEN
    v_low := p_user; v_high := v_match.ghost_id;
  ELSE
    v_low := v_match.ghost_id; v_high := p_user;
  END IF;
  PERFORM public.ladder_touch(v_low);
  PERFORM public.ladder_touch(v_high);

  -- Twenty-four attested wins a day. Past that the ticket still closes, so
  -- it cannot be replayed tomorrow, and neither book moves.
  IF v_won THEN
    SELECT day_attested INTO v_attested FROM public.ladder_players WHERE user_id = p_user;
    IF COALESCE(v_attested, 0) >= 24 THEN
      UPDATE public.ladder_matches SET
        status = 'reported',
        won = TRUE,
        delta = 0,
        reported_at = pg_catalog.now()
      WHERE id = v_match.id;
      UPDATE public.ladder_players
         SET day_attested = day_attested + 1
       WHERE user_id = p_user;
      RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('capped', true, 'replay', false);
    END IF;
  END IF;

  v_delta := public.ladder_delta(v_match.challenger_rating, v_match.ghost_rating, v_won);
  v_theirs := public.ladder_delta(v_match.ghost_rating, v_match.challenger_rating, NOT v_won);

  IF p_user = v_low THEN
    v_applied := public.ladder_grant(p_user, v_delta, v_won);
    PERFORM public.ladder_grant(v_match.ghost_id, v_theirs, NOT v_won);
  ELSE
    PERFORM public.ladder_grant(v_match.ghost_id, v_theirs, NOT v_won);
    v_applied := public.ladder_grant(p_user, v_delta, v_won);
  END IF;

  IF v_won THEN
    UPDATE public.ladder_players
       SET day_attested = day_attested + 1
     WHERE user_id = p_user;
  END IF;

  UPDATE public.ladder_matches SET
    status = 'reported',
    won = v_won,
    delta = v_applied,
    reported_at = pg_catalog.now()
  WHERE id = v_match.id;

  RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('replay', false);
END;
$function$;

ALTER FUNCTION public.ladder_book_result(UUID, UUID, BOOLEAN, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ladder_book_result(UUID, UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ladder_book_result(UUID, UUID, BOOLEAN, BOOLEAN) TO service_role;
