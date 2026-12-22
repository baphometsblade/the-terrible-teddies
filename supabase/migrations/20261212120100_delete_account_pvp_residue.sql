-- Account deletion leaves nothing of the player in Pub Brawl.
--
-- delete_my_account relied on foreign-key cascades, and Pub Brawl keeps the
-- player in places no foreign key reaches:
--   * pvp_slips holds both names of a finished brawl, and slip_preview serves
--     them to anyone holding the match link, signed out;
--   * pvp_actions.user_id, push_debounce.actor and ladder_players.rival_id
--     are plain uuids, so a deleted player's id stayed in other people's rows
--     (and in their own move log, which nobody can use any more);
--   * pvp_matches.result names the winner and the loser by id.
-- And the cascade that did run took the player's seat out of every match they
-- were in while leaving the match 'active' (see pvp_close_orphans, previous
-- migration), which locked their opponent out of the bar.
--
-- So, before the account goes, while pvp_players still says which matches
-- were theirs: the slip names become 'A former regular' (the winner's name
-- sits in username and the loser's in rival_name; the seat that won is on the
-- match), their moves and the push debounce rows they caused are removed, the
-- ladder rows that named them as a rival forget it, and their id is cleared
-- from the stored result. After the account is gone, pvp_close_orphans
-- finishes the matches it left with one seat.
--
-- What stays, on purpose: the names inside a finished match's setup, state
-- and log, and inside any saved replay. A replay's hash covers the seat names,
-- so rewriting one makes the opponent's copy fail to play back; the replay
-- belongs to the player who kept it. The surviving player's own view of the
-- match also still carries the opponent's name.
--
-- This is the one definition of delete_my_account after
-- 20261107150000_platform_growth.sql, with the body it had plus the above.
-- Idempotent. Not mirrored into supabase/bootstrap.sql: the baseline has no
-- Pub Brawl tables.

CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.check_rate_limit('data_delete') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  -- rate_limits has no foreign key, so it would survive the account.
  DELETE FROM public.rate_limits WHERE user_id = v_uid;

  -- The slip is public by link, so the name goes first. A slip is always the
  -- winner's: username is theirs, rival_name is the loser's.
  UPDATE public.pvp_slips s
  SET username = CASE WHEN m.winner_seat = pl.seat THEN 'A former regular' ELSE s.username END,
      rival_name = CASE WHEN m.winner_seat = pl.seat THEN s.rival_name ELSE 'A former regular' END
  FROM public.pvp_players pl
  JOIN public.pvp_matches m ON m.id = pl.match_id
  WHERE pl.user_id = v_uid AND s.match_id = pl.match_id;

  -- Read through the matches the player sat in: pvp_actions has no index on
  -- user_id and does not need one for a rare deletion.
  DELETE FROM public.pvp_actions a
  USING public.pvp_players pl
  WHERE pl.user_id = v_uid AND a.match_id = pl.match_id AND a.user_id = v_uid;

  UPDATE public.pvp_matches m
  SET result = m.result
    || CASE WHEN m.result->>'winner_id' = v_uid::text
         THEN pg_catalog.jsonb_build_object('winner_id', NULL) ELSE '{}'::jsonb END
    || CASE WHEN m.result->>'loser_id' = v_uid::text
         THEN pg_catalog.jsonb_build_object('loser_id', NULL) ELSE '{}'::jsonb END
  WHERE m.id IN (SELECT pl.match_id FROM public.pvp_players pl WHERE pl.user_id = v_uid)
    AND (m.result->>'winner_id' = v_uid::text OR m.result->>'loser_id' = v_uid::text);

  DELETE FROM public.push_debounce WHERE actor = v_uid;
  UPDATE public.ladder_players SET rival_id = NULL WHERE rival_id = v_uid;

  -- The rest follows the account: players, saves, gems, holds, activity, staff.
  -- purchases.user_id is ON DELETE SET NULL, so the sale stays and the person does not.
  DELETE FROM auth.users WHERE id = v_uid;

  -- Every match the account was seated in has lost a seat.
  PERFORM public.pvp_close_orphans();
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;
