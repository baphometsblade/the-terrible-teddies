-- Stop trusting a client win flag for rewards.
--
-- House and practice fights are dealt on the device. The server cannot
-- replay them: the board is not the live Pub Brawl engine. What it can do
-- is refuse a win that was not dealt here. issue_reward_ticket stores a
-- nonce and a start time. record_pack_win redeems that row once, and only
-- after 15 seconds, and only 48 counted wins per UTC day. A second call for
-- the same ticket, and a second counted win inside 2 seconds, do not move
-- the binder. The 2-second collapse still happens before consume_rate_limit,
-- so a retry does not spend the window.
--
-- Ladder ghost matches were already one ticket, redeemed once, with an
-- 8-second floor and an 80-point daily rating cap. The win flag is still
-- the client's, because the ghost does not play the hand back. The floor is
-- now 15 seconds, and 24 attested wins a UTC day close the ticket without
-- moving either player's book. social_rate_limit('social_result') already
-- spends consume_rate_limit.
--
-- Live Pub Brawl is settled by the edge function from the shared engine.
-- pvp_settle now pays only when the stored winner, the stored state and the
-- submitted state agree, the match has an action, and (unless it was a
-- timeout or a forfeit) it lasted 15 seconds. A second call returns the
-- result it already stored.
--
-- claim_retention_mark checks the condition against rows this server wrote
-- or bounded. Level and damage still arrive through the rate-limited client
-- sync; those marks also require server-settled fights. Stars require the
-- server pack ledger to hold the set. There is no login-streak table.
-- Coins for a mark still live in the save. A mark the server cannot see is
-- refused (PT403) and is not stored.
--
-- Idempotent. Safe on live rows: new columns default, existing wins and
-- marks stay, and the bare record_pack_win() call no longer counts.
-- Gems are not touched.

ALTER TABLE public.pack_wallet
  ADD COLUMN IF NOT EXISTS reward_wins_day DATE,
  ADD COLUMN IF NOT EXISTS reward_wins_today INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.ladder_players
  ADD COLUMN IF NOT EXISTS day_attested INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.reward_tickets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  redeemed_at TIMESTAMPTZ,
  won         BOOLEAN,
  counted     BOOLEAN,
  CONSTRAINT reward_tickets_kind CHECK (kind IN ('house', 'practice'))
);

CREATE UNIQUE INDEX IF NOT EXISTS reward_one_open_ticket
  ON public.reward_tickets (user_id)
  WHERE redeemed_at IS NULL;

CREATE INDEX IF NOT EXISTS reward_tickets_user_idx
  ON public.reward_tickets (user_id, created_at DESC);

ALTER TABLE public.reward_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reward_tickets FROM PUBLIC, anon, authenticated;

