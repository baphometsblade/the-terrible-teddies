-- Smoke for 20261214120000_house_reward_replay.sql.
-- Apply the migration first. Then:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/house-reward-smoke.sql
--
-- This does not create a user and does not pay anyone. It checks that the
-- pay and lock functions are not executable by anon or authenticated, that
-- a player can still ask for a ticket, and that record_pack_win no longer
-- grants a win by itself. A forged record_pack_win is rejected in the
-- function body (proof_hash IS NULL -> unverified); exercising that branch
-- needs a signed-in user, which the migration's own SQL tests cover.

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
    RAISE EXCEPTION 'record_pack_win still counts a ticket the server did not replay';
  END IF;

  IF position('coins = coins +' in pg_get_functiondef('public.sync_battle_result(boolean, integer, integer, integer)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'sync_battle_result still credits the client coin figure';
  END IF;
END $$;
