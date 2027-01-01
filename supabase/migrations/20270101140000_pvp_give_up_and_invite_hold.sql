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
-- Both seats of a claimed pair lock in player-id order, so two cancels at
-- once cannot deadlock and put a leaver back in the queue. A cancel names
-- the stool it was for (enqueued_at), so a late one cannot stand up a newer
-- sitting.
--
-- An invite used to stay open until it was taken. Thirty minutes on,
-- pvp_invite_get answers missing, and pvp_open_direct will not fill it.
-- A read-only transaction (PostgREST still treating the old STABLE body)
-- answers missing without writing.
--
-- Idempotent. Same grants (service role only). pvp_leave_queue is unchanged.

CREATE OR REPLACE FUNCTION public.pvp_give_up_stool(p_uid UUID, p_since TIMESTAMPTZ DEFAULT NULL)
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
  v_since  TIMESTAMPTZ;
  v_rival  UUID;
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

  SELECT status, claim_token, match_id, enqueued_at
    INTO v_status, v_token, v_match, v_since
  FROM public.pvp_queue
  WHERE user_id = p_uid;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'empty');
  END IF;
  -- A cancel that timed out on the page must not stand up a stool taken since.
  IF p_since IS NOT NULL AND v_since IS DISTINCT FROM p_since THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', v_status, 'match_id', v_match);
  END IF;

  IF v_status = 'claimed' AND v_token IS NOT NULL THEN
    SELECT user_id INTO v_rival
    FROM public.pvp_queue
    WHERE claim_token = v_token AND user_id <> p_uid;
    -- Both cancels of one pair take the two player locks in the same order.
    PERFORM public.pvp_lock_players(p_uid, COALESCE(v_rival, p_uid));
    v_busy := public.pvp_busy(p_uid);
    IF v_busy IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'active', 'match_id', v_busy);
    END IF;
    PERFORM 1 FROM public.pvp_queue
    WHERE user_id IN (p_uid, COALESCE(v_rival, p_uid))
    ORDER BY user_id
    FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.pvp_queue WHERE user_id = p_uid FOR UPDATE;
  END IF;

  -- Read again under the lock. A claim can land between the first look and
  -- this lock; answering from the first look would say left and leave the
  -- stool claimed, and the match could still open.
  SELECT status, claim_token, match_id, enqueued_at
    INTO v_status, v_token, v_match, v_since
  FROM public.pvp_queue
  WHERE user_id = p_uid;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'empty');
  END IF;
  IF p_since IS NOT NULL AND v_since IS DISTINCT FROM p_since THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', v_status, 'match_id', v_match);
  END IF;
  v_busy := public.pvp_busy(p_uid);
  IF v_busy IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'active', 'match_id', v_busy);
  END IF;

  -- The first look saw a waiting stool, and the lock found it claimed. Take
  -- the pair in player-id order. If this seat already holds the higher row
  -- and the rival's row is busy, answer claimed rather than wait into a
  -- deadlock: the caller looks again, and this cancel has not stood up.
  IF v_status = 'claimed' AND v_token IS NOT NULL AND v_rival IS NULL THEN
    SELECT user_id INTO v_rival
    FROM public.pvp_queue
    WHERE claim_token = v_token AND user_id <> p_uid;
    IF v_rival IS NOT NULL AND p_uid < v_rival THEN
      PERFORM public.pvp_lock_players(p_uid, v_rival);
      v_busy := public.pvp_busy(p_uid);
      IF v_busy IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'active', 'match_id', v_busy);
      END IF;
      PERFORM 1 FROM public.pvp_queue WHERE user_id = v_rival FOR UPDATE;
    ELSIF v_rival IS NOT NULL THEN
      BEGIN
        PERFORM 1 FROM public.pvp_queue WHERE user_id = v_rival FOR UPDATE NOWAIT;
      EXCEPTION WHEN lock_not_available THEN
        RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'claimed', 'match_id', v_match);
      END;
      PERFORM public.pvp_lock_players(p_uid, v_rival);
      v_busy := public.pvp_busy(p_uid);
      IF v_busy IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'active', 'match_id', v_busy);
      END IF;
    END IF;
    SELECT status, claim_token, match_id, enqueued_at
      INTO v_status, v_token, v_match, v_since
    FROM public.pvp_queue
    WHERE user_id = p_uid;
    IF p_since IS NOT NULL AND v_since IS DISTINCT FROM p_since THEN
      RETURN pg_catalog.jsonb_build_object('ok', true, 'status', v_status, 'match_id', v_match);
    END IF;
  END IF;

  IF v_status = 'waiting' THEN
    UPDATE public.pvp_queue
    SET status = 'left', claim_token = NULL, claimed_at = NULL
    WHERE user_id = p_uid AND status = 'waiting';
    IF NOT FOUND THEN
      SELECT status, match_id INTO v_status, v_match
      FROM public.pvp_queue WHERE user_id = p_uid;
      RETURN pg_catalog.jsonb_build_object(
        'ok', true, 'status', COALESCE(v_status, 'empty'), 'match_id', v_match
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'left');
  END IF;

  IF v_status = 'claimed' THEN
    UPDATE public.pvp_queue
    SET status = 'left', claim_token = NULL, claimed_at = NULL
    WHERE user_id = p_uid AND status = 'claimed';
    -- The rival is still looking. Put them back with the wait they already
    -- had, and stamp them seen so a near-stale stool is not cleared next.
    IF v_token IS NOT NULL THEN
      UPDATE public.pvp_queue
      SET status = 'waiting', claim_token = NULL, claimed_at = NULL, seen_at = pg_catalog.now()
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