-- Week and day rollover also clears the attested-win cap.
CREATE OR REPLACE FUNCTION public.ladder_touch(p_uid UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
  v_day    DATE := (pg_catalog.timezone('utc', pg_catalog.now()))::date;
  v_row    public.ladder_players%ROWTYPE;
  v_rating INTEGER;
  v_place  INTEGER;
  v_ribbon TEXT;
  v_try    INTEGER := 0;
  v_code   TEXT;
BEGIN
  INSERT INTO public.ladder_players (user_id, rating, peak_rating, season_id, day_key)
  VALUES (p_uid, 1000, 1000, v_season, v_day)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = p_uid FOR UPDATE;
  v_rating := v_row.rating;

  IF v_row.referral_code IS NULL THEN
    WHILE v_try < 5 AND v_code IS NULL LOOP
      v_try := v_try + 1;
      v_code := pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 10);
      BEGIN
        UPDATE public.ladder_players
        SET referral_code = v_code
        WHERE user_id = p_uid AND referral_code IS NULL;
      EXCEPTION WHEN unique_violation THEN
        v_code := NULL;
      END;
    END LOOP;
  END IF;

  IF v_row.season_id IS DISTINCT FROM v_season THEN
    IF (COALESCE(v_row.week_wins, 0) + COALESCE(v_row.week_losses, 0)) > 0
       AND v_row.ribbon_season IS DISTINCT FROM v_row.season_id THEN
      SELECT 1 + pg_catalog.count(*) INTO v_place
      FROM public.ladder_players o
      WHERE o.season_id = v_row.season_id
        AND o.user_id <> p_uid
        AND (o.week_wins + o.week_losses) > 0
        AND (
          o.week_delta > v_row.week_delta
          OR (o.week_delta = v_row.week_delta AND o.rating > v_row.rating)
        );
      v_ribbon := CASE
        WHEN v_place = 1 THEN 'Top stool'
        WHEN v_place <= 3 THEN 'On the podium'
        WHEN v_place <= 10 THEN 'Trouble'
        ELSE 'Showed up'
      END;
    END IF;

    v_rating := public.ladder_soft(v_row.rating);
    UPDATE public.ladder_players SET
      rating = v_rating,
      season_id = v_season,
      week_wins = 0,
      week_losses = 0,
      week_delta = 0,
      day_gain = 0,
      day_loss = 0,
      day_attested = 0,
      day_key = v_day,
      ribbon = COALESCE(v_ribbon, ribbon),
      ribbon_season = CASE WHEN v_ribbon IS NOT NULL THEN v_row.season_id ELSE ribbon_season END,
      updated_at = pg_catalog.now()
    WHERE user_id = p_uid;
  ELSIF v_row.day_key IS DISTINCT FROM v_day THEN
    UPDATE public.ladder_players SET
      day_gain = 0,
      day_loss = 0,
      day_attested = 0,
      day_key = v_day,
      updated_at = pg_catalog.now()
    WHERE user_id = p_uid;
  END IF;

  RETURN v_rating;
END;
$$;

-- The client's win flag still names the result. The ticket, the clock, the
-- rate limit and the daily attested-win cap are the server's.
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
  v_uid      UUID := auth.uid();
  v_match    public.ladder_matches%ROWTYPE;
  v_won      BOOLEAN;
  v_delta    INTEGER;
  v_theirs   INTEGER;
  v_applied  INTEGER;
  v_low      UUID;
  v_high     UUID;
  v_attested INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_match_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_match FROM public.ladder_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND OR v_match.challenger_id <> v_uid THEN
    IF NOT public.social_rate_limit('social_result') THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_match.status = 'reported' THEN
    RETURN public.ladder_receipt(v_match.id);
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
  IF v_uid < v_match.ghost_id THEN
    v_low := v_uid; v_high := v_match.ghost_id;
  ELSE
    v_low := v_match.ghost_id; v_high := v_uid;
  END IF;
  PERFORM public.ladder_touch(v_low);
  PERFORM public.ladder_touch(v_high);

  -- Twenty-four attested wins a day. Past that the ticket still closes, so
  -- it cannot be replayed tomorrow, and neither book moves.
  IF v_won THEN
    SELECT day_attested INTO v_attested FROM public.ladder_players WHERE user_id = v_uid;
    IF COALESCE(v_attested, 0) >= 24 THEN
      UPDATE public.ladder_matches SET
        status = 'reported',
        won = TRUE,
        delta = 0,
        reported_at = pg_catalog.now()
      WHERE id = v_match.id;
      UPDATE public.ladder_players
         SET day_attested = day_attested + 1
       WHERE user_id = v_uid;
      RETURN public.ladder_receipt(v_match.id) || pg_catalog.jsonb_build_object('capped', true);
    END IF;
  END IF;

  v_delta := public.ladder_delta(v_match.challenger_rating, v_match.ghost_rating, v_won);
  v_theirs := public.ladder_delta(v_match.ghost_rating, v_match.challenger_rating, NOT v_won);

  IF v_uid = v_low THEN
    v_applied := public.ladder_grant(v_uid, v_delta, v_won);
    PERFORM public.ladder_grant(v_match.ghost_id, v_theirs, NOT v_won);
  ELSE
    PERFORM public.ladder_grant(v_match.ghost_id, v_theirs, NOT v_won);
    v_applied := public.ladder_grant(v_uid, v_delta, v_won);
  END IF;

  IF v_won THEN
    UPDATE public.ladder_players
       SET day_attested = day_attested + 1
     WHERE user_id = v_uid;
  END IF;

  UPDATE public.ladder_matches SET
    status = 'reported',
    won = v_won,
    delta = v_applied,
    reported_at = pg_catalog.now()
  WHERE id = v_match.id;

  RETURN public.ladder_receipt(v_match.id);
