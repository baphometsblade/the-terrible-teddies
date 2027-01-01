-- Saved challenge stamps use Date#toDateString(), which zero-pads days 1-9.
-- A paid weekly reroll is charged on the UTC day, not across the whole week.

ALTER TABLE public.reward_progress
  ADD COLUMN IF NOT EXISTS weekly_paid_day TEXT,
  ADD COLUMN IF NOT EXISTS weekly_paid_today INTEGER NOT NULL DEFAULT 0;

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
      + CASE WHEN COALESCE((SELECT weekly_paid_day FROM public.reward_progress WHERE user_id = v_uid), '')
                  = pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')
             THEN COALESCE((SELECT weekly_paid_today FROM public.reward_progress WHERE user_id = v_uid), 0)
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
       SET weekly_reroll_key = v_stamp,
           weekly_swaps = v_swaps,
           weekly_paid_day = pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD'),
           weekly_paid_today = CASE
             WHEN weekly_paid_day IS DISTINCT FROM pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD') THEN
               CASE WHEN pg_catalog.jsonb_array_length(v_swaps) > 1 THEN 1 ELSE 0 END
             ELSE weekly_paid_today + CASE WHEN pg_catalog.jsonb_array_length(v_swaps) > 1 THEN 1 ELSE 0 END
           END
     WHERE user_id = v_uid;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'from', p_from, 'to', v_to, 'period', p_period);
END;
$$;

ALTER FUNCTION public.reward_held(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.reroll_challenge(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reward_held(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reroll_challenge(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reroll_challenge(TEXT, TEXT) TO authenticated;
