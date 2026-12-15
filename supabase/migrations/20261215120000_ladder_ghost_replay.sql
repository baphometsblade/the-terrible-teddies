-- A ladder ghost fight is paid only after the reward edge function
-- replays the action log from the seed and the ghost deck this database
-- locked. Kind 'ladder' rides the same ticket, lock and apply functions
-- as a house fight. apply_verified_house_reward books the rating through
-- ladder_book_result, which is also what the old report calls.
--
-- A client that sends no locked deal still takes the attested path, with
-- the same floor, the same 24-win cap and the same daily rating cap.
-- TODO(ladder-legacy): remove that branch once cached clients are gone.
-- A locked deal is never paid by both paths. A forfeit of a locked,
-- unpaid ticket books one loss and closes the ticket so the replay
-- cannot book it again.
--
-- Closed tickets are kept for 30 days so a repeat apply or report still
-- finds the receipt. Open tickets with no receipt go after 2 days.
-- The prune is a nightly pg_cron job, unscheduled by name before it is
-- scheduled again. Gems are not touched.

ALTER TABLE public.reward_tickets DROP CONSTRAINT IF EXISTS reward_tickets_kind;
ALTER TABLE public.reward_tickets
  ADD CONSTRAINT reward_tickets_kind CHECK (kind IN ('house', 'practice', 'ladder'));

CREATE OR REPLACE FUNCTION public.issue_reward_ticket(p_kind TEXT, p_deal JSONB DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_kind TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_kind, ''::text)));
  v_open public.reward_tickets%ROWTYPE;
  v_id   UUID;
  v_at   TIMESTAMPTZ;
  v_seed INTEGER;
  v_deal JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_kind NOT IN ('house', 'practice', 'ladder') THEN
    RAISE EXCEPTION 'bad ticket' USING ERRCODE = '22023';
  END IF;
  -- A deal from the client is not stored. The edge function locks the one
  -- it sampled. An array here is a confused caller, not a deck.
  IF p_deal IS NOT NULL AND jsonb_typeof(p_deal) <> 'object' THEN
    RAISE EXCEPTION 'bad ticket' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_open FROM public.reward_tickets
  WHERE user_id = v_uid AND redeemed_at IS NULL
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  -- The same fight asking twice (a remount) gets the ticket it already has,
  -- including the seed and the locked deal. A different kind is a different
  -- fight and falls through, which closes this row before the insert.
  IF FOUND AND v_open.kind = v_kind AND v_open.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'ticket_id', v_open.id, 'issued_at', v_open.created_at,
      'kind', v_open.kind, 'seed', v_open.seed, 'deal', v_open.deal, 'replay', true
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'reward_ticket', 30, 600) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  IF FOUND THEN
    UPDATE public.reward_tickets
       SET redeemed_at = pg_catalog.now(), won = FALSE, counted = FALSE
     WHERE id = v_open.id AND redeemed_at IS NULL;
  END IF;

  v_seed := pg_catalog.hashtext(pg_catalog.gen_random_uuid()::text);

  BEGIN
    INSERT INTO public.reward_tickets (user_id, kind, seed)
    VALUES (v_uid, v_kind, v_seed)
    RETURNING id, created_at, seed INTO v_id, v_at, v_seed;
  EXCEPTION WHEN unique_violation THEN
    SELECT id, created_at, kind, seed, deal
      INTO v_id, v_at, v_kind, v_seed, v_deal
    FROM public.reward_tickets
    WHERE user_id = v_uid AND redeemed_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'ticket_id', v_id, 'issued_at', v_at,
      'kind', v_kind, 'seed', v_seed, 'deal', v_deal, 'replay', true
    );
  END;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'ticket_id', v_id, 'issued_at', v_at,
    'kind', v_kind, 'seed', v_seed, 'deal', NULL, 'replay', false
  );
END;
$$;