END;
$$;

-- The winner is the one the engine stored. A client flag is not an argument.
CREATE OR REPLACE FUNCTION public.pvp_settle(p_match UUID, p_state JSONB, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_match       public.pvp_matches%ROWTYPE;
  v_winner_seat TEXT;
  v_actions     INTEGER;
  v_payload     JSONB;
  v_win UUID;
  v_lose UUID;
  v_win_rating INTEGER;
  v_lose_rating INTEGER;
  v_delta INTEGER;
  v_abandon INTEGER := 0;
  v_first UUID;
  v_second UUID;
  v_first_won BOOLEAN;
  v_applied_win INTEGER;
  v_applied_lose INTEGER;
  v_name TEXT;
  v_rival TEXT;
  v_taunt SMALLINT;
BEGIN
  SELECT * INTO v_match FROM public.pvp_matches WHERE id = p_match FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  IF v_match.result IS NOT NULL THEN
    RETURN v_match.result;
  END IF;

  v_winner_seat := p_state->>'winner';
  IF v_winner_seat IS NOT NULL THEN
    -- Stored seat, stored state and this call have to name the same winner.
    IF COALESCE(v_match.winner_seat, '') IS DISTINCT FROM v_winner_seat
       OR COALESCE(v_match.state->>'winner', '') IS DISTINCT FROM v_winner_seat THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'disagree');
    END IF;
    SELECT count(*) INTO v_actions FROM public.pvp_actions WHERE match_id = p_match;
    IF v_actions < 1 THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'no_actions');
    END IF;
    IF COALESCE(p_reason, '') NOT IN ('timeout', 'forfeit')
       AND v_match.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'early');
    END IF;
  END IF;

  IF v_winner_seat IS NULL THEN
    v_payload := pg_catalog.jsonb_build_object('ok', true, 'skipped', true);
    UPDATE public.pvp_matches SET result = v_payload WHERE id = p_match;
    RETURN v_payload;
  END IF;

  SELECT user_id, display_name INTO v_win, v_name
  FROM public.pvp_players WHERE match_id = p_match AND seat = v_winner_seat;
  SELECT user_id, display_name INTO v_lose, v_rival
  FROM public.pvp_players WHERE match_id = p_match AND seat <> v_winner_seat;
  IF v_win IS NULL OR v_lose IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'players');
  END IF;

  PERFORM public.ladder_touch(v_win);
  PERFORM public.ladder_touch(v_lose);
  SELECT rating INTO v_win_rating FROM public.ladder_players WHERE user_id = v_win;
  SELECT rating INTO v_lose_rating FROM public.ladder_players WHERE user_id = v_lose;
  v_delta := public.ladder_delta(v_win_rating, v_lose_rating, TRUE);
  IF p_reason IN ('timeout', 'forfeit') THEN
    v_abandon := 10;
  END IF;

  IF v_win < v_lose THEN
    v_first := v_win; v_second := v_lose; v_first_won := TRUE;
  ELSE
    v_first := v_lose; v_second := v_win; v_first_won := FALSE;
  END IF;
  IF v_first_won THEN
    v_applied_win := public.ladder_grant(v_first, v_delta, TRUE);
    v_applied_lose := public.ladder_grant(v_second, -v_delta, FALSE);
  ELSE
    v_applied_lose := public.ladder_grant(v_first, -v_delta, FALSE);
    v_applied_win := public.ladder_grant(v_second, v_delta, TRUE);
  END IF;

  IF v_abandon > 0 THEN
    UPDATE public.ladder_players
    SET rating = GREATEST(100, rating - v_abandon)
    WHERE user_id = v_lose;
    v_applied_lose := v_applied_lose - v_abandon;
  END IF;

  UPDATE public.ladder_players
  SET pvp_rating = LEAST(2400, GREATEST(100, pvp_rating + v_applied_win)),
      pvp_wins = pvp_wins + 1
  WHERE user_id = v_win;
  UPDATE public.ladder_players
  SET pvp_rating = LEAST(2400, GREATEST(100, pvp_rating + v_applied_lose)),
      pvp_losses = pvp_losses + 1
  WHERE user_id = v_lose;

  UPDATE public.gangs g
  SET pvp_wins = g.pvp_wins + 1
  FROM public.gang_members m
  WHERE m.user_id = v_win AND m.gang_id = g.id;

  v_taunt := NULLIF(p_state->'seats'->v_winner_seat->>'taunt', '')::smallint;
  INSERT INTO public.pvp_slips (match_id, username, rival_name, won, tier, taunt)
  VALUES (p_match, v_name, v_rival, TRUE, public.ladder_tier(v_win_rating + v_applied_win), v_taunt)
  ON CONFLICT (match_id) DO NOTHING;

  v_payload := pg_catalog.jsonb_build_object(
    'ok', true,
    'winner_delta', v_applied_win,
    'loser_delta', v_applied_lose,
    'winner_id', v_win,
    'loser_id', v_lose
  );
  UPDATE public.pvp_matches SET result = v_payload WHERE id = p_match;
  RETURN v_payload;
