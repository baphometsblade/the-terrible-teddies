-- Smoke for 20261214120000_house_reward_replay.sql.
-- Apply the migration first. Then:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/house-reward-smoke.sql
--
-- This does not create a user and does not pay anyone. It checks that the
-- pay and lock functions are not executable by anon or authenticated, that
-- a player can still ask for a ticket, and that a locked deal is not also
-- paid by the old client-attested functions. A ticket with no locked deal
-- still takes that old path. Exercising either branch needs a signed-in
-- user, which the migration's own SQL tests cover.

DO $$
BEGIN
  IF has_function_privilege(
    'anon',
    'public.apply_verified_house_reward(uuid, uuid, text, boolean, integer, integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'anon can apply a house reward';
  END IF;

  IF has_function_privilege(
    'authenticated',
    'public.apply_verified_house_reward(uuid, uuid, text, boolean, integer, integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated can apply a house reward';
  END IF;

  IF has_function_privilege(
    'anon',
    'public.lock_reward_deal(uuid, uuid, jsonb)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'anon can lock a reward deal';
  END IF;

  IF has_function_privilege(
    'authenticated',
    'public.lock_reward_deal(uuid, uuid, jsonb)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated can lock a reward deal';
  END IF;

  IF NOT has_function_privilege(
    'authenticated',
    'public.issue_reward_ticket(text, jsonb)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'a signed-in player cannot ask for a reward ticket';
  END IF;

  IF NOT has_function_privilege(
    'service_role',
    'public.apply_verified_house_reward(uuid, uuid, text, boolean, integer, integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'the reward function cannot pay';
  END IF;

  IF position('unverified' in pg_get_functiondef('public.record_pack_win(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'record_pack_win counts a locked ticket the server did not replay';
  END IF;

  IF position('unverified' in pg_get_functiondef('public.record_pack_win(uuid)'::regprocedure))
     > position('wins = wins + 1' in pg_get_functiondef('public.record_pack_win(uuid)'::regprocedure)) THEN
    RAISE EXCEPTION 'a locked deal can still increment pack wins';
  END IF;

  -- Absent counts as failing: position() answers 0 for a body with no locked-deal
  -- check at all, which is not "before the coins", and used to pass this test.
  IF position('opponent_ids' in pg_get_functiondef('public.sync_battle_result(boolean, integer, integer, integer)'::regprocedure)) = 0
     OR position('opponent_ids' in pg_get_functiondef('public.sync_battle_result(boolean, integer, integer, integer)'::regprocedure))
        > position('coins = coins +' in pg_get_functiondef('public.sync_battle_result(boolean, integer, integer, integer)'::regprocedure)) THEN
    RAISE EXCEPTION 'a locked deal can still be paid by the client coin figure';
  END IF;

  IF position('coins = COALESCE(coins, 0) + v_coins' in pg_get_functiondef('public.apply_verified_house_reward(uuid, uuid, text, boolean, integer, integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'a verified house result does not pay coins';
  END IF;
END $$;