-- The edge function writes the dealt cards. Authenticated callers cannot.
-- A ladder deal must name the open match and carry that match's deck
-- snapshot. The ghost list is not taken from the client.
CREATE OR REPLACE FUNCTION public.lock_reward_deal(
  p_user UUID,
  p_ticket UUID,
  p_deal JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket public.reward_tickets%ROWTYPE;
  v_deck   INTEGER[];
  v_match  UUID;
BEGIN
  IF p_user IS NULL OR p_ticket IS NULL OR p_deal IS NULL OR jsonb_typeof(p_deal) <> 'object' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT (p_deal ? 'player_ids' AND p_deal ? 'opponent_ids') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deal');
  END IF;

  -- Kind is read before any lock so a ladder deal can take the match row
  -- first. report_ladder_result takes that same order. Taking the ticket
  -- first deadlocks against it, and taking the match without a lock lets
  -- the attested report pay in the gap before this deal is visible.
  SELECT * INTO v_ticket FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = p_user;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_ticket.kind = 'ladder' THEN
    IF COALESCE(p_deal->>'match_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'match');
    END IF;
    IF jsonb_typeof(p_deal->'ghost_deck') <> 'array' OR jsonb_typeof(p_deal->'opponent_ids') <> 'array' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deal');
    END IF;
    v_match := (p_deal->>'match_id')::uuid;
    SELECT deck INTO v_deck FROM public.ladder_matches
    WHERE id = v_match AND challenger_id = p_user AND status = 'open'
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'match');
    END IF;
    IF pg_catalog.to_jsonb(v_deck) IS DISTINCT FROM p_deal->'ghost_deck' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deal');
    END IF;
  END IF;

  SELECT * INTO v_ticket FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = p_user
  FOR UPDATE;
  IF NOT FOUND OR v_ticket.redeemed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_ticket.deal IS NOT NULL AND v_ticket.deal ? 'opponent_ids' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'ticket_id', v_ticket.id,
      'seed', v_ticket.seed, 'deal', v_ticket.deal, 'issued_at', v_ticket.created_at,
      'kind', v_ticket.kind
    );
  END IF;

  UPDATE public.reward_tickets
     SET deal = p_deal
   WHERE id = v_ticket.id AND deal IS NULL
  RETURNING * INTO v_ticket;

  IF v_ticket.id IS NULL THEN
    SELECT * INTO v_ticket FROM public.reward_tickets WHERE id = p_ticket AND user_id = p_user;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'ticket_id', v_ticket.id,
    'seed', v_ticket.seed, 'deal', v_ticket.deal, 'issued_at', v_ticket.created_at,
    'kind', v_ticket.kind
  );
END;
$$;