END;
$$;

-- True when the rows this server holds already meet the mark.
-- Level and damage are the rate-limited client sync. Everything else is a
-- ticket, a ladder result, a finished brawl, or a card the server rolled.
CREATE OR REPLACE FUNCTION public.retention_earned(p_uid UUID, p_mark TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reward_wins   INTEGER;
  v_reward_fights INTEGER;
  v_ladder_wins   INTEGER;
  v_ladder_fights INTEGER;
  v_pvp_wins      INTEGER;
  v_pvp_fights    INTEGER;
  v_wins          INTEGER;
  v_fights        INTEGER;
  v_cards         INTEGER;
  v_crew          INTEGER;
  v_level         INTEGER;
  v_damage        INTEGER;
  v_need_level    INTEGER;
  v_floor         INTEGER;
  v_rarity        TEXT;
  v_need          INTEGER;
  v_have          INTEGER;
BEGIN
  SELECT count(*) INTO v_reward_wins
  FROM public.reward_tickets
  WHERE user_id = p_uid AND won IS TRUE AND counted IS TRUE;
  SELECT count(*) INTO v_reward_fights
  FROM public.reward_tickets
  WHERE user_id = p_uid AND won IS NOT NULL;

  SELECT count(*) INTO v_ladder_wins
  FROM public.ladder_matches
  WHERE challenger_id = p_uid AND status = 'reported' AND won IS TRUE;
  SELECT count(*) INTO v_ladder_fights
  FROM public.ladder_matches
  WHERE challenger_id = p_uid AND status = 'reported';

  SELECT count(*) INTO v_pvp_wins
  FROM public.pvp_matches m
  JOIN public.pvp_players pl ON pl.match_id = m.id AND pl.user_id = p_uid
  WHERE m.status = 'finished'
    AND m.winner_seat IS NOT NULL
    AND m.winner_seat = pl.seat
    AND COALESCE(m.result->>'ok', '') = 'true'
    AND COALESCE(m.result->>'skipped', '') <> 'true';
  SELECT count(*) INTO v_pvp_fights
  FROM public.pvp_matches m
  JOIN public.pvp_players pl ON pl.match_id = m.id AND pl.user_id = p_uid
  WHERE m.status = 'finished';

  v_wins := v_reward_wins + v_ladder_wins + v_pvp_wins;
  v_fights := v_reward_fights + v_ladder_fights + v_pvp_fights;

  SELECT count(*) INTO v_cards FROM public.pack_owned WHERE user_id = p_uid;
  SELECT count(*) INTO v_crew FROM public.pack_owned
  WHERE user_id = p_uid AND card_id LIKE 'ck-%';

  SELECT COALESCE(level, 1), COALESCE(total_damage_dealt, 0)
    INTO v_level, v_damage
  FROM public.players WHERE user_id = p_uid;
  IF NOT FOUND THEN
    v_level := 1;
    v_damage := 0;
  END IF;

  IF p_mark LIKE 'star\_%' ESCAPE '\' THEN
    v_rarity := pg_catalog.substring(p_mark, 6);
    SELECT count(*) INTO v_need FROM public.pack_catalog c
    WHERE c.rarity = v_rarity AND public.pack_card_in_pool(c.id);
    SELECT count(*) INTO v_have FROM public.pack_owned o
    JOIN public.pack_catalog c ON c.id = o.card_id
    WHERE o.user_id = p_uid AND c.rarity = v_rarity AND public.pack_card_in_pool(c.id);
    RETURN v_need > 0 AND v_have >= v_need;
  END IF;

  IF p_mark LIKE 'plaque\_%' ESCAPE '\' OR p_mark LIKE 'level\_%' ESCAPE '\' THEN
    v_need_level := CASE p_mark
      WHEN 'plaque_10' THEN 10
      WHEN 'plaque_25' THEN 25
      WHEN 'plaque_50' THEN 50
      ELSE pg_catalog.substring(p_mark, 7)::INTEGER
    END;
    v_floor := GREATEST(1, v_need_level / 5);
    RETURN v_level >= v_need_level AND v_fights >= v_floor;
  END IF;

  IF p_mark = 'story_first_round' THEN
    RETURN v_wins >= 1 AND v_fights >= 3 AND v_cards >= 15;
  END IF;
  IF p_mark = 'story_lock_in' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.retention_marks
      WHERE user_id = p_uid AND mark = 'story_first_round'
    ) AND v_wins >= 8 AND v_level >= 5 AND v_fights >= 1 AND v_damage >= 200;
  END IF;
  IF p_mark = 'story_chucks_crew' THEN
    RETURN EXISTS (
      SELECT 1 FROM public.retention_marks
      WHERE user_id = p_uid AND mark = 'story_lock_in'
    ) AND v_crew >= 1 AND v_wins >= 12 AND v_level >= 8 AND v_fights >= 1;
  END IF;

  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_retention_mark(p_mark TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_mark     TEXT := pg_catalog.btrim(COALESCE(p_mark, ''::text));
  v_have     BOOLEAN := FALSE;
  v_inserted TEXT := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  IF pg_catalog.char_length(v_mark) > 40
     OR v_mark NOT IN (
       'plaque_10', 'plaque_25', 'plaque_50',
       'level_2', 'level_3', 'level_5', 'level_8', 'level_10',
       'level_15', 'level_20', 'level_25', 'level_35', 'level_50',
       'story_first_round', 'story_lock_in', 'story_chucks_crew',
       'star_common', 'star_uncommon', 'star_rare', 'star_epic', 'star_legendary'
     ) THEN
    RAISE EXCEPTION 'unknown mark' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.retention_marks WHERE user_id = v_uid AND mark = v_mark
  ) THEN
    v_have := TRUE;
  ELSIF NOT public.retention_earned(v_uid, v_mark) THEN
    RAISE EXCEPTION 'not earned' USING ERRCODE = 'PT403';
  END IF;

  -- Twenty marks a minute. The action name is fixed here.
  IF NOT public.consume_rate_limit(v_uid, 'retention_mark', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  IF v_have THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public.retention_marks (user_id, mark, claimed_at)
  VALUES (v_uid, v_mark, pg_catalog.now())
  ON CONFLICT (user_id, mark) DO NOTHING
  RETURNING mark INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.issue_reward_ticket(p_kind TEXT)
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
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_kind NOT IN ('house', 'practice') THEN
    RAISE EXCEPTION 'bad ticket' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_open FROM public.reward_tickets
  WHERE user_id = v_uid AND redeemed_at IS NULL
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  -- The same fight asking twice (a remount) gets the ticket it already has.
  IF FOUND AND v_open.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'ticket_id', v_open.id, 'issued_at', v_open.created_at,
      'kind', v_open.kind, 'replay', true
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'reward_ticket', 30, 600) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  -- An older open ticket was never redeemed. It is not a win.
  IF FOUND THEN
    UPDATE public.reward_tickets
       SET redeemed_at = pg_catalog.now()
     WHERE id = v_open.id AND redeemed_at IS NULL;
  END IF;

  BEGIN
    INSERT INTO public.reward_tickets (user_id, kind)
    VALUES (v_uid, v_kind)
    RETURNING id, created_at INTO v_id, v_at;
  EXCEPTION WHEN unique_violation THEN
    SELECT id, created_at, kind INTO v_id, v_at, v_kind
    FROM public.reward_tickets
    WHERE user_id = v_uid AND redeemed_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'ticket_id', v_id, 'issued_at', v_at, 'kind', v_kind, 'replay', true
    );
  END;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'ticket_id', v_id, 'issued_at', v_at, 'kind', v_kind, 'replay', false
  );
