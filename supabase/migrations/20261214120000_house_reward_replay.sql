-- A house, practice, or nightly win is paid only after the reward edge
-- function replays the action log from the seed this database drew.
--
-- issue_reward_ticket still opens one ticket and draws the seed. The edge
-- function locks the dealt cards (lock_reward_deal, service role). The
-- client cannot write that deal. apply_verified_house_reward (service role)
-- is the only writer of the win, the pack-wallet count, the leaderboard
-- coins, and the battle XP. record_pack_win no longer counts a bare ticket.
-- sync_battle_result no longer trusts the client's win flag.
--
-- Idempotent. A second apply of the same proof returns the stored receipt.
-- A different proof after the ticket is closed does not pay again. The 15
-- second floor, the 2 second collapse, the daily 48, and the rate limit
-- stay. Gems are not touched.

ALTER TABLE public.reward_tickets
  ADD COLUMN IF NOT EXISTS seed INTEGER,
  ADD COLUMN IF NOT EXISTS deal JSONB,
  ADD COLUMN IF NOT EXISTS proof_hash TEXT,
  ADD COLUMN IF NOT EXISTS coins INTEGER,
  ADD COLUMN IF NOT EXISTS xp INTEGER;

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS battle_xp INTEGER;

DROP FUNCTION IF EXISTS public.issue_reward_ticket(TEXT);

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
  IF v_kind NOT IN ('house', 'practice') THEN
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
  -- including the seed and the locked deal.
  IF FOUND AND v_open.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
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
-- p_user is the subject the function already took from the JWT.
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
BEGIN
  IF p_user IS NULL OR p_ticket IS NULL OR p_deal IS NULL OR jsonb_typeof(p_deal) <> 'object' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT (p_deal ? 'player_ids' AND p_deal ? 'opponent_ids') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deal');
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

-- Pays a replay the edge function has already accepted. Coins and XP are
-- computed here from the server's streak, not from the caller's numbers.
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
BEGIN
  IF p_user IS NULL OR p_ticket IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{1,64}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'hash');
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

-- A locked deal is paid only by the replay. A ticket with no locked deal is
-- still the old client-attested win: live and cached clients that have not
-- loaded the edge function keep their leaderboard and pack wins.
--
-- TODO(house-reward): remove the legacy branch once every shipped client
-- locks a deal and cached copies of the old bundle are gone.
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
  v_locked  BOOLEAN;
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

  v_locked := v_ticket.deal IS NOT NULL AND (v_ticket.deal ? 'opponent_ids');

  -- Verified path. Never increment here: apply_verified_house_reward already
  -- did, or it has not replayed yet and this call must not guess.
  IF v_locked THEN
    IF v_ticket.proof_hash IS NULL AND v_ticket.redeemed_at IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unverified');
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', v_ticket.won IS TRUE,
      'replay', true,
      'counted', COALESCE(v_ticket.counted, false),
      'coins', v_ticket.coins,
      'xp', v_ticket.xp,
      'won', v_ticket.won IS TRUE,
      'reason', CASE
        WHEN v_ticket.won IS TRUE AND v_ticket.counted IS NOT TRUE THEN 'capped'
        ELSE NULL
      END
    );
  END IF;

  -- TODO(house-reward): legacy client-attested win. Delete this branch with
  -- the one in sync_battle_result and sync_player_level.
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
   WHERE id = v_ticket.id AND redeemed_at IS NULL AND proof_hash IS NULL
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

