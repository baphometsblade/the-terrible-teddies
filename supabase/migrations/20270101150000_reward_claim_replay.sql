-- A claim whose answer never reached the page has to be recoverable.
-- Receipts name claimed_at so a save that reset afterwards can ignore a
-- payout the reset already wiped.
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

CREATE OR REPLACE FUNCTION public.reward_receipt(p_row public.reward_claims)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'ok', true,
    'replay', true,
    'key', p_row.claim_key,
    'coins', p_row.coins,
    'gems', p_row.gems,
    'packs', p_row.packs,
    'premium', p_row.premium,
    'legendary', p_row.legendary,
    'xp', p_row.xp,
    'card', p_row.card_id,
    'cosmetic', p_row.cosmetic,
    'grandfathered', p_row.grandfathered,
    'claimed_at', p_row.claimed_at
  );
$$;

CREATE OR REPLACE FUNCTION public.reward_take(
  p_uid UUID,
  p_key TEXT,
  p_coins INTEGER,
  p_gems INTEGER,
  p_packs INTEGER,
  p_premium INTEGER,
  p_legendary INTEGER,
  p_xp INTEGER,
  p_card TEXT,
  p_cosmetic TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.reward_claims%ROWTYPE;
  v_held BOOLEAN;
BEGIN
  SELECT * INTO v_row FROM public.reward_claims
  WHERE user_id = p_uid AND claim_key = p_key
  FOR UPDATE;
  IF FOUND THEN
    RETURN public.reward_receipt(v_row);
  END IF;

  v_held := public.reward_held(p_uid, p_key);
  INSERT INTO public.reward_claims (
    user_id, claim_key, coins, gems, packs, premium, legendary, xp, card_id, cosmetic, grandfathered
  ) VALUES (
    p_uid, p_key,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_coins, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_gems, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_packs, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_premium, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_legendary, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_xp, 0), 0) END,
    CASE WHEN v_held THEN NULL ELSE p_card END,
    CASE WHEN v_held THEN NULL ELSE p_cosmetic END,
    v_held
  )
  ON CONFLICT (user_id, claim_key) DO NOTHING
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    SELECT * INTO v_row FROM public.reward_claims
    WHERE user_id = p_uid AND claim_key = p_key;
    RETURN public.reward_receipt(v_row);
  END IF;

  IF NOT v_row.grandfathered THEN
    PERFORM public.reward_pay(p_uid, v_row.coins, v_row.gems, v_row.packs, v_row.premium, v_row.legendary);
    IF v_row.xp > 0 THEN
      UPDATE public.players
         SET battle_xp = LEAST(2000000000, COALESCE(battle_xp, 0) + v_row.xp)
       WHERE user_id = p_uid;
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'replay', v_row.grandfathered,
    'key', v_row.claim_key,
    'coins', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.coins END,
    'gems', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.gems END,
    'packs', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.packs END,
    'premium', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.premium END,
    'legendary', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.legendary END,
    'xp', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.xp END,
    'card', v_row.card_id,
    'cosmetic', v_row.cosmetic,
    'grandfathered', v_row.grandfathered,
    'claimed_at', v_row.claimed_at
  );
END;
$$;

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
  -- A save that has never recorded claim keys may already hold a past
  -- period's challenge, crawl, catch-up or nightly. Grandfather those rows
  -- once. A save that records keys keeps them recoverable: a missing key is
  -- a lost answer, including the next day.
  IF NOT (public.reward_save(v_uid) ? 'appliedRewardKeys') THEN
    UPDATE public.reward_claims
       SET grandfathered = TRUE
     WHERE user_id = v_uid
       AND grandfathered IS NOT TRUE
       AND (
         (claim_key LIKE 'ch:%'
           AND split_part(claim_key, ':', 2) < pg_catalog.to_char(pg_catalog.timezone('utc', pg_catalog.now()), 'YYYY-MM-DD')
           AND split_part(claim_key, ':', 2) IS DISTINCT FROM pg_catalog.to_char(public.reward_week_start(pg_catalog.now()), 'YYYY-MM-DD'))
         OR (claim_key LIKE 'crawl:%'
           AND substr(claim_key, 7) < pg_catalog.to_char(public.reward_week_start(pg_catalog.now()), 'YYYY-MM-DD'))
         OR (claim_key LIKE 'catch:%'
           AND substr(claim_key, 7) < pg_catalog.to_char(public.reward_week_start(pg_catalog.now()), 'YYYY-MM-DD'))
         OR (claim_key LIKE 'night:%'
           AND split_part(claim_key, ':', 3) < pg_catalog.to_char(pg_catalog.timezone('utc', pg_catalog.now()), 'YYYY-MM-DD'))
       );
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
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'paid', v_out,
    'now', pg_catalog.now(),
    'keys', public.reward_save(v_uid) ? 'appliedRewardKeys'
  );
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

ALTER FUNCTION public.reward_receipt(public.reward_claims) OWNER TO postgres;
ALTER FUNCTION public.reward_take(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.settle_achievements() OWNER TO postgres;
ALTER FUNCTION public.claim_level_bonus() OWNER TO postgres;
ALTER FUNCTION public.recover_reward_claims() OWNER TO postgres;
ALTER FUNCTION public.sit_throw_down(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reward_receipt(public.reward_claims) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reward_take(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_achievements() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_level_bonus() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.recover_reward_claims() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sit_throw_down(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_achievements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_level_bonus() TO authenticated;
GRANT EXECUTE ON FUNCTION public.recover_reward_claims() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sit_throw_down(TEXT) TO authenticated;
