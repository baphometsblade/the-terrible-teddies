-- Claim fixes after the first reward migration.
-- A stale challenge list does not grandfather today's repeat of the same id.
-- A paid reroll needs its own charge. Catch-up uses the later of the account
-- and the save. Level bonuses wait until grandfathering has run. Untaken
-- premium and legendary packs stay banked across an upload.

ALTER TABLE public.reward_progress
  ADD COLUMN IF NOT EXISTS claims_grandfathered BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.reward_held(p_uid UUID, p_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_save JSONB := public.reward_save(p_uid);
  v_id TEXT;
BEGIN
  IF p_key LIKE 'ach:%' THEN
    v_id := substr(p_key, 5);
    RETURN COALESCE(v_save->'completedAchievements', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'ch:%' THEN
    -- Ids repeat every period. A stale list from yesterday is not today's claim.
    v_id := split_part(p_key, ':', 3);
    IF NOT (COALESCE(v_save->'claimedChallenges', '[]'::jsonb) ? v_id) THEN
      RETURN FALSE;
    END IF;
    IF v_id LIKE 'w%' THEN
      RETURN COALESCE(v_save->>'weeklyStatsDate', '') <> ''
        AND (
          v_save->>'weeklyStatsDate' = split_part(p_key, ':', 2)
          OR v_save->>'weeklyStatsDate' = pg_catalog.to_char(pg_catalog.to_date(split_part(p_key, ':', 2), 'YYYY-MM-DD'), 'Dy Mon FMDD YYYY')
          OR v_save->>'weeklyStatsDate' = pg_catalog.to_char(pg_catalog.to_date(split_part(p_key, ':', 2), 'YYYY-MM-DD'), 'Dy Mon DD YYYY')
        );
    END IF;
    RETURN COALESCE(v_save->>'dailyStatsDate', '') <> ''
      AND (
        v_save->>'dailyStatsDate' = split_part(p_key, ':', 2)
        OR v_save->>'dailyStatsDate' = pg_catalog.to_char(pg_catalog.to_date(split_part(p_key, ':', 2), 'YYYY-MM-DD'), 'Dy Mon FMDD YYYY')
        OR v_save->>'dailyStatsDate' = pg_catalog.to_char(pg_catalog.to_date(split_part(p_key, ':', 2), 'YYYY-MM-DD'), 'Dy Mon DD YYYY')
      );
  END IF;
  IF p_key LIKE 'set:%' THEN
    RETURN COALESCE(v_save->'claimedSets', '[]'::jsonb) ? substr(p_key, 5);
  END IF;
  IF p_key LIKE 'star:%' THEN
    RETURN COALESCE(v_save->'claimedStarSets', '[]'::jsonb) ? substr(p_key, 6);
  END IF;
  IF p_key LIKE 'story:%' THEN
    v_id := substr(p_key, 7);
    RETURN COALESCE(v_save->'claimedChapters', '[]'::jsonb) ? v_id
        OR COALESCE(v_save->'shutChapters', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'level:%' THEN
    v_id := substr(p_key, 7);
    RETURN COALESCE(v_save->'claimedLevelRewards', '[]'::jsonb) @> pg_catalog.to_jsonb(v_id::integer)
        OR COALESCE(v_save->'claimedLevelRewards', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'plaque:%' THEN
    v_id := substr(p_key, 8);
    RETURN COALESCE(v_save->'claimedPlaques', '[]'::jsonb) ? v_id
        OR COALESCE(v_save->'nailedPlaques', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'bp:%' THEN
    RETURN COALESCE(v_save->'claimedBattlePassRewards'->split_part(p_key, ':', 3), '[]'::jsonb)
      @> pg_catalog.to_jsonb(split_part(p_key, ':', 4)::integer);
  END IF;
  IF p_key LIKE 'crawl:%' THEN
    -- The save keeps last week's stamp after the week turns. Only this
    -- week's key means the crawl was already paid.
    RETURN COALESCE(v_save->>'crawlClaimedWeek', '') <> ''
      AND (
        v_save->>'crawlClaimedWeek' = substr(p_key, 7)
        OR v_save->>'crawlClaimedWeek' = pg_catalog.to_char(
          pg_catalog.to_date(substr(p_key, 7), 'YYYY-MM-DD'),
          'Dy Mon DD YYYY'
        )
      );
  END IF;
  IF p_key LIKE 'catch:%' THEN
    RETURN COALESCE(v_save->>'catchUpWeek', '') <> ''
      AND (
        v_save->>'catchUpWeek' = substr(p_key, 7)
        OR v_save->>'catchUpWeek' = pg_catalog.to_char(
          pg_catalog.to_date(substr(p_key, 7), 'YYYY-MM-DD'),
          'Dy Mon DD YYYY'
        )
      );
  END IF;
  IF p_key LIKE 'quest:%' THEN
    RETURN COALESCE(v_save->'seasonQuest'->'claimed', '[]'::jsonb) ? substr(p_key, 7);
  END IF;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.reroll_challenge(p_period TEXT, p_from TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_stamp TEXT;
  v_ids TEXT[];
  v_pool TEXT[];
  v_gone TEXT[] := ARRAY[]::text[];
  v_swaps JSONB;
  v_key TEXT;
  v_options TEXT[];
  v_to TEXT;
  v_seed TEXT;
  v_swap JSONB;
  v_row RECORD;
  v_facts JSONB;
  v_paid INTEGER := 0;
  v_claim TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_period NOT IN ('daily', 'weekly') OR p_from IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.reward_progress WHERE user_id = v_uid FOR UPDATE;
  v_stamp := CASE WHEN p_period = 'daily'
    THEN pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')
    ELSE pg_catalog.to_char(public.reward_week_start(), 'YYYY-MM-DD') END;
  SELECT pg_catalog.array_agg(id) INTO v_ids FROM public.challenge_visible(v_uid, p_period);
  IF v_ids IS NULL OR NOT (v_ids @> ARRAY[p_from]) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  v_claim := 'ch:' || v_stamp || ':' || p_from;
  IF EXISTS (SELECT 1 FROM public.reward_claims WHERE user_id = v_uid AND claim_key = v_claim)
     OR public.reward_held(v_uid, v_claim) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'claimed');
  END IF;
  SELECT * INTO v_row FROM public.challenge_pool_row(p_from);
  IF FOUND THEN
    v_facts := CASE WHEN p_period = 'daily'
      THEN public.reward_day_facts(v_uid, public.reward_utc_day())
      ELSE public.reward_week_facts(v_uid, public.reward_week_start()) END;
    IF COALESCE((v_facts->>v_row.stat)::integer, 0) >= v_row.target THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'finished');
    END IF;
  END IF;
  SELECT CASE WHEN p_period = 'daily' THEN daily_swaps ELSE weekly_swaps END,
         CASE WHEN p_period = 'daily' THEN daily_reroll_key ELSE weekly_reroll_key END
    INTO v_swaps, v_key
  FROM public.reward_progress WHERE user_id = v_uid;
  IF v_key IS DISTINCT FROM v_stamp THEN
    v_swaps := '[]'::jsonb;
  END IF;
  IF pg_catalog.jsonb_array_length(COALESCE(v_swaps, '[]'::jsonb)) >= 8 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'cap');
  END IF;
  -- The first swap of the period is free. Each later one needs a quest_reroll
  -- the account has already charged today.
  IF pg_catalog.jsonb_array_length(COALESCE(v_swaps, '[]'::jsonb)) >= 1 THEN
    SELECT COALESCE(used, 0) INTO v_paid
    FROM public.convenience_uses
    WHERE user_id = v_uid AND day = public.reward_utc_day() AND sku = 'quest_reroll';
    -- One charge covers one paid swap, on either board.
    IF COALESCE(v_paid, 0) < (
      CASE WHEN COALESCE((SELECT daily_reroll_key FROM public.reward_progress WHERE user_id = v_uid), '')
                = pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')
           THEN GREATEST(0, pg_catalog.jsonb_array_length(COALESCE((SELECT daily_swaps FROM public.reward_progress WHERE user_id = v_uid), '[]'::jsonb)) - 1)
           ELSE 0 END
      + CASE WHEN COALESCE((SELECT weekly_reroll_key FROM public.reward_progress WHERE user_id = v_uid), '')
                  = pg_catalog.to_char(public.reward_week_start(), 'YYYY-MM-DD')
             THEN GREATEST(0, pg_catalog.jsonb_array_length(COALESCE((SELECT weekly_swaps FROM public.reward_progress WHERE user_id = v_uid), '[]'::jsonb)) - 1)
             ELSE 0 END
      + 1
    ) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unpaid');
    END IF;
  END IF;
  SELECT pg_catalog.array_agg(p.id) INTO v_pool
  FROM public.challenge_pool_row(NULL) p WHERE p.period = p_period;
  SELECT COALESCE(pg_catalog.array_agg(s->>'from'), ARRAY[]::text[]) INTO v_gone
  FROM pg_catalog.jsonb_array_elements(COALESCE(v_swaps, '[]'::jsonb)) s;
  SELECT pg_catalog.array_agg(x) INTO v_options
  FROM pg_catalog.unnest(v_pool) x
  WHERE NOT (v_ids @> ARRAY[x]) AND NOT (v_gone @> ARRAY[x]);
  IF v_options IS NULL OR pg_catalog.array_length(v_options, 1) IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  -- Signed-in boards use the UTC stamp. The first swap is the free seed;
  -- later swaps use the paid seed and how many paid swaps this period already has.
  IF pg_catalog.jsonb_array_length(COALESCE(v_swaps, '[]'::jsonb)) = 0 THEN
    v_seed := CASE WHEN p_period = 'daily' THEN 'd|' ELSE 'w|' END || v_stamp;
  ELSE
    v_seed := 'paid|' || v_stamp || '|' || (pg_catalog.jsonb_array_length(v_swaps) - 1)::text;
  END IF;
  v_to := v_options[(public.reward_fnv(v_seed || '|' || p_from) % pg_catalog.array_length(v_options, 1)) + 1];
  v_swap := pg_catalog.jsonb_build_object('from', p_from, 'to', v_to);
  v_swaps := COALESCE(v_swaps, '[]'::jsonb) || pg_catalog.jsonb_build_array(v_swap);
  IF p_period = 'daily' THEN
    UPDATE public.reward_progress
       SET daily_reroll_key = v_stamp, daily_swaps = v_swaps
     WHERE user_id = v_uid;
  ELSE
    UPDATE public.reward_progress
       SET weekly_reroll_key = v_stamp, weekly_swaps = v_swaps
     WHERE user_id = v_uid;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'from', p_from, 'to', v_to, 'period', p_period);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_catch_up()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_week DATE := public.reward_week_start();
  v_seen TIMESTAMPTZ;
  v_days INTEGER;
  v_coins INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  SELECT created_at INTO v_seen FROM auth.users WHERE id = v_uid;
  v_days := GREATEST(0, public.reward_utc_day() - public.reward_utc_day(v_seen));
  -- A save that started later than the account cannot claim the older age.
  IF COALESCE(public.reward_save(v_uid)->>'firstSeenDate', '') <> '' THEN
    BEGIN
      v_days := LEAST(v_days, GREATEST(0, public.reward_utc_day() - COALESCE(
        CASE WHEN (public.reward_save(v_uid)->>'firstSeenDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          THEN (public.reward_save(v_uid)->>'firstSeenDate')::date
          ELSE pg_catalog.to_date(public.reward_save(v_uid)->>'firstSeenDate', 'Dy Mon FMDD YYYY')
        END,
        public.reward_utc_day()
      )));
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;
  IF v_days < 7 OR public.reward_level_of(v_uid) >= pg_catalog.floor(v_days / 3.0) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  v_coins := LEAST(400, v_days * 15);
  RETURN public.reward_take(
    v_uid, 'catch:' || pg_catalog.to_char(v_week, 'YYYY-MM-DD'),
    v_coins, 0, 1, 0, 0, 0, NULL, NULL
  );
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
    RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', true, 'coins', 0);
  END IF;
  FOR v_i IN (v_from + 1)..v_level LOOP
    v_coins := v_coins + 100 * v_i;
  END LOOP;
  UPDATE public.reward_progress SET level_bonus_through = v_level WHERE user_id = v_uid;
  PERFORM public.reward_pay(v_uid, v_coins, 0, 0, 0, 0);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', false, 'coins', v_coins, 'level', v_level);
END;
$$;

CREATE OR REPLACE FUNCTION public.grandfather_reward_claims()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_save JSONB;
  v_id TEXT;
  v_n INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 8, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  v_save := public.reward_save(v_uid);
  INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;

  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'completedAchievements', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'ach:' || v_id, TRUE) ON CONFLICT DO NOTHING;
    v_n := v_n + 1;
  END LOOP;
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedSets', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'set:' || v_id, TRUE) ON CONFLICT DO NOTHING;
  END LOOP;
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedStarSets', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'star:' || v_id, TRUE) ON CONFLICT DO NOTHING;
  END LOOP;
  -- A chapter already on the save stays paid. A forged list still cannot
  -- open a later chapter: claim_story checks the previous claim, and a
  -- grandfathered row does not count toward story_3.
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedChapters', '[]'::jsonb) || COALESCE(v_save->'shutChapters', '[]'::jsonb))
  LOOP
    IF v_id IN (
      'story_first_round', 'story_lock_in', 'story_chucks_crew', 'story_missing_belt',
      'story_velvet_curtain', 'story_slow_confession', 'story_closing_time', 'story_out_of_order'
    ) THEN
      INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
      VALUES (v_uid, 'story:' || v_id, TRUE) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  IF COALESCE((v_save->>'hasBattlePassPremium')::boolean, false)
     AND EXISTS (
       SELECT 1 FROM public.economy_wallet w
       WHERE w.user_id = v_uid
         AND COALESCE(w.accepted->>'hasBattlePassPremium', 'false') = 'true'
     ) THEN
    UPDATE public.reward_progress
       SET premium_season = public.reward_season_key()
     WHERE user_id = v_uid;
  END IF;
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedPlaques', '[]'::jsonb) || COALESCE(v_save->'nailedPlaques', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'plaque:' || v_id, TRUE) ON CONFLICT DO NOTHING;
  END LOOP;

  UPDATE public.reward_progress
     SET level_bonus_through = GREATEST(level_bonus_through, public.reward_level_of(v_uid)),
         claims_grandfathered = true
   WHERE user_id = v_uid;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'seen', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_take_upload(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wallet  public.economy_wallet%ROWTYPE;
  v_before  JSONB;
  v_balance BIGINT;
  v_bought  INTEGER;
  v_applied JSONB;
  v_marks   JSONB := public.economy_ledger_marks(p_uid);
  v_caps    JSONB := public.economy_allowance();
  v_today   DATE := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  v_now_ms  BIGINT := floor(pg_catalog.date_part('epoch', pg_catalog.now()) * 1000)::bigint;
  v_acc     JSONB;
  v_used    JSONB;
  v_refused TEXT[] := ARRAY[]::TEXT[];
  v_key     TEXT;
  v_claim   BIGINT;
  v_got     BIGINT;
  v_cap     BIGINT;
  v_spent   BIGINT;
  v_take    BIGINT;
  v_debt    BIGINT;
  v_level   INTEGER;
  v_owned   TEXT[];
  v_cards   JSONB;
  v_sold    public.convenience_unlocks%ROWTYPE;
  v_short   BOOLEAN := false;
BEGIN
  SELECT * INTO v_wallet FROM public.economy_wallet WHERE user_id = p_uid FOR UPDATE;
  IF NOT FOUND THEN
    -- The account's first upload is what the next ones are measured from.
    RETURN public.reconcile_uploaded_save(p_uid, p_save);
  END IF;
  v_before := v_wallet.accepted;

  -- The ledger rules take a fall in gems for a spend, and pay for it in coins
  -- and packs. So they are shown what each save can spend today, purchases and
  -- all, and not a balance that a mark or a debt beside it can make up.
  SELECT gems, total_purchased INTO v_balance, v_bought FROM public.user_gems WHERE user_id = p_uid;
  v_balance := GREATEST(0, COALESCE(v_balance, 0));
  UPDATE public.economy_wallet SET
    accepted = v_before || pg_catalog.jsonb_build_object(
      'gems', GREATEST(0, public.economy_gems_earned(v_before) + v_balance)),
    purchased_gems_mark = COALESCE(v_bought, 0),
    gem_bank = 0
  WHERE user_id = p_uid;
  v_applied := public.reconcile_uploaded_save(p_uid, CASE
    WHEN public.economy_int(p_save, 'gems', 0, 2000000000) IS NULL THEN p_save
    ELSE p_save || pg_catalog.jsonb_build_object(
      'gems', GREATEST(0, public.economy_gems_earned(p_save) + v_balance)) END);

  SELECT * INTO v_wallet FROM public.economy_wallet WHERE user_id = p_uid;
  v_acc := v_wallet.accepted || pg_catalog.jsonb_build_object('gems', COALESCE(v_before->'gems', '0'::jsonb));
  v_used := CASE WHEN v_wallet.allow_day = v_today THEN v_wallet.allow_used ELSE '{}'::jsonb END;

  -- Amounts. XP is judged as one number, the lifetime behind level and xp.
  FOREACH v_key IN ARRAY ARRAY['coins', 'xp', 'seasonXP', 'cardPacks', 'premiumPacks', 'legendaryPacks'] LOOP
    IF v_key = 'xp' THEN
      CONTINUE WHEN public.economy_int(p_save, 'level', 1, 200) IS NULL
        OR public.economy_int(p_save, 'xp', 0, 100000000) IS NULL;
      v_claim := public.economy_lifetime(
        public.economy_int(p_save, 'level', 1, 200)::integer, public.economy_int(p_save, 'xp', 0, 100000000)::integer);
      v_got := public.economy_lifetime(
        COALESCE(public.economy_int(v_acc, 'level', 1, 200), 1)::integer,
        COALESCE(public.economy_int(v_acc, 'xp', 0, 100000000), 0)::integer);
    ELSE
      v_claim := public.economy_int(p_save, v_key, 0, 2000000000);
      v_got := COALESCE(public.economy_int(v_acc, v_key, 0, 2000000000), 0);
    END IF;
    CONTINUE WHEN v_claim IS NULL OR v_claim <= v_got;
    v_cap := (v_caps->>v_key)::bigint;
    v_spent := COALESCE((v_used->>v_key)::bigint, 0);
    v_take := LEAST(v_claim - v_got, GREATEST(0, v_cap - v_spent));
    IF v_take < v_claim - v_got THEN
      v_refused := v_refused || v_key;
    END IF;
    CONTINUE WHEN v_take = 0;
    v_used := v_used || pg_catalog.jsonb_build_object(v_key, v_spent + v_take);
    v_acc := v_acc || CASE WHEN v_key = 'xp' THEN public.economy_progress(v_got + v_take)
      ELSE pg_catalog.jsonb_build_object(v_key, v_got + v_take) END;
  END LOOP;
  v_level := COALESCE(public.economy_int(v_acc, 'level', 1, 200), 1)::integer;

  -- Gems, with the save's own books. Judged by what was earned: how many were
  -- bought is user_gems' to say, and each reader is given that by the mark.
  v_claim := public.economy_int(p_save, 'gems', 0, 2000000000);
  IF v_claim IS NOT NULL THEN
    v_debt := COALESCE(public.economy_int(p_save, 'gemDebt', 0, 2000000000), 0);
    v_acc := v_acc || pg_catalog.jsonb_build_object(
      'gems', v_claim,
      'gemDebt', v_debt,
      'lastSyncedServerGems', COALESCE(public.economy_int(p_save, 'lastSyncedServerGems', 0, 2000000000), 0),
      'pendingGemCharges', pg_catalog.to_jsonb(public.economy_charges(p_save))
    );
    v_got := GREATEST(0, public.economy_gems_earned(v_acc) - public.economy_gems_earned(v_before));
    v_spent := COALESCE((v_used->>'gems')::bigint, 0);
    v_take := LEAST(v_got, GREATEST(0, (v_caps->>'gems')::bigint - v_spent));
    IF v_take > 0 THEN
      v_used := v_used || pg_catalog.jsonb_build_object('gems', v_spent + v_take);
    END IF;
    IF v_take < v_got THEN
      v_refused := v_refused || 'gems'::text;
      v_claim := v_claim - (v_got - v_take);
      v_acc := v_acc || pg_catalog.jsonb_build_object(
        'gems', GREATEST(0, v_claim), 'gemDebt', v_debt + GREATEST(0, -v_claim));
    END IF;
  END IF;

  -- The Premium Pass, when the gems that paid for it were earned ones the
  -- account had not heard of.
  IF p_save->'hasBattlePassPremium' = 'true'::jsonb AND v_acc->'hasBattlePassPremium' IS DISTINCT FROM 'true'::jsonb THEN
    v_spent := COALESCE((v_used->>'gems')::bigint, 0);
    v_cap := (v_caps->>'passGems')::bigint;
    IF v_spent + v_cap <= (v_caps->>'gems')::bigint THEN
      v_used := v_used || pg_catalog.jsonb_build_object('gems', v_spent + v_cap);
      v_acc := v_acc || '{"hasBattlePassPremium": true}'::jsonb;
    ELSE
      v_refused := v_refused || 'hasBattlePassPremium'::text;
    END IF;
  END IF;

  -- Cards paid as rewards. The upload's order, without what is no card.
  IF pg_catalog.jsonb_typeof(p_save->'ownedCards') = 'array' THEN
    SELECT COALESCE(pg_catalog.array_agg(public.economy_card_key(e.value)), ARRAY[]::TEXT[]) INTO v_owned
    FROM pg_catalog.jsonb_array_elements(COALESCE(v_acc->'ownedCards', '[]'::jsonb)) AS e(value);
    v_cap := (v_caps->>'cards')::bigint;
    v_spent := COALESCE((v_used->>'cards')::bigint, 0);
    WITH claimed AS (
      SELECT k, min(ord) AS ord
      FROM (
        SELECT public.economy_card_key(e.value) AS k, e.ord
        FROM pg_catalog.jsonb_array_elements(p_save->'ownedCards') WITH ORDINALITY AS e(value, ord)
      ) AS c
      WHERE k IS NOT NULL
      GROUP BY k
    ), judged AS (
      SELECT k, ord, k = ANY (v_owned) AS held,
        pg_catalog.count(*) FILTER (WHERE NOT (k = ANY (v_owned))) OVER (ORDER BY ord) AS nth
      FROM claimed
    )
    SELECT
      COALESCE(pg_catalog.jsonb_agg(
        CASE WHEN k ~ '^[0-9]+$' THEN pg_catalog.to_jsonb(k::integer) ELSE pg_catalog.to_jsonb(k) END ORDER BY ord
      ) FILTER (WHERE held OR nth <= v_cap - v_spent), '[]'::jsonb),
      pg_catalog.count(*) FILTER (WHERE NOT held AND nth <= v_cap - v_spent),
      pg_catalog.count(*) FILTER (WHERE NOT held)
      INTO v_cards, v_take, v_claim
    FROM judged;
    v_acc := v_acc || pg_catalog.jsonb_build_object('ownedCards', v_cards);
    IF v_take > 0 THEN
      v_used := v_used || pg_catalog.jsonb_build_object('cards', v_spent + v_take);
    END IF;
    IF v_take < v_claim THEN
      v_refused := v_refused || 'ownedCards'::text;
    END IF;
  END IF;

  -- Stars, cosmetics and plaques have no price of their own: well-formed is
  -- all that is asked. As claimed rather than added to, so a reset empties them.
  IF pg_catalog.jsonb_typeof(p_save->'cardStars') = 'object' THEN
    SELECT COALESCE(pg_catalog.jsonb_object_agg(s.key, s.value), '{}'::jsonb) INTO v_cards
    FROM pg_catalog.jsonb_each(p_save->'cardStars') AS s
    WHERE s.value IN ('1'::jsonb, '2'::jsonb, '3'::jsonb)
      AND EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(v_acc->'ownedCards') AS c(id)
        WHERE public.economy_card_key(c.id) = s.key
      );
    v_acc := v_acc || pg_catalog.jsonb_build_object('cardStars', v_cards);
  END IF;
  IF pg_catalog.jsonb_typeof(p_save->'unlockedCosmetics') = 'array' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(c.id ORDER BY c.ord), '[]'::jsonb) INTO v_cards
    FROM (
      SELECT e.id, e.ord FROM pg_catalog.jsonb_array_elements_text(p_save->'unlockedCosmetics') WITH ORDINALITY AS e(id, ord)
      WHERE e.id ~ '^[a-z0-9-]{1,40}$' ORDER BY e.ord LIMIT 60
    ) AS c;
    v_acc := v_acc || pg_catalog.jsonb_build_object('unlockedCosmetics', v_cards);
  END IF;
  IF pg_catalog.jsonb_typeof(p_save->'claimedPlaques') = 'array' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(e.id ORDER BY e.ord), '[]'::jsonb) INTO v_cards
    FROM pg_catalog.jsonb_array_elements_text(p_save->'claimedPlaques') WITH ORDINALITY AS e(id, ord)
    WHERE (e.id = 'plaque_10' AND v_level >= 10) OR (e.id = 'plaque_25' AND v_level >= 25)
      OR (e.id = 'plaque_50' AND v_level >= 50);
    v_acc := v_acc || pg_catalog.jsonb_build_object('claimedPlaques', v_cards);
  END IF;

  -- Shortcuts bought with earned gems. One sold on the server stays sold.
  SELECT * INTO v_sold FROM public.convenience_unlocks WHERE user_id = p_uid;
  FOREACH v_key IN ARRAY ARRAY['decksUnlocked', 'storageUnlocked', 'instantOpen', 'bonusDeckSlot'] LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(p_save->v_key) IS DISTINCT FROM 'boolean';
    v_acc := v_acc || pg_catalog.jsonb_build_object(v_key, (p_save->>v_key)::boolean OR COALESCE(CASE v_key
      WHEN 'decksUnlocked' THEN v_sold.deck_slots
      WHEN 'storageUnlocked' THEN v_sold.storage
      WHEN 'instantOpen' THEN v_sold.instant_open
      ELSE (v_marks->>'purchased')::bigint > 0
    END, false));
  END LOOP;

  v_claim := public.economy_int(p_save, 'coinDoublerExpiresAt', 0, 9000000000000);
  IF v_claim > COALESCE(public.economy_int(v_acc, 'coinDoublerExpiresAt', 0, 9000000000000), 0) THEN
    IF v_claim <= v_now_ms + (v_caps->>'doublerDays')::bigint * 86400000 THEN
      v_acc := v_acc || pg_catalog.jsonb_build_object('coinDoublerExpiresAt', v_claim);
    ELSE
      v_refused := v_refused || 'coinDoublerExpiresAt'::text;
    END IF;
  END IF;

  -- The ledgers up to now are in this save: what the device did not claim, it
  -- has spent. Left pending, they were paid to the next device to read it.
  UPDATE public.economy_wallet SET
    accepted = v_acc,
    allow_day = v_today,
    allow_used = v_used,
    players_coins_mark = GREATEST(0, COALESCE((v_marks->>'playerCoins')::integer, 0)),
    party_mark = GREATEST(0, COALESCE((v_marks->>'party')::integer, 0)),
    pack_coins_mark = GREATEST(0, COALESCE((v_marks->>'packCoins')::integer, 0)),
    bonus_bank = 0,
    gem_bank = 0,
    pack_bank = 0,
    card_slots = 0,
    -- With the write this one goes over: an account's first save, and one from
    -- before there was a list, are in no list yet.
    writes = public.economy_note_write(
      public.economy_note_write(v_wallet.writes,
        (SELECT s.save->>'writeId' FROM public.player_saves s WHERE s.user_id = p_uid)),
      p_save->>'writeId'),
    mac = public.economy_hmac(public.economy_canonical(v_acc, v_wallet.economy_rev))
  WHERE user_id = p_uid;

  IF pg_catalog.cardinality(v_refused) > 0 THEN
    PERFORM public.economy_log(p_uid, 'allowance', pg_catalog.jsonb_build_object('refused', pg_catalog.to_jsonb(v_refused)));
  END IF;

  -- Say so only when something claimed was not kept, not when a shortcut the
  -- server sold was missing from the claim.
  SELECT pg_catalog.bool_or(p_save->a.key IS DISTINCT FROM a.value) INTO v_short
  FROM pg_catalog.jsonb_each(v_acc) AS a
  WHERE p_save ? a.key AND a.value <> 'true'::jsonb;
  v_short := COALESCE(v_short, false);
  RETURN v_applied || pg_catalog.jsonb_build_object(
    'save', (v_applied->'save') || v_acc,
    'clamped', v_short,
    'notice', CASE WHEN v_short
      THEN 'The house corrected the till. What you keep is what this account has earned.' ELSE NULL END
  );
END;
$$;

ALTER FUNCTION public.reward_held(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.reroll_challenge(TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_catch_up() OWNER TO postgres;
ALTER FUNCTION public.claim_level_bonus() OWNER TO postgres;
ALTER FUNCTION public.grandfather_reward_claims() OWNER TO postgres;
ALTER FUNCTION public.economy_take_upload(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reward_held(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_take_upload(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reroll_challenge(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_catch_up() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_level_bonus() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.grandfather_reward_claims() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reroll_challenge(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_catch_up() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_level_bonus() TO authenticated;
GRANT EXECUTE ON FUNCTION public.grandfather_reward_claims() TO authenticated;
