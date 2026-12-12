-- Two more brakes on the battle result a client reports about itself.
--
-- Battles are resolved in the browser, so sync_battle_result takes the
-- client's word that it won. Its only brake was five results a minute, and
-- that bounds the rate, not the total: a loop of signed-in calls banked about
-- 7,200 wins a day. A win is worth 8 trophies and, while the streak climbs, 5
-- more (player_trophies), so one account could post about 93,600 trophies a
-- day and take the top of the public leaderboard. Nothing money-bearing reads
-- these columns; the harm is to the ranking and to the players pushed off it.
--
--   * A GAP between counted results: one every 20 seconds. A real battle
--     takes longer than that to play, so an honest client never meets it. A
--     burst of calls counts once, which is also what a double-fired result
--     (the game-over path and the pagehide listener both reporting) should be.
--   * A CEILING per 24 hours: 200 results. No player finishes 200 battles in
--     a day, and the gap alone would still let a loop count 4,320 of them.
--
-- Both go through consume_rate_limit with their limits written here, as
-- record_pack_win does, so check_rate_limit's list of actions does not grow.
-- Each is one rate_limits row per account, which the existing limiter's table
-- and lock already serve.
--
-- Order matters. The gap comes before the ceiling so that a call the gap drops
-- does not spend a place under the ceiling: the day counts exactly the results
-- that were counted. The minute limit stays first and unchanged. A dropped
-- call returns silently, like the limit already there; the client does not
-- wait on this call and does not retry it. The day is a window that opens at
-- the first counted result and lasts 24 hours, so up to twice the ceiling can
-- land across one boundary; that is still about 5,200 trophies, not 93,600.
--
-- What this does not do: it caps a forger, it does not stop one. A script can
-- still report up to 200 wins a day, about 2,600 trophies, and nothing here
-- shows that a battle was dealt. The remaining fix is the one record_pack_win
-- already uses (20261205210000): count a win only when it redeems a reward
-- ticket issued when the battle began. That needs the client to carry the
-- ticket from the battle's start to its result, so it is a separate change.
--
-- The body is the one from 20261107000000 with the two checks added; the
-- signature, the clamps, the streak and the grants are as they were.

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

  -- Throttle against this session, not an id from the request. Once the
  -- window is spent the write is dropped. Battles are client-resolved, so
  -- this is the brake on a loop of forged wins.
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

  -- Clamp client-supplied magnitudes to sane per-battle maxima.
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

REVOKE ALL ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) TO authenticated;
