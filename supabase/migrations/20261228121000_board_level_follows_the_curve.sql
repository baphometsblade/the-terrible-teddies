-- The leaderboard shows the level the game shows.
--
-- players.experience is the board's own scale: a flat hundred to a level, so
-- that calculateLevel (Leaderboard.jsx) and player_trophies can read it, with
-- the hundred filled by how far the player is through the level they are on
-- (getLeaderboardExperience in gameStore.js). The game's own curve asks half as
-- much XP again for every level.
--
-- apply_verified_house_reward added a fight's raw 50 or 20 XP to that flat
-- number, so every second replayed win was a whole level on the board: 40 wins
-- read as level 21 for a player on level 6, 200 as level 101 for one on 10,
-- with ten trophies a level on top, and sync_player_level never brings a level
-- down. A fight the board dealt itself went through the client's number and was
-- right, so two players with the same record were ranked hundreds of trophies
-- apart by which path their fights had taken.
--
--   1. board_experience(life) and board_lifetime(experience) turn one scale into
--      the other, on economy_progress and economy_lifetime, the curve the save
--      economy already uses.
--   2. battle_xp becomes what its name says: the XP of the account, on the
--      game's curve. The replay adds to that and the board is told the level.
--   3. sync_player_level's ceiling while a dealt fight is the latest ticket is
--      read on the same scale, and also from the accepted save, or quest and
--      double-night XP would never reach the board.
--   4. Rows a replayed fight has touched are put back once, from the accepted
--      save's level or the account's own win and loss count, whichever is more.
--      A row is only ever lowered to that, never raised.
--
-- Same signatures, owners and grants. Coins, wins, streaks and packs are not
-- touched. Safe to run twice: the repair works out the same figure again.

