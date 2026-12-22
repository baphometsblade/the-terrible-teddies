-- sync_battle_result with both rewrites of it: the server-computed coins and the
-- two brakes on how often a result counts.
--
-- Two changes to this function were written apart and each started from the
-- body before the other:
--
--   * 20261212110200 added a gap (one counted result per 20 seconds) and a
--     ceiling (200 a day) after the minute limit, because the function takes
--     the client's word that it won.
--   * 20261215190000 stopped reading the client's coins: the database computes
--     the fight formula, the Coin Doubler and the night extra, and pays them.
--
-- The later file replaced the earlier one whole, so on a project that has both
-- the brakes are gone. This file is the one body that has everything, and
-- nothing else: the signature, the clamps, the streak, the locked-deal
-- short-circuit and the grants are as 20261215190000 left them, and the two
-- brakes are 20261212110200's, in the same place and the same order.
--
-- It matters more than it did. The brakes used to bound a ranking (trophies).
-- The coins a result pays are now the server's own, and the cloud save keeps
-- an upload's coins only as far as the ledgers explain them
-- (20261215200000_server_save_economy.sql), `players.coins` among them. A loop
-- of signed-in calls, five a minute with nothing else in the way, could bank
-- up to 7,200 results a day, each paying 25 to 1,000 coins, and the save
-- economy would count every one as explained. With the brakes a day pays at
-- most 200 results.
--
-- Order matters, as it did there. The minute limit stays first and unchanged.
-- The gap comes before the ceiling so that a call the gap drops does not spend
-- a place under the ceiling: the day counts exactly the results that were
-- counted. A dropped call returns silently, as the limit already there does;
-- the client does not wait on this call and does not retry it. Both come
-- before note_coin_battle_day and before the locked-deal short-circuit: a
-- burst of calls counts once, which is also what a double-fired result (the
-- game-over path and the pagehide listener both reporting) should be, and a
-- verified fight's own report counts as the one result it is.
--
-- Both go through consume_rate_limit with their limits written here, as
-- record_pack_win does, so check_rate_limit's list of actions does not grow.
-- The day is a window that opens at the first counted result and lasts 24
-- hours, so up to twice the ceiling can land across one boundary.
--
-- What this does not do: it caps a forger, it does not stop one. A fight the
-- server dealt and replayed (apply_verified_house_reward) is the proof; a
-- client that does not carry a ticket still reports on its word, braked.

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
  v_night          JSONB;
  v_num            INTEGER;
  v_den            INTEGER;
  v_hit            TEXT;
  v_scaled         INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  IF NOT public.check_rate_limit('battle_result') THEN
    RETURN;
  END IF;

  -- Twenty seconds between counted results, then at most 200 in a day. The
  -- gap first: a result it drops must not use up one of the day's places.
  IF NOT public.consume_rate_limit(v_uid, 'battle_result_gap', 1, 20) THEN
    RETURN;
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'battle_result_day', 200, 86400) THEN
    RETURN;
  END IF;

  PERFORM public.note_coin_battle_day(v_uid);

  -- A locked deal on the latest ticket is the fight in hand. Paying it here
  -- as well as in apply_verified_house_reward credits the win twice.
  -- The doubler and the night extra for that fight are claim_verified_fight_bonus.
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

  -- Forged amounts are discarded. The client coin argument is not read.
  v_damage  := LEAST(GREATEST(COALESCE(p_damage_dealt, 0), 0), 10000);
  v_healing := LEAST(GREATEST(COALESCE(p_healing_done, 0), 0), 10000);

  SELECT current_win_streak, best_win_streak
  INTO v_current_streak, v_best_streak
  FROM public.players WHERE user_id = v_uid;

  IF p_won THEN
    v_current_streak := COALESCE(v_current_streak, 0) + 1;
    v_best_streak := GREATEST(COALESCE(v_best_streak, 0), v_current_streak);
    v_coins := LEAST(25 + 5 * v_current_streak, 1000);
  ELSE
    v_current_streak := 0;
    v_coins := 5;
  END IF;

  IF public.coin_doubler_covers(v_uid, pg_catalog.now()) THEN
    v_coins := LEAST(v_coins * 2, 1000);
  END IF;

  v_night := public.coin_night_terms(pg_catalog.now());
  IF v_night IS NOT NULL THEN
    v_num := (v_night->>'num')::integer;
    v_den := (v_night->>'den')::integer;
    IF v_den > 0 AND v_num IN (2, 3) AND v_den IN (1, 2) THEN
      v_scaled := LEAST((v_coins * v_num) / v_den, 1000);
      INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
      VALUES (v_uid, 'night', v_night->>'period', LEAST(2000, GREATEST(0, v_scaled - v_coins)))
      ON CONFLICT (user_id, kind, period) DO NOTHING
      RETURNING period INTO v_hit;
      IF v_hit IS NOT NULL THEN
        v_coins := v_scaled;
      END IF;
    END IF;
  END IF;

  -- The fourth argument stays in the signature so a cached client still matches.
  -- It is not read. v_coins above is the whole grant.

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

REVOKE ALL ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) TO authenticated;
