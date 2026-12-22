-- Two openings that share a player can no longer both succeed.
--
-- pvp_open_match and pvp_open_direct refuse to seat a player who is already
-- in an active match (pvp_busy) and then insert the match and its seats. The
-- check is a plain read, so until the first opening commits the second cannot
-- see it: two accepters of one invite, or an invite accepted while the same
-- player is being paired from the queue, both passed the check and the host
-- sat in two active matches at once, each settling on its own and each moving
-- the host's rating.
--
-- Each opening now takes a transaction lock per player, the lower id first so
-- two openings that share players cannot wait on each other in a circle,
-- before it looks at pvp_busy. The second opening waits for the first to
-- commit and then finds the player busy. The key is the player's id under a
-- 'pvp:' prefix: a different space from the 'rate:' locks the rate limiter
-- takes and from the pairing lock in pvp_claim_pairs.
--
-- The invite is also spent here, in the same transaction that seats the
-- players, instead of by a second call after the match exists. The edge
-- function used to open the match and then call pvp_invite_fill, ignoring the
-- answer, so a second accepter that lost the invite still kept a live match;
-- and undoing a match once the host's client may have seen it is worse than not
-- opening it. An invite that is no longer open answers 'taken' and nothing is
-- written. pvp_invite_fill stays as it was, for any caller that wants it.
--
-- Idempotent. Same grants as before (service role only).

-- Internal: the same two locks for every opening. Not for clients, and not for
-- the service role either; only the definers below call it.
CREATE OR REPLACE FUNCTION public.pvp_lock_players(p_a UUID, p_b UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pvp:' || LEAST(p_a, p_b)::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pvp:' || GREATEST(p_a, p_b)::text, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.pvp_lock_players(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pvp_open_match(p_body JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token UUID := (p_body->>'token')::uuid;
  v_id UUID := COALESCE(NULLIF(p_body->>'id', '')::uuid, pg_catalog.gen_random_uuid());
  v_a UUID;
  v_b UUID;
  v_players JSONB;
  v_row JSONB;
  v_views JSONB;
BEGIN
  v_a := (p_body->'players'->0->>'user_id')::uuid;
  v_b := (p_body->'players'->1->>'user_id')::uuid;
  IF v_token IS NULL OR v_a IS NULL OR v_b IS NULL OR v_a = v_b THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'bad');
  END IF;
  PERFORM public.pvp_lock_players(v_a, v_b);
  IF public.pvp_busy(v_a) IS NOT NULL OR public.pvp_busy(v_b) IS NOT NULL THEN
    PERFORM public.pvp_release_claim(v_token);
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'busy');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.pvp_queue
    WHERE user_id = v_a AND status = 'claimed' AND claim_token = v_token
  ) OR NOT EXISTS (
    SELECT 1 FROM public.pvp_queue
    WHERE user_id = v_b AND status = 'claimed' AND claim_token = v_token
  ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'claim');
  END IF;

  INSERT INTO public.pvp_matches (
    id, kind, status, version, seed, state, setup, rules, night, state_hash,
    deadline, gang_id
  ) VALUES (
    v_id,
    p_body->>'kind',
    'active',
    (p_body->'state'->>'version')::integer,
    (p_body->>'seed')::integer,
    p_body->'state',
    p_body->'setup',
    p_body->'rules',
    p_body->'night',
    p_body->>'hash',
    (p_body->>'deadline')::timestamptz,
    NULLIF(p_body->>'gang_id', '')::uuid
  );

  FOR v_row IN SELECT * FROM pg_catalog.jsonb_array_elements(p_body->'players') LOOP
    INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name)
    VALUES (
      v_id,
      (v_row->>'user_id')::uuid,
      v_row->>'seat',
      (v_row->>'rating')::integer,
      v_row->>'name'
    );
  END LOOP;

  FOR v_views IN SELECT * FROM pg_catalog.jsonb_array_elements(p_body->'views') LOOP
    INSERT INTO public.pvp_views (match_id, user_id, version, payload)
    VALUES (
      v_id,
      (v_views->>'user_id')::uuid,
      (p_body->'state'->>'version')::integer,
      v_views->'payload'
    );
  END LOOP;

  UPDATE public.pvp_queue
  SET status = 'matched', match_id = v_id, claim_token = NULL
  WHERE claim_token = v_token;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'match_id', v_id);
END;
$$;

-- Direct open for a friend or gang invite. No queue claim. Both seats are
-- inserted here; the edge function has already built the state.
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
    WHERE code = v_code AND status = 'open' AND host_id IN (v_a, v_b);
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'taken');
    END IF;
  END IF;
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
  -- 'spent' tells the edge function the invite is already filled. A database
  -- without this migration answers without it, and the edge function then
  -- fills the invite itself, as it did before.
  RETURN pg_catalog.jsonb_build_object('ok', true, 'match_id', v_id, 'spent', v_code IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.pvp_open_match(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_open_match(JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.pvp_open_direct(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_open_direct(JSONB) TO service_role;