-- VOLATILE: an expired invite is closed as it is read, except in a
-- read-only transaction left over from the old STABLE cache.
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
    IF pg_catalog.current_setting('transaction_read_only') = 'off' THEN
      UPDATE public.pvp_invites
      SET status = 'cancelled'
      WHERE code = v_row.code AND status = 'open';
    END IF;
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
  IF v_match IS NULL THEN
    IF v_row->>'status' = 'waiting' AND pg_catalog.current_setting('transaction_read_only') = 'off' THEN
      UPDATE public.pvp_queue
      SET seen_at = pg_catalog.now()
      WHERE user_id = p_uid AND status = 'waiting'
        AND seen_at < pg_catalog.now() - INTERVAL '20 seconds';
    END IF;
  END IF;
  SELECT pg_catalog.count(*)::integer INTO v_waiting
  FROM public.pvp_queue
  WHERE status = 'waiting'
    AND seen_at >= pg_catalog.now() - INTERVAL '5 minutes';
  IF v_match IS NULL THEN
    RETURN v_row || pg_catalog.jsonb_build_object('waiting', COALESCE(v_waiting, 0));
  END IF;
  RETURN v_row || pg_catalog.jsonb_build_object(
    'match', public.pvp_load(v_match),
    'waiting', COALESCE(v_waiting, 0)
  );
END;
$$;

-- Same body as 20261228130100, and an invite past its half hour is not filled.
CREATE OR REPLACE FUNCTION public.pvp_open_direct(p_body JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID := COALESCE(NULLIF(p_body->>'id', '')::uuid, pg_catalog.gen_random_uuid());
  v_a UUID := (p_body->'players'->0->>'user_id')::uuid;
  v_b UUID := (p_body->'players'->1->>'user_id')::uuid;
  v_code TEXT := NULLIF(p_body->>'invite_code', '');
  v_row JSONB;
  v_views JSONB;
BEGIN
  IF v_a IS NULL OR v_b IS NULL OR v_a = v_b THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'bad');
  END IF;
  PERFORM public.pvp_lock_players(v_a, v_b);
  IF public.pvp_busy(v_a) IS NOT NULL OR public.pvp_busy(v_b) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'busy');
  END IF;
  IF v_code IS NOT NULL THEN
    UPDATE public.pvp_invites
    SET status = 'filled', match_id = v_id
    WHERE code = v_code AND status = 'open' AND host_id IN (v_a, v_b)
      AND created_at >= pg_catalog.now() - INTERVAL '30 minutes';
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'taken');
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(4815162342);
  UPDATE public.pvp_queue
  SET status = 'left', claim_token = NULL, claimed_at = NULL
  WHERE user_id IN (v_a, v_b) AND status IN ('waiting', 'claimed');
  INSERT INTO public.pvp_matches (
    id, kind, status, version, seed, state, setup, rules, night, state_hash, deadline, gang_id, invite_code
  ) VALUES (
    v_id, p_body->>'kind', 'active',
    (p_body->'state'->>'version')::integer,
    (p_body->>'seed')::integer,
    p_body->'state', p_body->'setup', p_body->'rules', p_body->'night',
    p_body->>'hash',
    (p_body->>'deadline')::timestamptz,
    NULLIF(p_body->>'gang_id', '')::uuid,
    v_code
  );
  FOR v_row IN SELECT * FROM pg_catalog.jsonb_array_elements(p_body->'players') LOOP
    INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name)
    VALUES (v_id, (v_row->>'user_id')::uuid, v_row->>'seat', (v_row->>'rating')::integer, v_row->>'name');
  END LOOP;
  FOR v_views IN SELECT * FROM pg_catalog.jsonb_array_elements(p_body->'views') LOOP
    INSERT INTO public.pvp_views (match_id, user_id, version, payload)
    VALUES (v_id, (v_views->>'user_id')::uuid, (p_body->'state'->>'version')::integer, v_views->'payload');
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'match_id', v_id, 'spent', v_code IS NOT NULL);
END;
$$;

ALTER FUNCTION public.pvp_give_up_stool(UUID, TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.pvp_invite_get(TEXT) OWNER TO postgres;
ALTER FUNCTION public.pvp_queue_peek(UUID) OWNER TO postgres;
ALTER FUNCTION public.pvp_open_direct(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pvp_give_up_stool(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_invite_get(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_queue_peek(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_open_direct(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_give_up_stool(UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_invite_get(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_queue_peek(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_open_direct(JSONB) TO service_role;