END;
$$;

-- The bare call is gone. A win is a ticket this server issued, redeemed once.
DROP FUNCTION IF EXISTS public.record_pack_win();

CREATE OR REPLACE FUNCTION public.record_pack_win(p_ticket UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_ticket  public.reward_tickets%ROWTYPE;
  v_wallet  public.pack_wallet%ROWTYPE;
  v_today   DATE;
  v_used    INTEGER;
  v_count   BOOLEAN;
  v_updated UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_ticket IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_ticket FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_ticket.redeemed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', v_ticket.won IS TRUE,
      'replay', true,
      'counted', COALESCE(v_ticket.counted, false),
      'reason', CASE
        WHEN v_ticket.won IS TRUE AND v_ticket.counted IS NOT TRUE THEN 'capped'
        WHEN v_ticket.won IS NOT TRUE THEN 'spent'
        ELSE NULL
      END
    );
  END IF;

  IF v_ticket.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
  END IF;

  INSERT INTO public.pack_wallet (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_wallet FROM public.pack_wallet WHERE user_id = v_uid FOR UPDATE;

  -- A retried win, or two calls still in flight, is one win. This returns
  -- before the rate limit, and leaves the ticket open so the later one can
  -- land once the two seconds have passed.
  IF v_wallet.win_marked_at IS NOT NULL
     AND v_wallet.win_marked_at > pg_catalog.clock_timestamp() - INTERVAL '2 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'repeat');
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'pack_win', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_today := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  IF v_wallet.reward_wins_day IS DISTINCT FROM v_today THEN
    v_used := 0;
  ELSE
    v_used := COALESCE(v_wallet.reward_wins_today, 0);
  END IF;
  v_count := v_used < 48;

  UPDATE public.reward_tickets
     SET redeemed_at = pg_catalog.now(),
         won = TRUE,
         counted = v_count
   WHERE id = v_ticket.id AND redeemed_at IS NULL
  RETURNING id INTO v_updated;
  IF v_updated IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', true, 'counted', false);
  END IF;

  IF v_count THEN
    UPDATE public.pack_wallet
       SET wins = wins + 1,
           win_marked_at = pg_catalog.clock_timestamp(),
           reward_wins_day = v_today,
           reward_wins_today = v_used + 1
     WHERE user_id = v_uid;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'counted', v_count,
    'replay', false,
    'reason', CASE WHEN v_count THEN NULL ELSE 'capped' END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.close_reward_ticket(p_ticket UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_ticket public.reward_tickets%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_ticket IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_ticket FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_ticket.redeemed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'won', v_ticket.won
    );
  END IF;

  UPDATE public.reward_tickets
     SET redeemed_at = pg_catalog.now(), won = FALSE, counted = FALSE
   WHERE id = v_ticket.id;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'won', false, 'replay', false);
END;
$$;

ALTER FUNCTION public.ladder_touch(UUID) OWNER TO postgres;
ALTER FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.pvp_settle(UUID, JSONB, TEXT) OWNER TO postgres;
ALTER FUNCTION public.retention_earned(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_retention_mark(TEXT) OWNER TO postgres;
ALTER FUNCTION public.issue_reward_ticket(TEXT) OWNER TO postgres;
ALTER FUNCTION public.record_pack_win(UUID) OWNER TO postgres;
ALTER FUNCTION public.close_reward_ticket(UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.ladder_touch(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ladder_touch(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.pvp_settle(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_settle(UUID, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.retention_earned(UUID, TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.claim_retention_mark(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_retention_mark(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.issue_reward_ticket(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_reward_ticket(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.record_pack_win(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_pack_win(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.close_reward_ticket(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_reward_ticket(UUID) TO authenticated;