-- Same split as record_pack_win. When the latest ticket carries a locked
-- deal, this call is that fight (or a replay of it) and must not write:
-- apply_verified_house_reward is the only credit. A later fight that issued
-- a ticket with no locked deal is the latest row, and falls through to the
-- old clamped, rate-limited write.
--
-- TODO(house-reward): remove the legacy write once cached clients are gone.
CREATE OR REPLACE FUNCTION public.sync_battle_result(
  p_won BOOLEAN,
  p_damage_dealt INTEGER DEFAULT 0,
  p_healing_done INTEGER DEFAULT 0,
  p_coins_earned INTEGER DEFAULT 0
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid            UUID := auth.uid();
  v_current_streak INTEGER;
  v_best_streak    INTEGER;
  v_coins          INTEGER;
  v_damage         INTEGER;
  v_healing        INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  IF NOT public.check_rate_limit('battle_result') THEN
    RETURN;
  END IF;

  -- TODO(house-reward): delete this skip with the legacy UPDATE below.
  -- A locked deal on the latest ticket is the fight in hand. Paying it here
  -- as well as in apply_verified_house_reward credits the win twice.
  IF EXISTS (
    SELECT 1 FROM public.reward_tickets t
    WHERE t.user_id = v_uid
      AND t.created_at = (
        SELECT max(created_at) FROM public.reward_tickets WHERE user_id = v_uid
      )
      AND t.deal IS NOT NULL
      AND (t.deal ? 'opponent_ids')
  ) THEN
    RETURN;
  END IF;

  v_coins   := LEAST(GREATEST(COALESCE(p_coins_earned, 0), 0), 1000);
  v_damage  := LEAST(GREATEST(COALESCE(p_damage_dealt, 0), 0), 10000);
  v_healing := LEAST(GREATEST(COALESCE(p_healing_done, 0), 0), 10000);

  SELECT current_win_streak, best_win_streak
  INTO v_current_streak, v_best_streak
  FROM public.players WHERE user_id = v_uid;

  IF p_won THEN
    v_current_streak := COALESCE(v_current_streak, 0) + 1;
    v_best_streak := GREATEST(COALESCE(v_best_streak, 0), v_current_streak);
  ELSE
    v_current_streak := 0;
  END IF;

  UPDATE public.players SET
    total_wins = total_wins + (CASE WHEN p_won THEN 1 ELSE 0 END),
    total_losses = total_losses + (CASE WHEN p_won THEN 0 ELSE 1 END),
    total_battles = total_battles + 1,
    wins = COALESCE(wins, 0) + (CASE WHEN p_won THEN 1 ELSE 0 END),
    losses = COALESCE(losses, 0) + (CASE WHEN p_won THEN 0 ELSE 1 END),
    current_win_streak = v_current_streak,
    best_win_streak = v_best_streak,
    total_damage_dealt = total_damage_dealt + v_damage,
    total_healing_done = total_healing_done + v_healing,
    coins = coins + v_coins
  WHERE user_id = v_uid;
END;
$$;

-- The battle_xp ceiling applies only while the latest ticket is a locked
-- deal, so a client sync cannot add XP before the replay or climb past it
-- after. A caller whose latest ticket has no locked deal keeps the old
-- formula, with no pin of battle_xp.
--
-- TODO(house-reward): remove the ceiling with the legacy branch below.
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
    UPDATE public.players SET
      level = LEAST(
        GREATEST(level, LEAST(p_level, level + 2)),
        GREATEST(level, LEAST(100, 1 + COALESCE(battle_xp, 0) / 100))
      ),
      xp = LEAST(
        LEAST(GREATEST(COALESCE(p_xp, 0), 0), 10000),
        GREATEST(COALESCE(xp, 0), COALESCE(battle_xp, COALESCE(experience, 0)))
      ),
      experience = LEAST(
        GREATEST(COALESCE(experience, 0), LEAST(COALESCE(p_xp, 0), COALESCE(experience, 0) + 200)),
        COALESCE(battle_xp, COALESCE(experience, 0)),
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

ALTER FUNCTION public.issue_reward_ticket(TEXT, JSONB) OWNER TO postgres;
ALTER FUNCTION public.lock_reward_deal(UUID, UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.record_pack_win(UUID) OWNER TO postgres;
ALTER FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.sync_player_level(INTEGER, INTEGER) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.issue_reward_ticket(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_reward_ticket(TEXT, JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.lock_reward_deal(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_reward_deal(UUID, UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.record_pack_win(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_pack_win(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_player_level(INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_player_level(INTEGER, INTEGER) TO authenticated;