CREATE OR REPLACE FUNCTION public.board_experience(p_life BIGINT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  -- (level - 1) * 100 + how much of the level is done, 0 to 99.
  SELECT LEAST(9999, (at.level - 1) * 100 + LEAST(99, (100 * at.xp)
    / GREATEST(1, pg_catalog.floor(100 * pg_catalog.power(1.5::numeric, at.level - 1))::bigint)))::integer
  FROM (
    SELECT (p.j->>'level')::integer AS level, (p.j->>'xp')::bigint AS xp
    FROM (SELECT public.economy_progress(p_life) AS j) p
  ) at
$$;

CREATE OR REPLACE FUNCTION public.board_lifetime(p_experience INTEGER)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  -- The least XP that shows this number on the board. Level 40 is two billion
  -- XP, and the curve runs past a bigint before 100, which is as far as an old
  -- number on the board can say.
  SELECT LEAST(2000000000, public.economy_lifetime(b.level, 0) + pg_catalog.ceil(
    b.done * pg_catalog.floor(100 * pg_catalog.power(1.5::numeric, b.level - 1)) / 100
  )::bigint)::integer
  FROM (
    SELECT 1 + GREATEST(0, LEAST(COALESCE(p_experience, 0), 3999)) / 100 AS level,
           GREATEST(0, LEAST(COALESCE(p_experience, 0), 3999)) % 100 AS done
  ) b
$$;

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
  v_life   INTEGER;
  v_board  INTEGER;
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

  -- The fight's XP lands on the game's curve, and the board is told the level
  -- that makes. What the client has already shown (a quest, a double night, a
  -- fight on the old path) is on the board, so the count starts from there.
  v_life := LEAST(2000000000, GREATEST(
    COALESCE(v_player.battle_xp, 0),
    public.board_lifetime(v_player.experience)
  ) + v_xp);
  v_board := public.board_experience(v_life);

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
    experience = GREATEST(COALESCE(experience, 0), v_board),
    battle_xp = v_life,
    xp = GREATEST(COALESCE(experience, 0), v_board),
    level = LEAST(100, GREATEST(COALESCE(level, 1), 1 + v_board / 100))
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

CREATE OR REPLACE FUNCTION public.sync_player_level(
  p_level INTEGER,
  p_xp INTEGER
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_hold BOOLEAN;
  v_top  INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  IF NOT public.check_rate_limit('level_sync') THEN
    RETURN;
  END IF;

  -- TODO(house-reward): delete this hold with the legacy UPDATE below.
  SELECT EXISTS (
    SELECT 1 FROM public.reward_tickets t
    WHERE t.user_id = v_uid
      AND t.created_at = (
        SELECT max(created_at) FROM public.reward_tickets WHERE user_id = v_uid
      )
      AND t.deal IS NOT NULL
      AND (t.deal ? 'opponent_ids')
  ) INTO v_hold;

  IF v_hold THEN
    -- The ceiling is what the server knows this account has earned: the fights
    -- it replayed, or the level in the copy of the save it accepted, which also
    -- holds the quest and double-night XP no fight receipt carries.
    SELECT public.board_experience(GREATEST(
      COALESCE((SELECT p.battle_xp FROM public.players p WHERE p.user_id = v_uid), 0),
      COALESCE((
        SELECT public.economy_lifetime(
          LEAST(40, COALESCE(public.economy_int(w.accepted, 'level', 1, 200), 1))::integer,
          public.economy_int(w.accepted, 'xp', 0, 100000000)::integer
        )
        FROM public.economy_wallet w WHERE w.user_id = v_uid
      ), 0)
    )) INTO v_top;
    UPDATE public.players SET
      level = GREATEST(level, LEAST(p_level, level + 2, 1 + v_top / 100)),
      xp = GREATEST(COALESCE(xp, 0), LEAST(COALESCE(p_xp, 0), v_top)),
      experience = LEAST(
        GREATEST(COALESCE(experience, 0), LEAST(COALESCE(p_xp, 0), COALESCE(experience, 0) + 200, v_top)),
        10000
      )
    WHERE user_id = v_uid
      AND p_level >= level;
    RETURN;
  END IF;

  UPDATE public.players SET
    level = LEAST(GREATEST(level, LEAST(p_level, level + 2)), 100),
    xp = LEAST(GREATEST(COALESCE(p_xp, 0), 0), 10000),
    experience = LEAST(
      GREATEST(COALESCE(experience, 0), LEAST(COALESCE(p_xp, 0), COALESCE(experience, 0) + 200)),
      10000
    )
  WHERE user_id = v_uid
    AND p_level >= level;
END;
$$;

ALTER FUNCTION public.board_experience(BIGINT) OWNER TO postgres;
ALTER FUNCTION public.board_lifetime(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.sync_player_level(INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.board_experience(BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.board_lifetime(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) TO service_role;
REVOKE ALL ON FUNCTION public.sync_player_level(INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_player_level(INTEGER, INTEGER) TO authenticated;

-- battle_xp is set only by a replayed fight, so these are the rows it inflated.
WITH truth AS (
  SELECT p.user_id,
         GREATEST(
           COALESCE(public.economy_lifetime(
             LEAST(40, COALESCE(public.economy_int(w.accepted, 'level', 1, 200), 1))::integer,
             public.economy_int(w.accepted, 'xp', 0, 100000000)::integer
           ), 0),
           COALESCE(p.total_wins, 0)::bigint * 50 + COALESCE(p.total_losses, 0)::bigint * 20
         ) AS life
  FROM public.players p
  LEFT JOIN public.economy_wallet w ON w.user_id = p.user_id
  WHERE p.battle_xp IS NOT NULL
)
UPDATE public.players p SET
  battle_xp = LEAST(t.life, 2000000000)::integer,
  experience = LEAST(COALESCE(p.experience, 0), public.board_experience(t.life)),
  xp = LEAST(COALESCE(p.xp, 0), public.board_experience(t.life)),
  level = LEAST(COALESCE(p.level, 1), 1 + public.board_experience(t.life) / 100)
FROM truth t
WHERE t.user_id = p.user_id;
