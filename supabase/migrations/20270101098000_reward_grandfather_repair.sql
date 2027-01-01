-- Accounts grandfathered before the save named a level can still sit at
-- cursor 1. Raise that cursor to the save level once, without paying again.
-- The new client is not live yet, so no withheld bonus is waiting on it.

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

  -- Only the first grandfather marks levels already on the save. A later
  -- sign-in must not swallow a level-up whose coins are still unpaid.
  UPDATE public.reward_progress
     SET level_bonus_through = CASE
           WHEN claims_grandfathered THEN level_bonus_through
           WHEN public.economy_int(v_save, 'level', 1, 200) IS NULL THEN level_bonus_through
           ELSE GREATEST(level_bonus_through, public.economy_int(v_save, 'level', 1, 200)::integer)
         END,
         claims_grandfathered = claims_grandfathered
           OR public.economy_int(v_save, 'level', 1, 200) IS NOT NULL
   WHERE user_id = v_uid;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'seen', v_n);
END;
$$;

UPDATE public.reward_progress p
   SET level_bonus_through = GREATEST(
     p.level_bonus_through,
     COALESCE(public.economy_int(public.reward_save(p.user_id), 'level', 1, 200), 1)::integer
   )
 WHERE p.claims_grandfathered
   AND p.level_bonus_through = 1
   AND COALESCE(public.economy_int(public.reward_save(p.user_id), 'level', 1, 200), 1) > 1;

ALTER FUNCTION public.grandfather_reward_claims() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.grandfather_reward_claims() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grandfather_reward_claims() TO authenticated;