-- One place the rating, the wins and the caps move. report_ladder_result
-- and apply_verified_house_reward both call it. A reported match returns
-- the receipt and does not grant again. Service role only: the caller
-- has already checked the account.
CREATE OR REPLACE FUNCTION public.ladder_book_result(
  p_user UUID,
  p_match_id UUID,
  p_won BOOLEAN,
  p_forfeit BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
    IF NOT public.social_rate_limit('social_result') THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_match.status = 'reported' THEN
    RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('replay', true);
  END IF;

  IF NOT public.social_rate_limit('social_result') THEN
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
$$;

-- A locked ghost deal is paid only by the replay. No locked deal: the old
-- attested result, with the caps inside ladder_book_result.
--
-- TODO(ladder-legacy): remove the legacy call once every shipped client
-- locks a deal and cached copies of the old bundle are gone.
CREATE OR REPLACE FUNCTION public.report_ladder_result(
  p_match_id UUID,
  p_won BOOLEAN,
  p_forfeit BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_match  public.ladder_matches%ROWTYPE;
  v_ticket public.reward_tickets%ROWTYPE;
  v_id     UUID;
  v_json   JSONB;
  v_locked BOOLEAN := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_match_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  -- Match first, then the ticket. lock_reward_deal and the ladder branch
  -- of apply_verified_house_reward use the same order. The ticket is read
  -- under this lock, so a deal that commits while we wait is visible and
  -- is not also paid here.
  SELECT * INTO v_match FROM public.ladder_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND OR v_match.challenger_id <> v_uid THEN
    IF NOT public.social_rate_limit('social_result') THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT id INTO v_id FROM public.reward_tickets
  WHERE user_id = v_uid
    AND kind = 'ladder'
    AND pg_catalog.lower(deal->>'match_id') = p_match_id::text
    AND (deal ? 'opponent_ids')
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_id IS NOT NULL THEN
    SELECT * INTO v_ticket FROM public.reward_tickets WHERE id = v_id;
    v_locked := v_ticket.deal IS NOT NULL AND (v_ticket.deal ? 'opponent_ids');
  END IF;

  IF v_locked THEN
    IF v_match.status = 'reported'
       OR v_ticket.proof_hash IS NOT NULL
       OR v_ticket.redeemed_at IS NOT NULL THEN
      RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('replay', true);
    END IF;
    -- A walk-away is a loss. It books once. The ticket then looks redeemed,
    -- so a later replay cannot grant a win on top.
    IF COALESCE(p_forfeit, false) THEN
      v_json := public.ladder_book_result(v_uid, p_match_id, false, true);
      IF v_json->>'ok' = 'true' OR v_json->>'replay' = 'true' THEN
        UPDATE public.reward_tickets
           SET redeemed_at = pg_catalog.now(), won = FALSE, counted = FALSE
         WHERE id = v_ticket.id AND redeemed_at IS NULL AND proof_hash IS NULL;
      END IF;
      RETURN v_json;
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unverified');
  END IF;

  IF v_match.status = 'reported' THEN
    RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('replay', true);
  END IF;

  -- TODO(ladder-legacy): client-attested win. The caps stay in ladder_book_result.
  RETURN public.ladder_book_result(v_uid, p_match_id, COALESCE(p_won, false), COALESCE(p_forfeit, false));
END;
$$;

-- Pays a replay the edge function has already accepted. House and practice
-- still pay coins and XP from the server streak. A ladder ticket pays the
-- rating, the wins and the receipt, and does not touch the till.
CREATE OR REPLACE FUNCTION public.apply_verified_house_reward(
  p_user UUID,
  p_ticket UUID,
  p_hash TEXT,
  p_won BOOLEAN,
  p_damage INTEGER,
  p_healing INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket public.reward_tickets%ROWTYPE;
  v_wallet public.pack_wallet%ROWTYPE;
  v_player public.players%ROWTYPE;
  v_today  DATE;
  v_used   INTEGER;
  v_count  BOOLEAN;
  v_streak INTEGER;
  v_coins  INTEGER;
  v_xp     INTEGER;
  v_damage INTEGER;
  v_heal   INTEGER;
  v_match  UUID;
  v_book   JSONB;
  v_kind   TEXT;
  v_match_text TEXT;
BEGIN
  IF p_user IS NULL OR p_ticket IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{1,64}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'hash');
  END IF;

  SELECT kind, deal->>'match_id' INTO v_kind, v_match_text
  FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = p_user;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_kind = 'ladder' THEN
    IF COALESCE(v_match_text, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'match');
    END IF;
    v_match := v_match_text::uuid;
    PERFORM 1 FROM public.ladder_matches
    WHERE id = v_match AND challenger_id = p_user
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'match');
    END IF;
  END IF;

  SELECT * INTO v_ticket FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = p_user
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_ticket.deal IS NULL OR NOT (v_ticket.deal ? 'opponent_ids') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unlocked');
  END IF;

  IF v_ticket.kind = 'ladder' THEN
    v_match := (v_ticket.deal->>'match_id')::uuid;
    -- Already paid, by this replay or by a forfeit. Do not grant again.
    IF v_ticket.proof_hash IS NOT NULL OR v_ticket.redeemed_at IS NOT NULL THEN
      RETURN public.ladder_receipt(v_match) || pg_catalog.jsonb_build_object(
        'replay', true,
        'mismatch', (v_ticket.proof_hash IS NOT NULL AND v_ticket.proof_hash IS DISTINCT FROM p_hash)
          OR (v_ticket.proof_hash IS NULL AND p_won IS TRUE AND v_ticket.won IS NOT TRUE)
      );
    END IF;
    IF v_ticket.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
    END IF;
    v_book := public.ladder_book_result(p_user, v_match, p_won IS TRUE, false);
    IF COALESCE(v_book->>'ok', 'false') <> 'true' AND COALESCE(v_book->>'replay', 'false') <> 'true' THEN
      RETURN v_book;
    END IF;
    UPDATE public.reward_tickets
       SET redeemed_at = pg_catalog.now(),
           won = COALESCE((v_book->>'won')::boolean, false),
           counted = false,
           proof_hash = p_hash
     WHERE id = v_ticket.id AND proof_hash IS NULL AND redeemed_at IS NULL;
    RETURN v_book;
  END IF;

  IF v_ticket.proof_hash IS NOT NULL OR v_ticket.redeemed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', v_ticket.won IS TRUE,
      'replay', true,
      'mismatch', v_ticket.proof_hash IS DISTINCT FROM p_hash,
      'counted', COALESCE(v_ticket.counted, false),
      'coins', v_ticket.coins,
      'xp', v_ticket.xp,
      'won', v_ticket.won IS TRUE
    );
  END IF;

  IF v_ticket.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
  END IF;

  INSERT INTO public.players (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_player FROM public.players WHERE user_id = p_user FOR UPDATE;

  INSERT INTO public.pack_wallet (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_wallet FROM public.pack_wallet WHERE user_id = p_user FOR UPDATE;

  IF p_won IS TRUE
     AND v_wallet.win_marked_at IS NOT NULL
     AND v_wallet.win_marked_at > pg_catalog.clock_timestamp() - INTERVAL '2 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'repeat');
  END IF;

  IF NOT public.consume_rate_limit(p_user, 'pack_win', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_streak := COALESCE(v_player.current_win_streak, 0);
  IF p_won IS TRUE THEN
    v_streak := v_streak + 1;
    v_coins := 25 + 5 * v_streak;
    v_xp := 50;
  ELSE
    v_streak := 0;
    v_coins := 5;
    v_xp := 20;
  END IF;
  v_coins := LEAST(v_coins, 1000);
  v_damage := LEAST(GREATEST(COALESCE(p_damage, 0), 0), 10000);
  v_heal := LEAST(GREATEST(COALESCE(p_healing, 0), 0), 10000);

  v_today := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  IF v_wallet.reward_wins_day IS DISTINCT FROM v_today THEN
    v_used := 0;
  ELSE
    v_used := COALESCE(v_wallet.reward_wins_today, 0);
  END IF;
  v_count := p_won IS TRUE AND v_used < 48;

  UPDATE public.reward_tickets
     SET redeemed_at = pg_catalog.now(),
         won = p_won IS TRUE,
         counted = v_count,
         proof_hash = p_hash,
         coins = v_coins,
         xp = v_xp
   WHERE id = v_ticket.id AND proof_hash IS NULL;

  IF v_count THEN
    UPDATE public.pack_wallet
       SET wins = wins + 1,
           win_marked_at = pg_catalog.clock_timestamp(),
           reward_wins_day = v_today,
           reward_wins_today = v_used + 1
     WHERE user_id = p_user;
  END IF;

  UPDATE public.players SET
    total_wins = COALESCE(total_wins, 0) + (CASE WHEN p_won IS TRUE THEN 1 ELSE 0 END),
    total_losses = COALESCE(total_losses, 0) + (CASE WHEN p_won IS TRUE THEN 0 ELSE 1 END),
    total_battles = COALESCE(total_battles, 0) + 1,
    wins = COALESCE(wins, 0) + (CASE WHEN p_won IS TRUE THEN 1 ELSE 0 END),
    losses = COALESCE(losses, 0) + (CASE WHEN p_won IS TRUE THEN 0 ELSE 1 END),
    current_win_streak = v_streak,
    best_win_streak = GREATEST(COALESCE(best_win_streak, 0), v_streak),
    total_damage_dealt = COALESCE(total_damage_dealt, 0) + v_damage,
    total_healing_done = COALESCE(total_healing_done, 0) + v_heal,
    coins = COALESCE(coins, 0) + v_coins,
    experience = LEAST(10000, COALESCE(experience, 0) + v_xp),
    battle_xp = LEAST(10000, COALESCE(experience, 0) + v_xp),
    xp = LEAST(10000, COALESCE(experience, 0) + v_xp),
    level = LEAST(100, GREATEST(COALESCE(level, 1), 1 + (LEAST(10000, COALESCE(experience, 0) + v_xp) / 100)))
  WHERE user_id = p_user;

  RETURN pg_catalog.jsonb_build_object(
    'ok', p_won IS TRUE,
    'won', p_won IS TRUE,
    'counted', v_count,
    'replay', false,
    'coins', v_coins,
    'xp', v_xp,
    'reason', CASE WHEN p_won IS TRUE AND NOT v_count THEN 'capped' ELSE NULL END
  );
END;
$$;

-- Closed or expired tickets older than 30 days, and open tickets with no
-- receipt older than 2 days. A receipt the client may still ask for — a
-- proof, or a redeemed win or loss — stays until that 30-day window is
-- over. A second apply or report inside the window reads the row and
-- does not pay again.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.prune_reward_tickets()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_n bigint;
BEGIN
  DELETE FROM public.reward_tickets AS t
  WHERE NOT (
    -- Receipt still inside the repeat-lookup window.
    (
      t.proof_hash IS NOT NULL
      OR (t.redeemed_at IS NOT NULL AND t.won IS NOT NULL)
    )
    AND COALESCE(t.redeemed_at, t.created_at) > pg_catalog.now() - INTERVAL '30 days'
  )
  AND (
    (t.redeemed_at IS NOT NULL AND t.redeemed_at < pg_catalog.now() - INTERVAL '30 days')
    OR (
      t.redeemed_at IS NULL
      AND t.proof_hash IS NULL
      AND t.created_at < pg_catalog.now() - INTERVAL '2 days'
    )
    OR (
      t.redeemed_at IS NULL
      AND t.proof_hash IS NOT NULL
      AND t.created_at < pg_catalog.now() - INTERVAL '30 days'
    )
  );
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

ALTER FUNCTION public.issue_reward_ticket(TEXT, JSONB) OWNER TO postgres;
ALTER FUNCTION public.lock_reward_deal(UUID, UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.ladder_book_result(UUID, UUID, BOOLEAN, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION private.prune_reward_tickets() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.issue_reward_ticket(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_reward_ticket(TEXT, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.lock_reward_deal(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_reward_deal(UUID, UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.ladder_book_result(UUID, UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ladder_book_result(UUID, UUID, BOOLEAN, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION private.prune_reward_tickets() FROM PUBLIC, anon, authenticated;

-- Idempotent. pg_cron is not on the scratch Postgres in
-- scripts/check-migrations.sh; scheduling is skipped there and applied
-- where the extension is already installed. Re-running unschedules the
-- named job first so the nights do not stack.
DO $schedule$
DECLARE
  v_jobid bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron is not installed; reward-ticket-prune was not scheduled';
    RETURN;
  END IF;

  FOR v_jobid IN
    SELECT jobid FROM cron.job WHERE jobname = 'reward-ticket-prune'
  LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;

  -- 04:40 UTC, after cron-detail-prune at 04:15. A quiet hour.
  PERFORM cron.schedule(
    'reward-ticket-prune',
    '40 4 * * *',
    'SELECT private.prune_reward_tickets()'
  );
END
$schedule$;
