-- A stool in the Pub Brawl queue is given up when nobody is sitting on it.
--
-- pvp_claim_pairs paired every 'waiting' row however old it was, and a row
-- left 'waiting' only through the "Leave the queue" button. A tab closed, a
-- phone put away or a battery gone flat left the stool behind for good, and
-- the next player to join was paired with nobody: a rated match against an
-- empty chair, a loss on the record of a player who was not there, and, for
-- as long as that match ran, "busy" for them everywhere else.
--
-- The row now carries when its player was last heard from (seen_at):
--   * pvp_enqueue stamps it,
--   * pvp_queue_peek (the read behind every status poll) refreshes it, at most
--     every 20 seconds, so a poll every 3 seconds does not write every time,
--   * pvp_claim_pairs stands up anybody unheard of for 5 minutes before it
--     pairs, and
--   * private.pvp_timeout_due stops counting them, so a queue of empty chairs
--     does not make every minute a due one.
--
-- Five minutes, because a hidden tab still counts as sitting there: it asks
-- about once a minute (QUEUE_HIDDEN_POLL_MS in src/lib/pvp/timing.js, whose
-- test holds it to the interval below), and a browser is allowed to be late.
-- A client from before that asks nothing while hidden, so it loses its stool
-- after five minutes in the background and is told so when it comes back.
--
-- Two smaller things in the functions this file has to redefine anyway:
--   * pvp_enqueue takes the player's opening lock (pvp_lock_players) before
--     it looks at pvp_busy. A join sent while a match for the same player was
--     being opened read "free", waited for the row, and turned the 'matched'
--     row back into a waiting stool under a live match.
--   * pvp_claim_pairs puts expired claims back after it has the pairing lock
--     rather than before, so every row it holds, it holds under that lock.
--     Whoever has the lock instead is doing the same sweep.
--
-- Idempotent. Same signatures, answers and grants (service role only).

ALTER TABLE public.pvp_queue
  ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now();

CREATE OR REPLACE FUNCTION public.pvp_enqueue(
  p_uid UUID, p_deck INTEGER[], p_rating INTEGER, p_name TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_busy UUID;
  v_name TEXT;
BEGIN
  IF p_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'auth');
  END IF;
  IF NOT public.pvp_deck_ok(p_deck) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'deck');
  END IF;
  IF NOT public.pvp_rate(p_uid, 'pvp_queue') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'slow');
  END IF;
  -- An opening in progress for this player finishes first, so pvp_busy sees it.
  PERFORM public.pvp_lock_players(p_uid, p_uid);
  v_busy := public.pvp_busy(p_uid);
  IF v_busy IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'active', 'match_id', v_busy);
  END IF;
  v_name := pg_catalog.left(pg_catalog.btrim(COALESCE(p_name, '')), 24);
  IF pg_catalog.length(v_name) < 2 THEN
    v_name := public.ladder_display_name(p_uid);
  END IF;

  INSERT INTO public.pvp_queue (user_id, deck, rating, display_name, status, match_id, claim_token, enqueued_at, seen_at)
  VALUES (p_uid, p_deck, COALESCE(p_rating, 1000), v_name, 'waiting', NULL, NULL, pg_catalog.now(), pg_catalog.now())
  ON CONFLICT (user_id) DO UPDATE
    SET deck = EXCLUDED.deck,
        rating = EXCLUDED.rating,
        display_name = EXCLUDED.display_name,
        status = 'waiting',
        match_id = NULL,
        claim_token = NULL,
        enqueued_at = pg_catalog.now(),
        claimed_at = NULL,
        seen_at = pg_catalog.now()
    WHERE public.pvp_queue.status IN ('waiting', 'left', 'matched');

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'ok', true,
      'status', q.status,
      'match_id', q.match_id,
      'enqueued_at', q.enqueued_at
    )
    FROM public.pvp_queue q WHERE q.user_id = p_uid
  );
END;
$$;

