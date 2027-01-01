-- A claim whose answer never reached the page has to be recoverable.
-- settle_achievements used to drop a paid replay from `paid`, so a lost
-- first answer left the achievement unpaid on the save. A level-bonus
-- replay returned coins 0 and named no level, and the page ignored it.
-- A throw-down sit replay did the same. Every replay now returns the
-- original receipt; the save applies it only when that claim is not
-- already recorded.

ALTER TABLE public.reward_progress
  ADD COLUMN IF NOT EXISTS level_bonus_from INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS level_bonus_paid INTEGER NOT NULL DEFAULT 0;

-- An older claim_level_bonus advanced the cursor without storing the payout.
-- Replay can name that amount from the levels the cursor already covers.
UPDATE public.reward_progress
   SET level_bonus_paid = (
     SELECT COALESCE(sum(100 * g), 0)
     FROM pg_catalog.generate_series(level_bonus_from + 1, level_bonus_through) AS g
   )
 WHERE level_bonus_paid = 0
   AND level_bonus_through > level_bonus_from;

CREATE OR REPLACE FUNCTION public.settle_achievements()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_id TEXT;
  v_need INTEGER;
  v_pay INTEGER;
  v_out JSONB := '[]'::jsonb;
  v_one JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  PERFORM 1 FROM public.players WHERE user_id = v_uid FOR UPDATE;

  FOREACH v_id IN ARRAY ARRAY[
    'first_win','win_10','win_50','win_100','play_100','win_streak_5','win_streak_10',
    'perfect_win','clean_5','comeback','comeback_3','hard_1','hard_25',
    'deal_1000_damage','heal_500','nightly_3','nightly_7','brawl_1','brawl_10',
    'crawl_3','story_3','collect_20','collect_40','collect_55','collect_all',
    'crew_5','hen_5','naughty_5','stars_10','packs_50',
    'level_10','level_25','level_50','daily_7','daily_30'
  ]
  LOOP
    v_need := public.achievement_need(v_id);
    v_pay := public.achievement_reward(v_id);
    IF v_need IS NULL OR v_pay IS NULL THEN
      CONTINUE;
    END IF;
    IF public.achievement_have(v_uid, v_id) < v_need
       AND NOT public.reward_held(v_uid, 'ach:' || v_id) THEN
      CONTINUE;
    END IF;
    v_one := public.reward_take(v_uid, 'ach:' || v_id, v_pay, 0, 0, 0, 0, 0, NULL, NULL);
    -- Every earned receipt comes back, including a replay of a claim whose
    -- first answer never reached the page. The save skips a key it already
    -- holds, so a later settle does not pay twice.
    IF COALESCE((v_one->>'ok')::boolean, false) THEN
      v_out := v_out || pg_catalog.jsonb_build_array(v_one || pg_catalog.jsonb_build_object('id', v_id));
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'paid', v_out);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_level_bonus()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_level INTEGER;
  v_from INTEGER;
  v_paid INTEGER;
  v_coins INTEGER := 0;
  v_i INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  SELECT level_bonus_through, level_bonus_paid
    INTO v_from, v_paid
    FROM public.reward_progress WHERE user_id = v_uid FOR UPDATE;
  v_level := public.reward_level_of(v_uid);
  -- Existing levels are marked paid only by grandfather_reward_claims.
  -- Doing it here swallowed a bonus for a level reached before that call landed.
  IF NOT COALESCE((SELECT claims_grandfathered FROM public.reward_progress WHERE user_id = v_uid), false)
     AND v_from = 1 AND v_level > 1 AND public.reward_save(v_uid) <> '{}'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'pending');
  END IF;
  IF v_level <= v_from THEN
    -- Name the last payout so a lost first answer can still land. coins is
    -- the amount that advance paid; an older client ignores a replay.
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true,
      'coins', GREATEST(COALESCE(v_paid, 0), 0),
      'from', COALESCE((SELECT level_bonus_from FROM public.reward_progress WHERE user_id = v_uid), 1),
      'level', v_from
    );
  END IF;
  FOR v_i IN (v_from + 1)..v_level LOOP
    v_coins := v_coins + 100 * v_i;
  END LOOP;
  UPDATE public.reward_progress
     SET level_bonus_through = v_level,
         level_bonus_from = v_from,
         level_bonus_paid = v_coins
   WHERE user_id = v_uid;
  PERFORM public.reward_pay(v_uid, v_coins, 0, 0, 0, 0);
  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'coins', v_coins, 'from', v_from, 'level', v_level
  );
