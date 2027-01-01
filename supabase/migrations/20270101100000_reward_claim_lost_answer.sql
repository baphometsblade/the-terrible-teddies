-- A claim whose answer never reached the page has to be recoverable.
-- settle_achievements used to drop a paid replay from `paid`, so a lost
-- first answer left the achievement unpaid on the save forever. A level
-- bonus replay now names the level the cursor reached, so the page can
-- credit a bonus whose first answer was lost.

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
  SELECT level_bonus_through INTO v_from FROM public.reward_progress WHERE user_id = v_uid FOR UPDATE;
  v_level := public.reward_level_of(v_uid);
  -- Existing levels are marked paid only by grandfather_reward_claims.
  -- Doing it here swallowed a bonus for a level reached before that call landed.
  IF NOT COALESCE((SELECT claims_grandfathered FROM public.reward_progress WHERE user_id = v_uid), false)
     AND v_from = 1 AND v_level > 1 AND public.reward_save(v_uid) <> '{}'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'pending');
  END IF;
  IF v_level <= v_from THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', true, 'coins', 0, 'level', v_level);
  END IF;
  FOR v_i IN (v_from + 1)..v_level LOOP
    v_coins := v_coins + 100 * v_i;
  END LOOP;
  UPDATE public.reward_progress SET level_bonus_through = v_level WHERE user_id = v_uid;
  PERFORM public.reward_pay(v_uid, v_coins, 0, 0, 0, 0);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', false, 'coins', v_coins, 'level', v_level);
END;
$$;

ALTER FUNCTION public.settle_achievements() OWNER TO postgres;
ALTER FUNCTION public.claim_level_bonus() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_achievements() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_level_bonus() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_achievements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_level_bonus() TO authenticated;
