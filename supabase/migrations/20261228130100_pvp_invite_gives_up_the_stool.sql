-- Sitting down to an invite gives up the stool in the queue.
--
-- pvp_open_direct seated two players and never looked at pvp_queue. A player
-- who was waiting there when a friend took up their invite (or who took one
-- up) stayed 'waiting' for the whole match: pvp_claim_pairs passes over a busy
-- player, and pairs them again the moment the match ends. The end screen of a
-- brawl with a friend turned into a rated match against a stranger that nobody
-- had asked for.
--
-- The stool goes in the transaction that seats them, and only once the invite
-- is spent: an opening answered 'busy' or 'taken' writes nothing, so a player
-- turned away from a table keeps their place in the queue. A claim goes too:
-- the rival it was held for is turned away by pvp_open_match, whose busy check
-- waits for this transaction and puts the rival back in the queue.
--
-- Everything else is 20261212120400's body. The client also asks to leave the
-- queue when it sees a match that did not come from there (PubBrawl.jsx), for
-- a database without this file.
--
-- Idempotent. Same grant as before (service role only).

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
  -- Both players stand up from the queue. The matchmaker's own lock first: it
  -- holds rows of the queue in an order of its own, and it never waits for an
  -- opening, so waiting for it here cannot go round in a circle.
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
  -- 'spent' tells the edge function the invite is already filled. A database
  -- without this migration answers without it, and the edge function then
  -- fills the invite itself, as it did before.
  RETURN pg_catalog.jsonb_build_object('ok', true, 'match_id', v_id, 'spent', v_code IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.pvp_open_direct(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_open_direct(JSONB) TO service_role;