END;
$$;

-- Recover every paid claim the save may have missed. Grandfathered rows
-- stay out: an older client already put those amounts on the save.
CREATE OR REPLACE FUNCTION public.recover_reward_claims()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_out JSONB := '[]'::jsonb;
  v_row public.reward_claims%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  FOR v_row IN
    SELECT * FROM public.reward_claims
    WHERE user_id = v_uid AND grandfathered IS NOT TRUE
    ORDER BY claimed_at, claim_key
  LOOP
    -- Daily extras already sit on the save from the local login claim.
    IF v_row.claim_key LIKE 'dailyx:%' THEN
      CONTINUE;
    END IF;
    v_out := v_out || pg_catalog.jsonb_build_array(public.reward_receipt(v_row));
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'paid', v_out);
END;
$$;

-- Replay still names the sit. coins stays 0 so a client from before this
-- file does not credit a second sit; sit_coins is the original 40.
CREATE OR REPLACE FUNCTION public.sit_throw_down(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_code  TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, '')));
  v_row   public.throw_downs%ROWTYPE;
  v_week  TEXT;
  v_n     INTEGER;
  v_sit   public.throw_sits%ROWTYPE;
  v_host  TEXT;
  v_hit   UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_row FROM public.throw_downs WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_row.user_id = v_uid THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self');
  END IF;
  IF NOT public.throw_deck_ok(v_row.deck) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deck');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(87201401, pg_catalog.hashtext(v_uid::text));

  v_week := public.utc_iso_week(pg_catalog.now());

  SELECT * INTO v_sit
  FROM public.throw_sits
  WHERE throw_id = v_row.id AND user_id = v_uid;
  IF FOUND THEN
    SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'code', v_row.code,
      'deck', pg_catalog.to_jsonb(v_row.deck),
      'mine', false,
      'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival'),
      'coins', 0,
      'sit_coins', COALESCE(v_sit.coins, 40)
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'throw_sit', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT pg_catalog.count(*) INTO v_n
  FROM public.throw_sits
  WHERE user_id = v_uid AND week = v_week;
  IF v_n >= 5 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped');
  END IF;

  INSERT INTO public.throw_sits (throw_id, user_id, week, coins, host_coins, host_collected)
  VALUES (v_row.id, v_uid, v_week, 40, 25, false)
  ON CONFLICT (throw_id, user_id) DO NOTHING
  RETURNING throw_id INTO v_hit;

  IF v_hit IS NULL THEN
    SELECT * INTO v_sit FROM public.throw_sits
    WHERE throw_id = v_row.id AND user_id = v_uid;
    SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'code', v_row.code,
      'deck', pg_catalog.to_jsonb(v_row.deck),
      'mine', false,
      'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival'),
      'coins', 0,
      'sit_coins', COALESCE(v_sit.coins, 40)
    );
  END IF;

  INSERT INTO public.players (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  INSERT INTO public.players (user_id) VALUES (v_row.user_id) ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.players
     SET coins = LEAST(2000000000, COALESCE(coins, 0) + 40)
   WHERE user_id = v_uid;
  UPDATE public.players
     SET coins = LEAST(2000000000, COALESCE(coins, 0) + 25)
   WHERE user_id = v_row.user_id;

  SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'code', v_row.code,
    'deck', pg_catalog.to_jsonb(v_row.deck),
    'mine', false,
    'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival'),
    'coins', 40,
    'sit_coins', 40
  );
END;
$$;

ALTER FUNCTION public.settle_achievements() OWNER TO postgres;
ALTER FUNCTION public.claim_level_bonus() OWNER TO postgres;
ALTER FUNCTION public.recover_reward_claims() OWNER TO postgres;
ALTER FUNCTION public.sit_throw_down(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_achievements() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_level_bonus() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.recover_reward_claims() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sit_throw_down(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_achievements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_level_bonus() TO authenticated;
GRANT EXECUTE ON FUNCTION public.recover_reward_claims() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sit_throw_down(TEXT) TO authenticated;