-- VOLATILE now that it writes. PostgREST runs a function it believes to be
-- STABLE in a read-only transaction, and it believes what its schema cache
-- held before this file until that is reloaded; the read has to go on
-- answering in between, so it only writes where it may.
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
    RETURN v_row;
  END IF;
  RETURN v_row || pg_catalog.jsonb_build_object('match', public.pvp_load(v_match));
END;
$$;

CREATE OR REPLACE FUNCTION public.pvp_claim_pairs(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER := LEAST(40, GREATEST(1, COALESCE(p_limit, 20)));
  v_a RECORD;
  v_b RECORD;
  v_ids UUID[] := ARRAY[]::UUID[];
  v_token UUID;
  v_out JSONB := '[]'::jsonb;
  v_window INTEGER;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(4815162342) THEN
    RETURN v_out;
  END IF;

  UPDATE public.pvp_queue
  SET status = 'waiting', claim_token = NULL, claimed_at = NULL
  WHERE status = 'claimed' AND claimed_at < pg_catalog.now() - INTERVAL '20 seconds';

  -- Nobody is sitting there. The same five minutes as pvp_timeout_due.
  UPDATE public.pvp_queue
  SET status = 'left', claim_token = NULL, claimed_at = NULL
  WHERE status = 'waiting' AND seen_at < pg_catalog.now() - INTERVAL '5 minutes';

  FOR v_a IN
    SELECT * FROM public.pvp_queue
    WHERE status = 'waiting'
    ORDER BY enqueued_at
    FOR UPDATE
  LOOP
    IF v_a.user_id = ANY (v_ids) THEN
      CONTINUE;
    END IF;
    IF public.pvp_busy(v_a.user_id) IS NOT NULL THEN
      CONTINUE;
    END IF;
    v_window := public.pvp_window(v_a.enqueued_at);
    SELECT * INTO v_b
    FROM public.pvp_queue q
    WHERE q.status = 'waiting'
      AND q.user_id <> v_a.user_id
      AND NOT (q.user_id = ANY (v_ids))
      AND public.pvp_busy(q.user_id) IS NULL
      AND pg_catalog.abs(q.rating - v_a.rating) <= GREATEST(v_window, public.pvp_window(q.enqueued_at))
    ORDER BY pg_catalog.abs(q.rating - v_a.rating), q.enqueued_at
    LIMIT 1
    FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    v_token := pg_catalog.gen_random_uuid();
    v_ids := v_ids || v_a.user_id || v_b.user_id;
    UPDATE public.pvp_queue
    SET status = 'claimed', claim_token = v_token, claimed_at = pg_catalog.now()
    WHERE user_id IN (v_a.user_id, v_b.user_id);
    v_out := v_out || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'token', v_token,
      'a', pg_catalog.jsonb_build_object(
        'user_id', v_a.user_id, 'deck', v_a.deck, 'rating', v_a.rating, 'name', v_a.display_name,
        'enqueued_at', v_a.enqueued_at
      ),
      'b', pg_catalog.jsonb_build_object(
        'user_id', v_b.user_id, 'deck', v_b.deck, 'rating', v_b.rating, 'name', v_b.display_name,
        'enqueued_at', v_b.enqueued_at
      )
    ));
    IF pg_catalog.jsonb_array_length(v_out) >= v_limit THEN
      EXIT;
    END IF;
  END LOOP;
  RETURN v_out;
END;
$$;

ALTER FUNCTION public.pvp_queue_peek(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pvp_enqueue(UUID, INTEGER[], INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_queue_peek(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pvp_claim_pairs(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_enqueue(UUID, INTEGER[], INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_queue_peek(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pvp_claim_pairs(INTEGER) TO service_role;

-- The matchmaker's minute (20261222130200) is due for people, not for chairs.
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
      AND seen_at >= pg_catalog.now() - INTERVAL '5 minutes'
  )
  OR EXISTS (
    SELECT 1
    FROM public.pvp_queue
    WHERE status = 'claimed'
  );
$fn$;

REVOKE ALL ON FUNCTION private.pvp_timeout_due() FROM PUBLIC, anon, authenticated;
