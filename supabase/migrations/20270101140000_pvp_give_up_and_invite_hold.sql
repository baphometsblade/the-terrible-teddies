-- Pub Brawl: an explicit cancel can stand up from a claimed stool, an invite
-- expires, and a status look says how many stools are waiting.
--
-- pvp_leave_queue still lets go of a waiting stool only. A page that is
-- closing sends that leave, and a leave that arrives after a rival has sat
-- down must not cancel the match being dealt. "Leave the queue", walking out
-- of the pub, and any other cancel the player asked for call
-- pvp_give_up_stool instead: a claimed pair is released, the rival goes back
-- to waiting with the wait they already had, and a match that opened first
-- is returned so the caller can sit at it.
--
-- An invite used to stay open until it was taken. A host who changed decks,
-- or whose seasonal cards went out of season, could still be seated hours
-- later. Thirty minutes on, pvp_invite_get answers missing, the same as a
-- code that was never left.
--
-- Idempotent. Same grants (service role only). pvp_leave_queue is unchanged.

CREATE OR REPLACE FUNCTION public.pvp_give_up_stool(p_uid UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_busy   UUID;
  v_status TEXT;
  v_token  UUID;
  v_match  UUID;
BEGIN
  IF p_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'auth');
  END IF;
  -- An opening for this player finishes first, so pvp_busy sees a match that
  -- was being written as the cancel arrived.
  PERFORM public.pvp_lock_players(p_uid, p_uid);
  v_busy := public.pvp_busy(p_uid);
  IF v_busy IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'active', 'match_id', v_busy);
  END IF;

  SELECT status, claim_token, match_id
    INTO v_status, v_token, v_match
  FROM public.pvp_queue
  WHERE user_id = p_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'empty');
  END IF;

  IF v_status = 'waiting' THEN
    UPDATE public.pvp_queue
    SET status = 'left', claim_token = NULL, claimed_at = NULL
    WHERE user_id = p_uid AND status = 'waiting';
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'left');
  END IF;

  IF v_status = 'claimed' THEN
    UPDATE public.pvp_queue
    SET status = 'left', claim_token = NULL, claimed_at = NULL
    WHERE user_id = p_uid AND status = 'claimed';
    -- The rival is still looking. Put them back with the wait they already
    -- had, so the cancel does not send them to the back of the bar.
    IF v_token IS NOT NULL THEN
      UPDATE public.pvp_queue
      SET status = 'waiting', claim_token = NULL, claimed_at = NULL
      WHERE claim_token = v_token AND status = 'claimed' AND user_id <> p_uid;
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'left');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'status', COALESCE(v_status, 'empty'),
    'match_id', v_match
  );
END;
$$;

-- VOLATILE: an expired invite is closed as it is read.
CREATE OR REPLACE FUNCTION public.pvp_invite_get(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.pvp_invites%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.pvp_invites WHERE code = pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, '')));
  IF NOT FOUND OR v_row.status <> 'open' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  IF v_row.created_at < pg_catalog.now() - INTERVAL '30 minutes' THEN
    UPDATE public.pvp_invites
    SET status = 'cancelled'
    WHERE code = v_row.code AND status = 'open';
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'code', v_row.code,
    'host_id', v_row.host_id,
    'deck', v_row.deck,
    'rating', v_row.rating,
    'name', v_row.display_name,
    'kind', v_row.kind,
    'rules', v_row.rules,
    'gang_id', v_row.gang_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.pvp_queue_peek(p_uid UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row JSONB;
  v_match UUID;
  v_waiting INTEGER;
BEGIN
  v_row := public.pvp_queue_row(p_uid);
  v_match := NULLIF(v_row->>'match_id', '')::uuid;
  SELECT pg_catalog.count(*)::integer INTO v_waiting
  FROM public.pvp_queue
  WHERE status = 'waiting'
    AND seen_at >= pg_catalog.now() - INTERVAL '5 minutes';
  IF v_match IS NULL THEN
    IF v_row->>'status' = 'waiting' AND pg_catalog.current_setting('transaction_read_only') = 'off' THEN
      UPDATE public.pvp_queue
      SET seen_at = pg_catalog.now()
      WHERE user_id = p_uid AND status = 'waiting'
        AND seen_at < pg_catalog.now() - INTERVAL '20 seconds';
    END IF;
    RETURN v_row || pg_catalog.jsonb_build_object('waiting', COALESCE(v_waiting, 0));
  END IF;
  RETURN v_row || pg_catalog.jsonb_build_object(
    'match', public.pvp_load(v_match),
    'waiting', COALESCE(v_waiting, 0)
  );
END;
$$;

ALTER FUNCTION public.pvp_give_up_stool(UUID) OWNER TO postgres;
ALTER FUNCTION public.pvp_invite_get(TEXT) OWNER TO postgres;
ALTER FUNCTION public.pvp_queue_peek(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pvp_give_up_stool(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_invite_get(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_queue_peek(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_give_up_stool(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_invite_get(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_queue_peek(UUID) TO service_role;
