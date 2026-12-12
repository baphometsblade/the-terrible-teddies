#!/usr/bin/env bash
# Replay every migration against a real PostgreSQL, in filename order, exactly
# as `supabase db push` would — then assert the security properties actually
# hold on the resulting schema.
#
# This exists because a migration that PostgreSQL refuses to apply is invisible
# to every other gate. Lint, vitest and playwright never execute SQL. A security
# migration once shipped with `CREATE OR REPLACE FUNCTION ... RETURNS void` over
# a function previously declared `RETURNS INTEGER`; Postgres rejected it (42P13),
# the CLI's per-file transaction rolled the whole thing back, and the REVOKEs
# that were the entire point of the file silently never ran. All 258 unit tests
# and 35 e2e tests passed against that build.
#
# Usage:  DATABASE_URL=postgres://... scripts/check-migrations.sh
# In CI the postgres service container supplies DATABASE_URL.
set -euo pipefail

DB="${DATABASE_URL:?set DATABASE_URL to a scratch PostgreSQL, e.g. postgres://postgres:postgres@localhost:5432/postgres}"
PSQL=(psql "$DB" -v ON_ERROR_STOP=1 -q)

echo "==> Scaffolding Supabase-shaped prerequisites"
"${PSQL[@]}" <<'SQL'
DO $$ BEGIN
  CREATE ROLE anon NOLOGIN;          EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE ROLE service_role NOLOGIN;  EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY, email TEXT);

-- Supabase's helpers, reading the same request GUC PostgREST sets.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $fn$
  SELECT nullif(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', ''), '')::uuid
$fn$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT LANGUAGE sql STABLE AS $fn$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '')
$fn$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- The bootstrap line that makes the anon-grant problem real: every newly
-- created function gets a DIRECT execute grant to anon, which a
-- REVOKE ... FROM public does NOT remove.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO postgres, anon, authenticated, service_role;

-- `players` predates the migration history (it was created outside migrations),
-- so migrations that ALTER it assume it exists. Create it here so the chain can
-- be replayed from empty.
CREATE TABLE IF NOT EXISTS public.players (
  user_id  UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username TEXT,
  coins    INTEGER DEFAULT 0,
  wins     INTEGER DEFAULT 0,
  losses   INTEGER DEFAULT 0,
  level    INTEGER DEFAULT 1,
  xp       INTEGER DEFAULT 0,
  trophies INTEGER DEFAULT 0
);

-- Pre-migration fixture rows for the username-backfill assertion below: one
-- account whose stored name is its email local part (the pre-bba1f55 leak),
-- one whose name was deliberately customized after the fix. The backfill
-- migration must scrub the first and MUST NOT touch the second — the
-- over-broad "WHERE username IS NOT NULL" variant destroyed every custom name.
INSERT INTO auth.users (id, email) VALUES
  ('22222222-2222-4222-8222-222222222222', 'a.smith@corp.example'),
  ('33333333-3333-4333-8333-333333333333', 'bob@mail.example')
ON CONFLICT DO NOTHING;
INSERT INTO public.players (user_id, username) VALUES
  ('22222222-2222-4222-8222-222222222222', 'a.smith'),
  ('33333333-3333-4333-8333-333333333333', 'DreadBear')
ON CONFLICT DO NOTHING;
SQL

echo "==> Applying migrations in filename order"
for f in supabase/migrations/*.sql; do
  # --single-transaction mirrors the CLI: any statement error rolls back the
  # whole file, so a partial apply can never look like a success.
  if psql "$DB" -v ON_ERROR_STOP=1 -q --single-transaction -f "$f" >/dev/null 2>/tmp/mig_err; then
    echo "    ok   $(basename "$f")"
  else
    echo "    FAIL $(basename "$f")"
    sed 's/^/         /' /tmp/mig_err
    exit 1
  fi
done

echo "==> Asserting security properties on the resulting schema"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  fn   TEXT;
  bad  TEXT := '';
BEGIN
  -- No money-path function may be executable by anon.
  FOR fn IN SELECT unnest(ARRAY['add_user_gems','fulfill_gem_purchase','reverse_gem_purchase','restore_gem_purchase','cleanup_rate_limits'])
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn
        AND has_function_privilege('anon', p.oid, 'EXECUTE')
    ) THEN bad := bad || format('  anon can EXECUTE %s%s', fn, chr(10)); END IF;
  END LOOP;

  -- The positive service-role assertion must exist.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'is_service_role'
  ) THEN bad := bad || '  is_service_role() was never created' || chr(10); END IF;

  -- Clients must not hold any write privilege on ANY of the three tables that
  -- carry player state or money. This used to check `players` alone, and the
  -- two tables holding real money were the ones left out: user_gems and
  -- purchases still granted anon and authenticated the full arwdDxt set.
  -- TRUNCATE is not gated by row-level security, so `TRUNCATE public.user_gems`
  -- executed as `authenticated` with an ordinary JWT emptied the table — every
  -- player's paid balance — while the same statement against `players` was
  -- correctly denied. Loop, so adding a table cannot silently skip this.
  FOR fn IN SELECT unnest(ARRAY['players','user_gems','purchases'])
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.role_table_grants
      WHERE table_name = fn AND grantee IN ('anon','authenticated')
        AND privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')
    ) THEN bad := bad || format('  anon/authenticated still hold a write grant on %s%s', fn, chr(10)); END IF;
  END LOOP;

  -- set_player_username is a user-callable rename: authenticated may execute it,
  -- anon may not (an unauthenticated caller must not be able to set names).
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_player_username'
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN bad := bad || '  authenticated cannot EXECUTE set_player_username' || chr(10); END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_player_username'
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN bad := bad || '  anon can EXECUTE set_player_username' || chr(10); END IF;

  IF bad <> '' THEN
    RAISE EXCEPTION E'Security assertions FAILED:\n%', bad;
  END IF;
  RAISE NOTICE 'security assertions passed';
END $$;
SQL

echo "==> Asserting leaderboard-integrity BEHAVIOUR (not just grants)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  uid   UUID := '11111111-1111-4111-8111-111111111111';
  v_exp INTEGER;
  v_wins INTEGER;
BEGIN
  INSERT INTO auth.users (id, email) VALUES (uid, 'jane.doe@example.com') ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id) VALUES (uid) ON CONFLICT DO NOTHING;
  -- Impersonate the authenticated caller so auth.uid() = uid inside the RPCs.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', uid::text, 'role', 'authenticated')::text, true);

  -- (1) The experience fraud must fail BOTH ways: a single huge sync must not
  --     set the raw client value, and a rapid LOOP of capped syncs must be
  --     rate-limited — the +200/call cap alone just converts the one-call
  --     exploit into a 50-iteration console loop. With the server default of
  --     5 calls/window, six rapid syncs may apply at most five increases.
  PERFORM public.sync_player_level(100, 10000);
  SELECT experience INTO v_exp FROM public.players WHERE user_id = uid;
  IF v_exp > 200 THEN
    RAISE EXCEPTION 'sync_player_level did NOT cap the experience increase: got %', v_exp;
  END IF;
  PERFORM public.sync_player_level(100, 10000);
  PERFORM public.sync_player_level(100, 10000);
  PERFORM public.sync_player_level(100, 10000);
  PERFORM public.sync_player_level(100, 10000);
  PERFORM public.sync_player_level(100, 10000); -- 6th call in the window
  SELECT experience INTO v_exp FROM public.players WHERE user_id = uid;
  IF v_exp > 1000 THEN
    RAISE EXCEPTION 'sync_player_level is NOT rate-limited: a rapid loop reached experience %', v_exp;
  END IF;

  -- (2) Rapid battle syncs must be rate-limited: with the server default of
  --     5 per window, the 6th win in one window must not land.
  PERFORM public.sync_battle_result(true, 0, 0, 0);
  PERFORM public.sync_battle_result(true, 0, 0, 0);
  PERFORM public.sync_battle_result(true, 0, 0, 0);
  PERFORM public.sync_battle_result(true, 0, 0, 0);
  PERFORM public.sync_battle_result(true, 0, 0, 0);
  PERFORM public.sync_battle_result(true, 0, 0, 0);
  SELECT wins INTO v_wins FROM public.players WHERE user_id = uid;
  IF v_wins <> 5 THEN
    RAISE EXCEPTION 'sync_battle_result is NOT rate-limited: expected 5 wins, got %', v_wins;
  END IF;

  -- (3) The username backfill must be TARGETED. The scaffold seeded two rows
  --     before migrations ran: an email-derived name (the leak) and a
  --     deliberately customized one. The backfill must scrub only the first —
  --     the over-broad "WHERE username IS NOT NULL" variant renamed every
  --     custom name in the game.
  IF EXISTS (
    SELECT 1 FROM public.players
    WHERE user_id = '22222222-2222-4222-8222-222222222222' AND username = 'a.smith'
  ) THEN
    RAISE EXCEPTION 'username backfill left the email-derived name "a.smith" published';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.players
    WHERE user_id = '33333333-3333-4333-8333-333333333333' AND username = 'DreadBear'
  ) THEN
    RAISE EXCEPTION 'username backfill destroyed a deliberately-set name (DreadBear) — it must scrub only email-derived names';
  END IF;

  RAISE NOTICE 'leaderboard-integrity behavioural assertions passed';
END $$;
SQL

echo "==> Asserting TRUNCATE is actually denied, and usernames are sanitised"
"${PSQL[@]}" <<'SQL'
-- Grants are the mechanism; these are the behaviours they are supposed to buy.
-- Asserted by EXECUTING as the client role, because that is what an attacker
-- does — a grant table read the way you expect can still be wrong.
DO $$
DECLARE
  t        TEXT;
  ok       BOOLEAN;
  v_name   TEXT;
  v_user   UUID := '99999999-9999-4999-8999-999999999999';
BEGIN
  FOR t IN SELECT unnest(ARRAY['players','user_gems','purchases'])
  LOOP
    ok := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE authenticated');
      EXECUTE format('TRUNCATE public.%I', t);
    EXCEPTION WHEN insufficient_privilege THEN
      ok := TRUE;
    END;
    RESET ROLE;
    IF NOT ok THEN
      RAISE EXCEPTION 'authenticated could TRUNCATE public.% — RLS does not gate TRUNCATE', t;
    END IF;
  END LOOP;

  -- upsert_player_profile must not be a way around set_player_username's rules.
  INSERT INTO auth.users(id) VALUES (v_user) ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claims',
    format('{"sub":"%s","role":"authenticated"}', v_user), TRUE);
  PERFORM upsert_player_profile(repeat('A', 500) || '<script>');
  SELECT username INTO v_name FROM public.players WHERE user_id = v_user;
  IF v_name IS NULL OR char_length(v_name) > 20 OR v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    RAISE EXCEPTION 'upsert_player_profile stored an unvalidated username: %', left(coalesce(v_name,'<null>'), 40);
  END IF;

  -- ...while still keeping a name that WOULD pass set_player_username.
  DELETE FROM public.players WHERE user_id = v_user;
  PERFORM upsert_player_profile('Grizzly Pete');
  SELECT username INTO v_name FROM public.players WHERE user_id = v_user;
  IF v_name <> 'Grizzly Pete' THEN
    RAISE EXCEPTION 'upsert_player_profile mangled a legitimate username: %', v_name;
  END IF;

  RAISE NOTICE 'truncate/username assertions passed';
END $$;
SQL

echo "==> Asserting the reversal round-trip (reverse -> restore) behaves"
"${PSQL[@]}" <<'SQL'
-- restore_gem_purchase exists because reverse_gem_purchase is one-way, and the
-- webhook calls it on every charge.dispute.created — including inquiries, where
-- Stripe withdraws nothing. These assert the money actually comes back, exactly
-- once, and that the function cannot be used to mint gems.
DO $$
DECLARE
  v_user UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_pi   TEXT := 'pi_check_restore';
  v_out  TEXT;
  v_gems INTEGER;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_user) ON CONFLICT DO NOTHING;
  INSERT INTO purchases(user_id, stripe_session_id, payment_intent, bundle_id,
                        gems_granted, amount_paid, status)
  VALUES (v_user, 'cs_check_restore', v_pi, 'gems_large', 500, 999, 'completed');
  INSERT INTO user_gems(user_id, gems, total_purchased) VALUES (v_user, 500, 500)
    ON CONFLICT (user_id) DO UPDATE SET gems = 500;

  PERFORM reverse_gem_purchase(v_pi, 'disputed');
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_user;
  IF v_gems <> 0 THEN RAISE EXCEPTION 'reverse_gem_purchase did not debit (gems=%)', v_gems; END IF;

  SELECT restore_gem_purchase(v_pi) INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_user;
  IF v_out <> 'restored' OR v_gems <> 500 THEN
    RAISE EXCEPTION 'restore did not put the gems back (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- Idempotent: a replayed webhook must not credit twice.
  SELECT restore_gem_purchase(v_pi) INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_user;
  IF v_out <> 'not_reversed' OR v_gems <> 500 THEN
    RAISE EXCEPTION 'restore was not idempotent (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- Cannot mint gems for a purchase that does not exist.
  SELECT restore_gem_purchase('pi_no_such_intent') INTO v_out;
  IF v_out <> 'not_found' THEN RAISE EXCEPTION 'unknown payment_intent not rejected (%)', v_out; END IF;

  -- A REFUND must never be restorable. Refund and dispute are not symmetric:
  -- a won dispute returns the funds, a refund is money we gave back on purpose.
  -- Stripe allows both on one charge, and the webhook keys restore only on
  -- payment_intent, so without this a refunded customer who also disputed would
  -- keep the money AND the gems.
  INSERT INTO purchases(user_id, stripe_session_id, payment_intent, bundle_id,
                        gems_granted, amount_paid, status)
  VALUES (v_user, 'cs_check_refund', 'pi_check_refund', 'gems_large', 500, 999, 'completed');
  UPDATE user_gems SET gems = 500 WHERE user_id = v_user;

  PERFORM reverse_gem_purchase('pi_check_refund', 'refunded');
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_user;
  IF v_gems <> 0 THEN RAISE EXCEPTION 'refund did not debit (gems=%)', v_gems; END IF;

  SELECT restore_gem_purchase('pi_check_refund') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_user;
  IF v_out <> 'not_reversed' OR v_gems <> 0 THEN
    RAISE EXCEPTION 'a REFUNDED purchase was restorable (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- The rate limiter must not be an unmetered INSERT primitive. action_type is
  -- half the primary key AND caller-supplied, so before this was closed to a
  -- known set, every fresh string minted a permanent row and returned TRUE —
  -- 500 calls, 500 rows, from one signed-in account, straight through the
  -- REVOKE on rate_limits because the function is SECURITY DEFINER.
  DECLARE
    v_rows_before INT;
    v_rows_after  INT;
    v_rejected    BOOLEAN := FALSE;
  BEGIN
    SELECT count(*) INTO v_rows_before FROM rate_limits;
    -- The limiter keys the row on auth.uid(), not an argument.
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_user::text, 'role', 'authenticated')::text, true);
    BEGIN
      PERFORM check_rate_limit('definitely-not-a-real-action');
    EXCEPTION WHEN OTHERS THEN
      v_rejected := TRUE;
    END;
    SELECT count(*) INTO v_rows_after FROM rate_limits;
    IF NOT v_rejected THEN
      RAISE EXCEPTION 'check_rate_limit accepted an unknown action_type';
    END IF;
    IF v_rows_after <> v_rows_before THEN
      RAISE EXCEPTION 'an unknown action_type still wrote % rate_limits row(s)', v_rows_after - v_rows_before;
    END IF;
    -- ...while the three real actions still work.
    IF NOT (check_rate_limit('checkout')
        AND check_rate_limit('battle_result')
        AND check_rate_limit('level_sync')) THEN
      RAISE EXCEPTION 'a legitimate rate-limit action was rejected';
    END IF;
  END;

  RAISE NOTICE 'reversal round-trip assertions passed';
END $$;
SQL

echo "==> Asserting a buyer reads exactly their own purchases (one-per-account check)"
"${PSQL[@]}" <<'SQL'
-- create-checkout-session refuses a second Starter Gem Pack by reading the
-- buyer's purchases with the buyer's own JWT, and the Shop reads the same rows
-- to show the offer as claimed. Both lean on purchases_select_own. If that
-- policy were dropped with RLS left on, the read would return nothing rather
-- than fail, and the check would quietly sell the pack again — so assert what
-- the authenticated role actually sees.
DO $$
DECLARE
  v_buyer UUID := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  v_other UUID := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  v_mine  INTEGER;
  v_theirs INTEGER;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_buyer), (v_other) ON CONFLICT DO NOTHING;
  INSERT INTO purchases(user_id, stripe_session_id, bundle_id, gems_granted, amount_paid, status)
  VALUES (v_buyer, 'cs_check_starter_buyer', 'starter_bundle', 300, 499, 'completed'),
         (v_other, 'cs_check_starter_other', 'starter_bundle', 300, 499, 'completed');

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_mine FROM public.purchases
    WHERE user_id = v_buyer AND bundle_id = 'starter_bundle' AND status = 'completed';
  SELECT count(*) INTO v_theirs FROM public.purchases WHERE user_id = v_other;
  RESET ROLE;

  IF v_mine <> 1 THEN
    RAISE EXCEPTION 'an authenticated buyer cannot read their own completed starter_bundle (saw % rows)', v_mine;
  END IF;
  IF v_theirs <> 0 THEN
    RAISE EXCEPTION 'an authenticated buyer can read another account''s purchases (saw % rows)', v_theirs;
  END IF;
  RAISE NOTICE 'own-purchases read assertions passed';
END $$;
SQL

# ----------------------------------------------------------------------------
# Cloud saves and server-side rank (20261023000000_cloud_saves_and_rank.sql).
# Three blocks: what the grants say, what a signed-in client can actually do
# with them, and what the board and the rank actually return.
# ----------------------------------------------------------------------------
echo "==> Asserting cloud-save and rank grants (player_saves, its RPCs, the trophy board)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  fn  TEXT;
  bad TEXT := '';
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.player_saves'::regclass) THEN
    bad := bad || '  RLS is not enabled on player_saves' || chr(10);
  END IF;
  -- No client role holds ANY privilege on the table: every read and write
  -- goes through the definer functions, and TRUNCATE is not gated by RLS.
  FOR fn IN SELECT unnest(ARRAY['anon','authenticated'])
  LOOP
    IF has_table_privilege(fn, 'public.player_saves',
         'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
      bad := bad || format('  %s holds a privilege on player_saves%s', fn, chr(10));
    END IF;
  END LOOP;

  -- Each RPC: definer rights, a pinned search_path, callable by a signed-in
  -- player and not by the anon key.
  FOR fn IN SELECT unnest(ARRAY['get_player_save','put_player_save','get_my_rank'])
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn AND p.prosecdef
        AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
    ) THEN bad := bad || format('  %s is not SECURITY DEFINER with a pinned search_path%s', fn, chr(10)); END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn AND has_function_privilege('anon', p.oid, 'EXECUTE')
    ) THEN bad := bad || format('  anon can EXECUTE %s%s', fn, chr(10)); END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
    ) THEN bad := bad || format('  authenticated cannot EXECUTE %s%s', fn, chr(10)); END IF;
  END LOOP;

  -- The trophy board is read-only, and anonymous visitors can read it.
  -- It exposes ranking columns only; that is checked behaviourally below.
  IF NOT has_table_privilege('anon', 'public.leaderboard_trophies', 'SELECT') THEN
    bad := bad || '  anon cannot SELECT leaderboard_trophies' || chr(10);
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.leaderboard_trophies', 'SELECT') THEN
    bad := bad || '  authenticated cannot SELECT leaderboard_trophies' || chr(10);
  END IF;
  IF has_table_privilege('authenticated', 'public.leaderboard_trophies', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
    bad := bad || '  authenticated holds a write privilege on leaderboard_trophies' || chr(10);
  END IF;

  IF bad <> '' THEN
    RAISE EXCEPTION E'Cloud-save/rank grant assertions FAILED:\n%', bad;
  END IF;
  RAISE NOTICE 'cloud-save and rank grant assertions passed';
END $$;
SQL

echo "==> Asserting cloud-save BEHAVIOUR as the client roles (own row only, compare-and-swap, size cap)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a  UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
  v_b  UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
  r    JSONB;
  ok   BOOLEAN;
  v_rev BIGINT;
  v_save JSONB;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;

  -- Player A, signed in.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  r := public.get_player_save();
  IF (r->>'rev')::BIGINT <> 0 OR jsonb_typeof(r->'save') <> 'null' THEN
    RAISE EXCEPTION 'a player with no save did not read rev 0 and a null save: %', r;
  END IF;

  -- The first save needs base 0 and lands as rev 1.
  r := public.put_player_save('{"level": 3}'::jsonb, 0);
  IF NOT (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 1 THEN
    RAISE EXCEPTION 'the first save (base 0) was not accepted as rev 1: %', r;
  END IF;

  -- A second "first save" is a conflict: it reports rev 1 and writes nothing.
  r := public.put_player_save('{"level": 99}'::jsonb, 0);
  IF (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 1 THEN
    RAISE EXCEPTION 'a base-0 write over an existing save was not refused with the current rev: %', r;
  END IF;
  r := public.get_player_save();
  IF r->'save'->>'level' <> '3' THEN
    RAISE EXCEPTION 'a refused base-0 write still changed the save: %', r;
  END IF;

  -- In step: base 1 lands as rev 2.
  r := public.put_player_save('{"level": 4}'::jsonb, 1);
  IF NOT (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'a write from the current rev was not accepted: %', r;
  END IF;

  -- Stale: base 1 again, now that the save is at 2. Refused, reporting 2.
  r := public.put_player_save('{"level": 5}'::jsonb, 1);
  IF (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'a write from a stale rev was not refused with the current rev: %', r;
  END IF;
  r := public.get_player_save();
  IF r->'save'->>'level' <> '4' OR (r->>'rev')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'a refused stale write changed the save: %', r;
  END IF;

  -- The size cap: over 64 KiB is refused with PT413 (HTTP 413) and changes
  -- nothing; just under it is accepted.
  ok := FALSE;
  BEGIN
    PERFORM public.put_player_save(jsonb_build_object('blob', repeat('x', 70000)), 2);
  EXCEPTION WHEN SQLSTATE 'PT413' THEN
    ok := TRUE;
  END;
  IF NOT ok THEN RAISE EXCEPTION 'a save over the size cap was not refused with PT413'; END IF;
  r := public.get_player_save();
  IF (r->>'rev')::BIGINT <> 2 THEN RAISE EXCEPTION 'an oversized save still moved the rev: %', r->>'rev'; END IF;
  r := public.put_player_save(jsonb_build_object('level', 6, 'blob', repeat('x', 60000)), 2);
  IF NOT (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 3 THEN
    RAISE EXCEPTION 'a save under the size cap was refused: %', r->>'rev';
  END IF;

  -- Only an object is a save.
  ok := FALSE;
  BEGIN
    PERFORM public.put_player_save('[1, 2, 3]'::jsonb, 3);
  EXCEPTION WHEN SQLSTATE '22023' THEN
    ok := TRUE;
  END;
  IF NOT ok THEN RAISE EXCEPTION 'a non-object save was accepted'; END IF;

  -- The table itself is out of reach, read or write.
  ok := FALSE;
  BEGIN PERFORM 1 FROM public.player_saves; EXCEPTION WHEN insufficient_privilege THEN ok := TRUE; END;
  IF NOT ok THEN RAISE EXCEPTION 'authenticated can SELECT player_saves directly'; END IF;
  ok := FALSE;
  BEGIN UPDATE public.player_saves SET rev = rev + 100; EXCEPTION WHEN insufficient_privilege THEN ok := TRUE; END;
  IF NOT ok THEN RAISE EXCEPTION 'authenticated can UPDATE player_saves directly'; END IF;
  ok := FALSE;
  BEGIN TRUNCATE public.player_saves; EXCEPTION WHEN insufficient_privilege THEN ok := TRUE; END;
  IF NOT ok THEN RAISE EXCEPTION 'authenticated can TRUNCATE player_saves'; END IF;

  -- Player B: sees no save (not A's), and a write carrying A's rev only ever
  -- reaches B's own (empty) row, so it is refused and A's save is untouched.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  r := public.get_player_save();
  IF (r->>'rev')::BIGINT <> 0 OR jsonb_typeof(r->'save') <> 'null' THEN
    RAISE EXCEPTION 'player B could read player A''s save: %', left(r::text, 80);
  END IF;
  r := public.put_player_save('{"level": 1, "who": "B"}'::jsonb, 3);
  IF (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 0 THEN
    RAISE EXCEPTION 'player B''s write with A''s rev was not refused against B''s own row: %', r;
  END IF;
  r := public.put_player_save('{"level": 1, "who": "B"}'::jsonb, 0);
  IF NOT (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 1 THEN
    RAISE EXCEPTION 'player B''s first save was not accepted: %', r;
  END IF;
  RESET ROLE;

  SELECT rev, save INTO v_rev, v_save FROM public.player_saves WHERE user_id = v_a;
  IF v_rev <> 3 OR v_save->>'level' <> '6' OR v_save ? 'who' THEN
    RAISE EXCEPTION 'player A''s save was changed by player B (rev %, level %)', v_rev, v_save->>'level';
  END IF;
  IF (SELECT count(*) FROM public.player_saves WHERE user_id IN (v_a, v_b)) <> 2 THEN
    RAISE EXCEPTION 'expected exactly one save row each for A and B';
  END IF;

  -- The anon key reaches none of it.
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  EXECUTE 'SET LOCAL ROLE anon';
  ok := FALSE;
  BEGIN PERFORM public.get_player_save(); EXCEPTION WHEN insufficient_privilege THEN ok := TRUE; END;
  IF NOT ok THEN RAISE EXCEPTION 'anon can call get_player_save'; END IF;
  ok := FALSE;
  BEGIN PERFORM public.put_player_save('{}'::jsonb, 0); EXCEPTION WHEN insufficient_privilege THEN ok := TRUE; END;
  IF NOT ok THEN RAISE EXCEPTION 'anon can call put_player_save'; END IF;
  ok := FALSE;
  BEGIN PERFORM * FROM public.get_my_rank(); EXCEPTION WHEN insufficient_privilege THEN ok := TRUE; END;
  IF NOT ok THEN RAISE EXCEPTION 'anon can call get_my_rank'; END IF;
  ok := FALSE;
  BEGIN PERFORM 1 FROM public.leaderboard_trophies; ok := TRUE; EXCEPTION WHEN insufficient_privilege THEN ok := FALSE; END;
  IF NOT ok THEN RAISE EXCEPTION 'anon cannot read the public leaderboard'; END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'leaderboard_trophies'
      AND column_name IN ('user_id', 'coins', 'xp', 'level')
  ) THEN
    RAISE EXCEPTION 'leaderboard_trophies exposes a private column';
  END IF;
  RESET ROLE;

  RAISE NOTICE 'cloud-save behavioural assertions passed';
END $$;
SQL

echo "==> Asserting trophies and rank BEHAVIOUR (the client's formula, trophy order, ties share a place)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_x UUID := 'ffffffff-ffff-4fff-8fff-fffffffffff1';
  v_y UUID := 'ffffffff-ffff-4fff-8fff-fffffffffff2';
  v_z UUID := 'ffffffff-ffff-4fff-8fff-fffffffffff3';
  v_none UUID := 'ffffffff-ffff-4fff-8fff-fffffffffff4';
  v_rank BIGINT;
  v_trophies INTEGER;
  v_n INTEGER;
  v_bad INTEGER;
  v_top TEXT;
BEGIN
  -- The same fixture Leaderboard.test.jsx runs calculateTrophies over:
  -- (wins, experience, best streak) -> trophies.
  IF public.player_trophies(0, 0, 0) <> 10
     OR public.player_trophies(NULL, NULL, NULL) <> 10
     OR public.player_trophies(3, 250, 2) <> 64
     OR public.player_trophies(10, 99, 0) <> 90
     OR public.player_trophies(10, 100, 0) <> 100
     OR public.player_trophies(5, -50, 1) <> 55
     OR public.player_trophies(0, -150, 0) <> 10
     OR public.player_trophies(120, 4321, 9) <> 1445 THEN
    RAISE EXCEPTION 'player_trophies does not match the client''s calculateTrophies fixture';
  END IF;

  -- Three players far above everyone the earlier blocks created: X and Y
  -- tied, Z one win behind.
  INSERT INTO auth.users(id) VALUES (v_x), (v_y), (v_z), (v_none) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username, wins, experience, best_win_streak) VALUES
    (v_x, 'RankX', 5000, 0, 0),
    (v_y, 'RankY', 5000, 0, 0),
    (v_z, 'RankZ', 4999, 0, 0)
  ON CONFLICT (user_id) DO UPDATE SET
    username = EXCLUDED.username, wins = EXCLUDED.wins,
    experience = EXCLUDED.experience, best_win_streak = EXCLUDED.best_win_streak;

  -- The board comes out in trophy order, and each row's rank is the count
  -- get_my_rank makes: 1 + every player with strictly more trophies. Counted
  -- here with the owner's rights, because RLS limits a client's own read of
  -- players to its own row (the view and get_my_rank run as definer).
  SELECT count(*) INTO v_bad FROM (
    SELECT trophies, lag(trophies) OVER (ORDER BY pos) AS prev
    FROM (SELECT row_number() OVER () AS pos, trophies FROM public.leaderboard_trophies) s
  ) o WHERE prev IS NOT NULL AND trophies > prev;
  IF v_bad <> 0 THEN RAISE EXCEPTION 'leaderboard_trophies is not in trophy order (% rows out of place)', v_bad; END IF;

  SELECT count(*) INTO v_bad FROM public.leaderboard_trophies b
  WHERE b.rank <> 1 + (SELECT count(*) FROM public.players o
                       WHERE public.player_trophies(o.wins, o.experience, o.best_win_streak) > b.trophies);
  IF v_bad <> 0 THEN RAISE EXCEPTION 'leaderboard_trophies ranks % row(s) differently from get_my_rank''s count', v_bad; END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';

  -- Ties share a place: X and Y are both #1, so Z is #3, not #2.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_x::text, 'role', 'authenticated')::text, true);
  SELECT r.rank, r.trophies INTO v_rank, v_trophies FROM public.get_my_rank() r;
  IF v_rank <> 1 OR v_trophies <> 40010 THEN
    RAISE EXCEPTION 'get_my_rank for the top player: rank %, trophies % (expected 1, 40010)', v_rank, v_trophies;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_y::text, 'role', 'authenticated')::text, true);
  SELECT r.rank INTO v_rank FROM public.get_my_rank() r;
  IF v_rank <> 1 THEN RAISE EXCEPTION 'a tie for first did not share rank 1 (got %)', v_rank; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_z::text, 'role', 'authenticated')::text, true);
  SELECT r.rank INTO v_rank FROM public.get_my_rank() r;
  IF v_rank <> 3 THEN RAISE EXCEPTION 'get_my_rank is not 1 + players with strictly more trophies (got %, expected 3)', v_rank; END IF;

  -- The board, read as Z: the top three with their shared and skipped
  -- places, and only Z's row marked as the caller's.
  SELECT string_agg(s.username || ':' || s.rank || ':' || s.is_me, ',' ORDER BY s.pos) INTO v_top
    FROM (SELECT row_number() OVER () AS pos, * FROM public.leaderboard_trophies) s WHERE s.pos <= 3;
  IF v_top <> 'RankX:1:false,RankY:1:false,RankZ:3:true' THEN
    RAISE EXCEPTION 'the top of the board read as RankZ is % (expected RankX:1:false,RankY:1:false,RankZ:3:true)', v_top;
  END IF;
  SELECT count(*) INTO v_n FROM public.leaderboard_trophies WHERE is_me;
  IF v_n <> 1 THEN RAISE EXCEPTION 'leaderboard_trophies marks % rows as the caller''s (expected 1)', v_n; END IF;

  -- No players row yet: no rank row, rather than a made-up one.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_none::text, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_n FROM public.get_my_rank();
  IF v_n <> 0 THEN RAISE EXCEPTION 'get_my_rank invented a rank for a player with no players row'; END IF;
  SELECT count(*) INTO v_n FROM public.leaderboard_trophies WHERE is_me;
  IF v_n <> 0 THEN RAISE EXCEPTION 'leaderboard_trophies marks a row as belonging to a player who has none'; END IF;
  RESET ROLE;

  RAISE NOTICE 'trophy and rank behavioural assertions passed';
END $$;
SQL

# ---------------------------------------------------------------------------
# 20261024000000_board_trophies_index.sql
# ---------------------------------------------------------------------------
echo "==> Asserting the trophy board reads an indexed column that is the formula (same answers, no full scan)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_null UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
  v_neg  UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
  v_edge UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3';
  v_big  UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4';
  v_bad INTEGER;
  v_n INTEGER;
  v_rank BIGINT;
  v_plan TEXT;
  v_ok BOOLEAN := FALSE;
  v_def TEXT;
  v_sql TEXT;
  r RECORD;
BEGIN
  -- Rows at the formula's edges, beside every row the earlier blocks made:
  -- nothing recorded, negative experience, a level boundary, a large save.
  INSERT INTO auth.users(id) VALUES (v_null), (v_neg), (v_edge), (v_big) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username, wins, experience, best_win_streak) VALUES
    (v_null, 'EdgeNull', NULL, NULL, NULL),
    (v_neg, 'EdgeNeg', 5, -50, 1),
    (v_edge, 'EdgeLevel', 10, 100, 0),
    (v_big, 'EdgeBig', 120, 4321, 9)
  ON CONFLICT (user_id) DO UPDATE SET
    username = EXCLUDED.username, wins = EXCLUDED.wins,
    experience = EXCLUDED.experience, best_win_streak = EXCLUDED.best_win_streak;

  -- The column is the pinned formula on every row, and stays it through a write.
  SELECT count(*) INTO v_bad FROM public.players
   WHERE board_trophies IS DISTINCT FROM public.player_trophies(wins, experience, best_win_streak);
  IF v_bad <> 0 THEN RAISE EXCEPTION 'board_trophies differs from player_trophies() on % row(s)', v_bad; END IF;
  UPDATE public.players SET wins = 11 WHERE user_id = v_edge;
  SELECT count(*) INTO v_bad FROM public.players WHERE user_id = v_edge AND board_trophies <> 108;
  IF v_bad <> 0 THEN RAISE EXCEPTION 'board_trophies did not follow a write to wins'; END IF;

  -- Nothing can write it: Postgres computes it.
  BEGIN
    UPDATE public.players SET board_trophies = 999999 WHERE user_id = v_edge;
  EXCEPTION WHEN generated_always THEN v_ok := TRUE;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'board_trophies accepted a direct write'; END IF;

  -- Neither read evaluates the formula per row any more: that is what made
  -- them full scans.
  IF position('player_trophies' IN pg_get_viewdef('public.leaderboard_trophies'::regclass)) > 0 THEN
    RAISE EXCEPTION 'leaderboard_trophies still computes player_trophies() per row';
  END IF;
  IF position('player_trophies' IN pg_get_functiondef('public.get_my_rank()'::regprocedure)) > 0
     OR position('board_trophies' IN pg_get_functiondef('public.get_my_rank()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'get_my_rank does not count on board_trophies';
  END IF;

  -- And both use the index. Sequential scans are priced out first, because a
  -- table this small is cheapest read whole: a plan that still cannot use the
  -- index (an expression in place of the column, an index on something else)
  -- falls back to one regardless, and this sees it.
  PERFORM set_config('enable_seqscan', 'off', true);
  -- The view is a security-invoker wrapper over a security-definer function,
  -- which the planner will not inline. Explain the function body itself:
  -- that is the statement that has to use the trophy index.
  v_def := pg_get_functiondef('public.leaderboard_trophies_rows()'::regprocedure);
  v_sql := (regexp_match(
    replace(v_def, chr(10), ' '),
    '[$]function[$](.*)[$]function[$]'
  ))[1];
  EXECUTE 'EXPLAIN (FORMAT JSON) ' || v_sql INTO v_plan;
  IF position('players_board_trophies_idx' IN v_plan) = 0 THEN
    RAISE EXCEPTION 'the board does not read players_board_trophies_idx: %', v_plan;
  END IF;
  -- The top 100 come off the index in order: only the ties are sorted
  -- (Incremental Sort), never every player.
  IF v_plan ~ '"Node Type": "Sort"' THEN
    RAISE EXCEPTION 'the board sorts the whole table: %', v_plan;
  END IF;
  -- get_my_rank's count, as its body runs it.
  EXECUTE 'EXPLAIN (FORMAT JSON) SELECT count(*) FROM public.players o WHERE o.board_trophies > 100' INTO v_plan;
  IF position('players_board_trophies_idx' IN v_plan) = 0 THEN
    RAISE EXCEPTION 'the rank count does not read players_board_trophies_idx: %', v_plan;
  END IF;
  PERFORM set_config('enable_seqscan', 'on', true);

  -- The same answers as the formula, for every player: get_my_rank is 1 +
  -- the players with strictly more player_trophies(), and the board ranks
  -- each row the same way (the trophies block above checks the board too).
  EXECUTE 'SET LOCAL ROLE authenticated';
  FOR r IN SELECT p.user_id,
                  1 + (SELECT count(*) FROM public.players o
                        WHERE public.player_trophies(o.wins, o.experience, o.best_win_streak)
                            > public.player_trophies(p.wins, p.experience, p.best_win_streak)) AS want
             FROM public.players p
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', r.user_id::text, 'role', 'authenticated')::text, true);
    SELECT g.rank INTO v_rank FROM public.get_my_rank() g;
    IF v_rank IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'get_my_rank for % is %, the formula says %', r.user_id, v_rank, r.want;
    END IF;
  END LOOP;
  RESET ROLE;
  SELECT count(*) INTO v_n FROM public.players;

  RAISE NOTICE 'board_trophies assertions passed (% players ranked identically)', v_n;
END $$;
SQL

# ---------------------------------------------------------------------------
# 20261023000100_one_starter_per_account.sql
# ---------------------------------------------------------------------------
echo "==> Asserting one Starter Gem Pack per account: open checkouts and fulfilment"
"${PSQL[@]}" <<'SQL'
-- A buyer with two starter checkouts open could pay both: the checkout guard
-- only sees fulfilled rows. checkout_holds keeps one open session per account,
-- and fulfill_gem_purchase refuses (PT409) a second starter so the webhook
-- refunds it. These execute every branch the edge functions rely on, as the
-- role that would call it.
DO $$
DECLARE
  v_buyer  UUID := '5ca1ab1e-0000-4000-8000-000000000001';
  v_other  UUID := '5ca1ab1e-0000-4000-8000-000000000002';
  v_out    TEXT;
  v_gems   INTEGER;
  v_rows   INTEGER;
  v_hold   RECORD;
  v_raised BOOLEAN;
  fn       TEXT;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_buyer), (v_other) ON CONFLICT DO NOTHING;

  -- (1) Server-only: no client role may execute the hold or refund functions,
  --     nor touch the table (RLS is on with no policy, and nothing is granted).
  FOR fn IN SELECT unnest(ARRAY['get_checkout_hold','claim_checkout_hold','record_refunded_duplicate','one_per_account_bundle'])
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn
        AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    ) THEN RAISE EXCEPTION 'a client role can EXECUTE %', fn; END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_name = 'checkout_holds' AND grantee IN ('anon','authenticated')
  ) THEN RAISE EXCEPTION 'anon/authenticated hold a privilege on checkout_holds'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.checkout_holds'::regclass) THEN
    RAISE EXCEPTION 'checkout_holds has RLS off';
  END IF;
  -- ...and executing as one is refused, not just absent from the grant table.
  v_raised := FALSE;
  BEGIN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM claim_checkout_hold(v_buyer, 'starter_bundle', 'cs_forged', 'https://evil.test', NOW() + interval '1 day');
  EXCEPTION WHEN insufficient_privilege THEN
    v_raised := TRUE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF NOT v_raised THEN RAISE EXCEPTION 'an authenticated caller could claim a checkout hold'; END IF;

  -- (2) The first open checkout is the account's; a second is told about it.
  SELECT * INTO v_hold FROM claim_checkout_hold(v_buyer, 'starter_bundle', 'cs_hold_1', 'https://checkout.stripe.com/c/1', NOW() + interval '31 minutes');
  IF NOT v_hold.claimed OR v_hold.stripe_session_id <> 'cs_hold_1' THEN
    RAISE EXCEPTION 'the first starter checkout was not recorded (%)', row_to_json(v_hold);
  END IF;
  SELECT * INTO v_hold FROM claim_checkout_hold(v_buyer, 'starter_bundle', 'cs_hold_2', 'https://checkout.stripe.com/c/2', NOW() + interval '31 minutes');
  IF v_hold.claimed OR v_hold.stripe_session_id <> 'cs_hold_1' OR v_hold.checkout_url <> 'https://checkout.stripe.com/c/1' THEN
    RAISE EXCEPTION 'a second open starter checkout replaced the first (%)', row_to_json(v_hold);
  END IF;
  SELECT * INTO v_hold FROM get_checkout_hold(v_buyer, 'starter_bundle');
  IF v_hold.stripe_session_id IS DISTINCT FROM 'cs_hold_1' THEN
    RAISE EXCEPTION 'get_checkout_hold did not return the open checkout (%)', row_to_json(v_hold);
  END IF;
  -- Another account's checkout is its own.
  SELECT * INTO v_hold FROM claim_checkout_hold(v_other, 'starter_bundle', 'cs_hold_other', 'https://checkout.stripe.com/c/o', NOW() + interval '31 minutes');
  IF NOT v_hold.claimed THEN RAISE EXCEPTION 'one account''s hold blocked another account'; END IF;

  -- (3) It gives way only to the session the caller confirmed finished, or
  --     once it has expired.
  SELECT * INTO v_hold FROM claim_checkout_hold(v_buyer, 'starter_bundle', 'cs_hold_3', 'https://checkout.stripe.com/c/3', NOW() + interval '31 minutes', 'cs_not_the_hold');
  IF v_hold.claimed THEN RAISE EXCEPTION 'p_replaces naming another session displaced the hold'; END IF;
  SELECT * INTO v_hold FROM claim_checkout_hold(v_buyer, 'starter_bundle', 'cs_hold_3', 'https://checkout.stripe.com/c/3', NOW() + interval '31 minutes', 'cs_hold_1');
  IF NOT v_hold.claimed OR v_hold.stripe_session_id <> 'cs_hold_3' THEN
    RAISE EXCEPTION 'a finished session could not be replaced (%)', row_to_json(v_hold);
  END IF;
  UPDATE checkout_holds SET expires_at = NOW() - interval '1 minute' WHERE user_id = v_buyer;
  SELECT count(*) INTO v_rows FROM get_checkout_hold(v_buyer, 'starter_bundle');
  IF v_rows <> 0 THEN RAISE EXCEPTION 'get_checkout_hold returned an expired checkout'; END IF;
  SELECT * INTO v_hold FROM claim_checkout_hold(v_buyer, 'starter_bundle', 'cs_hold_4', 'https://checkout.stripe.com/c/4', NOW() + interval '31 minutes');
  IF NOT v_hold.claimed THEN RAISE EXCEPTION 'an expired hold was not replaced'; END IF;
  -- Holds are only for one-per-account bundles.
  v_raised := FALSE;
  BEGIN
    PERFORM claim_checkout_hold(v_buyer, 'gems_small', 'cs_hold_small', 'https://checkout.stripe.com/c/s', NOW() + interval '1 hour');
  EXCEPTION WHEN OTHERS THEN v_raised := TRUE;
  END;
  IF NOT v_raised THEN RAISE EXCEPTION 'claim_checkout_hold accepted an ordinary bundle'; END IF;

  -- (4) Fulfilment: the first starter credits, a second paid one is refused
  --     with PT409 and credits nothing, and a replay of the first is harmless.
  SELECT fulfill_gem_purchase(v_buyer, 'starter_bundle', 300, 'cs_dup_first', 499, 'pi_dup_first') INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'the first starter was not credited (%)', v_out; END IF;
  v_raised := FALSE;
  BEGIN
    PERFORM fulfill_gem_purchase(v_buyer, 'starter_bundle', 300, 'cs_dup_second', 499, 'pi_dup_second');
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    v_raised := TRUE;
  END;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_buyer;
  IF NOT v_raised THEN RAISE EXCEPTION 'a second paid starter was not refused with PT409'; END IF;
  IF v_gems <> 300 THEN RAISE EXCEPTION 'a second starter changed the balance (gems=%)', v_gems; END IF;
  IF EXISTS (SELECT 1 FROM purchases WHERE stripe_session_id = 'cs_dup_second') THEN
    RAISE EXCEPTION 'the refused starter left a purchases row behind';
  END IF;
  SELECT fulfill_gem_purchase(v_buyer, 'starter_bundle', 300, 'cs_dup_first', 499, 'pi_dup_first') INTO v_out;
  IF v_out <> 'duplicate' THEN RAISE EXCEPTION 'a replay of the credited starter was not a duplicate (%)', v_out; END IF;

  -- (5) The refund is recorded once, credits nothing, and leaves the rest of
  --     the money path alone: replays say duplicate, Stripe's charge.refunded
  --     for it finds nothing to reverse, and it can never be restored.
  SELECT record_refunded_duplicate(v_buyer, 'starter_bundle', 300, 'cs_dup_second', 499, 'pi_dup_second') INTO v_out;
  IF v_out <> 'recorded' THEN RAISE EXCEPTION 'the refunded duplicate was not recorded (%)', v_out; END IF;
  SELECT record_refunded_duplicate(v_buyer, 'starter_bundle', 300, 'cs_dup_second', 499, 'pi_dup_second') INTO v_out;
  IF v_out <> 'duplicate' THEN RAISE EXCEPTION 'recording the refund twice wrote twice (%)', v_out; END IF;
  SELECT fulfill_gem_purchase(v_buyer, 'starter_bundle', 300, 'cs_dup_second', 499, 'pi_dup_second') INTO v_out;
  IF v_out <> 'duplicate' THEN RAISE EXCEPTION 'a replay of the refunded starter was not a duplicate (%)', v_out; END IF;
  SELECT reverse_gem_purchase('pi_dup_second', 'refunded') INTO v_out;
  IF v_out <> 'already_reversed' THEN RAISE EXCEPTION 'the duplicate''s own refund event reversed something (%)', v_out; END IF;
  SELECT restore_gem_purchase('pi_dup_second') INTO v_out;
  IF v_out <> 'not_reversed' THEN RAISE EXCEPTION 'a refunded duplicate was restorable (%)', v_out; END IF;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_buyer;
  IF v_gems <> 300 THEN RAISE EXCEPTION 'recording the duplicate moved gems (gems=%)', v_gems; END IF;
  -- The buyer can read that row (the purchase screen explains the refund).
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_rows FROM public.purchases WHERE stripe_session_id = 'cs_dup_second' AND status = 'refunded_duplicate';
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_rows <> 1 THEN RAISE EXCEPTION 'the buyer cannot read their refunded duplicate (saw %)', v_rows; END IF;

  -- (6) What holds the one, as checkoutGuards.js counts it: a disputed
  --     starter still does (a won dispute restores it), a refunded one frees it.
  UPDATE purchases SET status = 'disputed' WHERE stripe_session_id = 'cs_dup_first';
  v_raised := FALSE;
  BEGIN
    PERFORM fulfill_gem_purchase(v_buyer, 'starter_bundle', 300, 'cs_dup_third', 499, 'pi_dup_third');
  EXCEPTION WHEN SQLSTATE 'PT409' THEN v_raised := TRUE;
  END;
  IF NOT v_raised THEN RAISE EXCEPTION 'a starter bought during a dispute was credited'; END IF;
  UPDATE purchases SET status = 'refunded' WHERE stripe_session_id = 'cs_dup_first';
  SELECT fulfill_gem_purchase(v_buyer, 'starter_bundle', 300, 'cs_dup_fourth', 499, 'pi_dup_fourth') INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'a starter after a refunded one was refused (%)', v_out; END IF;

  -- (7) Ordinary bundles are never limited.
  SELECT fulfill_gem_purchase(v_other, 'gems_small', 50, 'cs_small_1', 99, 'pi_small_1') INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'an ordinary bundle was refused (%)', v_out; END IF;
  SELECT fulfill_gem_purchase(v_other, 'gems_small', 50, 'cs_small_2', 99, 'pi_small_2') INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'a second ordinary bundle was refused (%)', v_out; END IF;

  RAISE NOTICE 'one-starter-per-account assertions passed';
END $$;
SQL

echo "==> Asserting two overlapping starter fulfilments cannot both credit"
# The case the advisory lock exists for, run as it happens: two webhook
# deliveries for two paid starter sessions of one account, in flight at once.
# A credits and holds its transaction open; B starts meanwhile. Without the
# lock B cannot see A's uncommitted row and credits a second starter (verified:
# 600 gems, two 'completed' rows); with it B waits for A and is refused.
CONC_USER='c0ffee00-0000-4000-8000-000000000001'
"${PSQL[@]}" -c "INSERT INTO auth.users(id) VALUES ('$CONC_USER') ON CONFLICT DO NOTHING;"
"${PSQL[@]}" -c "BEGIN; SELECT fulfill_gem_purchase('$CONC_USER', 'starter_bundle', 300, 'cs_conc_a', 499, 'pi_conc_a'); SELECT pg_sleep(3); COMMIT;" >/dev/null &
CONC_A=$!
sleep 1
CONC_B_OUT=$(psql "$DB" -q -t -A -c "SELECT fulfill_gem_purchase('$CONC_USER', 'starter_bundle', 300, 'cs_conc_b', 499, 'pi_conc_b');" 2>&1 || true)
wait "$CONC_A"
CONC_GEMS=$(psql "$DB" -q -t -A -c "SELECT gems FROM user_gems WHERE user_id = '$CONC_USER';")
if [ "$CONC_GEMS" != "300" ] || ! grep -q one_per_account_already_held <<<"$CONC_B_OUT"; then
  echo "    FAIL overlapping starter fulfilments: gems=$CONC_GEMS, second said: $CONC_B_OUT"
  exit 1
fi
echo "    ok   the second waited for the first and was refused"

echo "==> Asserting house titles: own row, allowlist, rate limit, no anon, no direct write"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a     UUID := 'a11a11a1-1111-4111-8111-111111111111';
  v_b     UUID := 'b22b22b2-2222-4222-8222-222222222222';
  v_title TEXT;
  v_other TEXT;
  i       INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username) VALUES
    (v_a, 'TitleBear'), (v_b, 'OtherBear')
  ON CONFLICT DO NOTHING;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_house_title' AND p.prosecdef
      AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
  ) THEN
    RAISE EXCEPTION 'set_house_title is not SECURITY DEFINER with a pinned search_path';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_house_title'
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'anon can EXECUTE set_house_title';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_house_title'
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'authenticated cannot EXECUTE set_house_title';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  BEGIN
    UPDATE public.players SET house_title = 'lucky' WHERE user_id = v_a;
    RAISE EXCEPTION 'authenticated updated house_title directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  SELECT set_house_title('lucky') INTO v_title;
  IF v_title <> 'lucky' THEN RAISE EXCEPTION 'a known title was not stored (%)', v_title; END IF;

  BEGIN
    PERFORM set_house_title('not-a-title');
    RAISE EXCEPTION 'an unknown title was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  SELECT house_title INTO v_title FROM public.players WHERE user_id = v_a;
  IF v_title <> 'lucky' THEN RAISE EXCEPTION 'a refused title changed the row to %', v_title; END IF;

  SELECT set_house_title('') INTO v_title;
  IF v_title IS NOT NULL THEN RAISE EXCEPTION 'clearing the title returned %', v_title; END IF;
  SELECT house_title INTO v_title FROM public.players WHERE user_id = v_a;
  IF v_title IS NOT NULL THEN RAISE EXCEPTION 'the title was not cleared (%)', v_title; END IF;

  -- Two calls so far (set, clear). Eight more fill the window of ten.
  FOR i IN 1..8 LOOP
    PERFORM set_house_title('counsel');
  END LOOP;
  BEGIN
    PERFORM set_house_title('closing');
    RAISE EXCEPTION 'the 11th wear in a minute was allowed';
  EXCEPTION WHEN SQLSTATE 'PT429' THEN NULL;
  END;
  SELECT house_title INTO v_title FROM public.players WHERE user_id = v_a;
  IF v_title <> 'counsel' THEN RAISE EXCEPTION 'a limited wear changed the title to %', v_title; END IF;

  SELECT house_title INTO v_other FROM public.players WHERE user_id = v_b;
  IF v_other IS NOT NULL THEN RAISE EXCEPTION 'another account''s title was written (%)', v_other; END IF;

  RESET ROLE;
  RAISE NOTICE 'house title assertions passed';
END $$;
SQL

echo "==> Asserting platform flags, the staff desk, and account export/deletion"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_staff  UUID := 'd1d1d1d1-d1d1-41d1-81d1-d1d1d1d1d1d1';
  v_guest  UUID := 'e2e2e2e2-e2e2-42e2-82e2-e2e2e2e2e2e2';
  v_leaver UUID := 'f3f3f3f3-f3f3-43f3-83f3-f3f3f3f3f3f3';
  v_rows   INTEGER;
  v_raised BOOLEAN;
  v_json   JSONB;
  v_uid    UUID;
  v_on     BOOLEAN;
BEGIN
  INSERT INTO auth.users (id, email) VALUES
    (v_staff, 'staff@example.com'),
    (v_guest, 'guest@example.com'),
    (v_leaver, 'leaver@example.com')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username) VALUES
    (v_leaver, 'Leaver')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.admins (user_id) VALUES (v_staff) ON CONFLICT DO NOTHING;
  INSERT INTO public.purchases (user_id, bundle_id, gems_granted, stripe_session_id, amount_paid, status) VALUES
    (v_leaver, 'gems_small', 50, 'cs_platform_leaver', 99, 'completed'),
    (v_staff, 'gems_mega', 3000, 'cs_platform_staff', 4999, 'completed');

  -- Flags: anon may read the seeded rows, and may not write one.
  EXECUTE 'SET LOCAL ROLE anon';
  SELECT count(*) INTO v_rows FROM public.feature_flags;
  RESET ROLE;
  IF v_rows < 3 THEN
    RAISE EXCEPTION 'anon could not read feature flags (saw %)', v_rows;
  END IF;
  SELECT enabled INTO v_on FROM public.feature_flags WHERE key = 'public_landing';
  IF v_on IS NOT TRUE THEN RAISE EXCEPTION 'public_landing was not seeded on'; END IF;

  v_raised := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    INSERT INTO public.feature_flags (key, enabled) VALUES ('forged_flag', true);
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  RESET ROLE;
  IF NOT v_raised THEN RAISE EXCEPTION 'a signed-in player could write a feature flag'; END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.feature_flags (key, enabled) VALUES ('Bad Key', true);
  EXCEPTION WHEN check_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN RAISE EXCEPTION 'a flag key with a space was accepted'; END IF;

  -- Staff rows are visible only to the person they name.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_guest::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_rows FROM public.admins;
  RESET ROLE;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'a non-admin could see staff rows (%)', v_rows; END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_staff::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_rows FROM public.admins;
  RESET ROLE;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'staff could not see their own row (%)', v_rows; END IF;

  -- Anon cannot execute the staff or account functions.
  v_raised := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.admin_growth_stats();
  EXCEPTION WHEN insufficient_privilege THEN
    v_raised := TRUE;
  END;
  RESET ROLE;
  IF NOT v_raised THEN RAISE EXCEPTION 'anon could call admin_growth_stats'; END IF;

  v_raised := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.delete_my_account();
  EXCEPTION WHEN insufficient_privilege THEN
    v_raised := TRUE;
  END;
  RESET ROLE;
  IF NOT v_raised THEN RAISE EXCEPTION 'anon could call delete_my_account'; END IF;

  -- A signed-in non-admin is refused. A match they play still counts.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_guest::text, 'role', 'authenticated')::text, true);
  v_raised := FALSE;
  BEGIN
    PERFORM public.admin_growth_stats();
  EXCEPTION WHEN SQLSTATE 'PT403' THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN RAISE EXCEPTION 'a non-admin read the staff counts'; END IF;
  PERFORM public.log_played_match(true);
  PERFORM public.log_played_match(false);
  PERFORM public.touch_player_activity();

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_staff::text, 'role', 'authenticated')::text, true);
  SELECT public.admin_growth_stats() INTO v_json;
  IF (v_json->>'signups')::int < 3 THEN
    RAISE EXCEPTION 'signups were not counted (%)', v_json;
  END IF;
  IF (v_json->>'dau')::int < 1 OR (v_json->>'matches')::int < 2 OR (v_json->>'matches_today')::int < 2 THEN
    RAISE EXCEPTION 'activity was not counted (%)', v_json;
  END IF;
  IF v_json::text LIKE '%guest@example.com%' OR v_json::text LIKE '%' || v_guest::text || '%' THEN
    RAISE EXCEPTION 'the staff counts named a player (%)', v_json;
  END IF;

  -- Export is the caller's own rows, without the processor reference.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_leaver::text, 'role', 'authenticated')::text, true);
  SELECT public.export_my_data() INTO v_json;
  IF v_json->>'email' IS DISTINCT FROM 'leaver@example.com' THEN
    RAISE EXCEPTION 'export email was %', v_json->>'email';
  END IF;
  IF v_json->'player'->>'username' IS DISTINCT FROM 'Leaver' THEN
    RAISE EXCEPTION 'export missed the profile (%)', v_json->'player';
  END IF;
  IF jsonb_array_length(v_json->'purchases') <> 1
     OR v_json->'purchases'->0->>'bundle_id' <> 'gems_small' THEN
    RAISE EXCEPTION 'export did not keep to the caller''s purchases (%)', v_json->'purchases';
  END IF;
  IF v_json::text LIKE '%cs_platform%' OR v_json::text LIKE '%gems_mega%' THEN
    RAISE EXCEPTION 'export leaked a processor id or someone else''s bundle (%)', v_json;
  END IF;

  PERFORM public.delete_my_account();
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_leaver) THEN
    RAISE EXCEPTION 'the account was not deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM public.players WHERE user_id = v_leaver) THEN
    RAISE EXCEPTION 'the profile survived the account';
  END IF;
  SELECT user_id INTO v_uid FROM public.purchases WHERE stripe_session_id = 'cs_platform_leaver';
  IF v_uid IS NOT NULL THEN RAISE EXCEPTION 'the purchase kept the deleted account'; END IF;
  SELECT user_id INTO v_uid FROM public.purchases WHERE stripe_session_id = 'cs_platform_staff';
  IF v_uid IS DISTINCT FROM v_staff THEN RAISE EXCEPTION 'someone else''s purchase was touched'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_staff) THEN
    RAISE EXCEPTION 'delete removed a different account';
  END IF;

  RAISE NOTICE 'platform assertions passed';
END $$;
SQL

echo "==> Asserting the social ladder (rating is server-side, clients cannot write it)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'a11ce000-0000-4000-8000-00000000000a';
  v_b UUID := 'b0b00000-0000-4000-8000-00000000000b';
  v_json JSONB;
  v_code TEXT;
  v_match UUID;
  v_rating INTEGER;
  v_wins INTEGER;
  v_losses INTEGER;
  v_delta INTEGER;
  v_b_rating INTEGER;
  v_denied BOOLEAN;
  i INTEGER;
BEGIN
  IF public.ladder_season_id('2026-11-07 12:00:00+00') <> '2026-W45' THEN
    RAISE EXCEPTION 'ladder_season_id drifted from ISO week: %', public.ladder_season_id('2026-11-07 12:00:00+00');
  END IF;
  IF public.ladder_season_id('2026-01-01 00:00:00+00') <> '2026-W01' THEN
    RAISE EXCEPTION '2026-01-01 is not 2026-W01';
  END IF;
  IF public.ladder_season_id('2021-01-01 00:00:00+00') <> '2020-W53' THEN
    RAISE EXCEPTION '2021-01-01 is not 2020-W53';
  END IF;
  IF public.ladder_tier(1049) <> 'Warming Up' OR public.ladder_tier(1050) <> 'Getting Handsy'
     OR public.ladder_tier(1999) <> 'Last Call' OR public.ladder_tier(2000) <> 'All Night' THEN
    RAISE EXCEPTION 'ladder tiers drifted';
  END IF;
  IF public.ladder_soft(1400) <> 1200 OR public.ladder_soft(900) <> 950 THEN
    RAISE EXCEPTION 'soft reset drifted: 1400->%, 900->%', public.ladder_soft(1400), public.ladder_soft(900);
  END IF;
  IF public.ladder_delta(1000, 1000, true) <> 12
     OR public.ladder_delta(1000, 1000, false) <> -12
     OR public.ladder_delta(1000, 1400, true) <> 22
     OR public.ladder_delta(1400, 1000, true) <> 2 THEN
    RAISE EXCEPTION 'elo drifted: % % % %',
      public.ladder_delta(1000, 1000, true), public.ladder_delta(1000, 1000, false),
      public.ladder_delta(1000, 1400, true), public.ladder_delta(1400, 1000, true);
  END IF;

  INSERT INTO auth.users (id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username) VALUES (v_a, 'Ada'), (v_b, 'DreadBear')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  -- Clients cannot write the ladder tables, the way they cannot write players.
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.ladder_players SET rating = 2400 WHERE user_id = v_a;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated could UPDATE ladder_players';
  END IF;

  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.report_ladder_result('00000000-0000-4000-8000-000000000000', true, false);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN
    RAISE EXCEPTION 'anon could call report_ladder_result';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.my_social();
  EXECUTE 'RESET ROLE';
  UPDATE public.ladder_players SET rating = 1400, season_id = '1999-W01' WHERE user_id = v_a;
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.my_social();
  EXECUTE 'RESET ROLE';
  IF (v_json->>'rating')::int <> 1200 OR (v_json->>'week_wins')::int <> 0 THEN
    RAISE EXCEPTION 'season reset did not halve toward 1000: %', v_json;
  END IF;
  IF v_json->>'tier' <> 'Regular' THEN
    RAISE EXCEPTION 'tier after reset was %', v_json->>'tier';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'publish failed: %', v_json; END IF;
  v_code := v_json->>'code';
  IF v_code !~ '^[0-9a-f]{10}$' THEN RAISE EXCEPTION 'bad challenge code %', v_code; END IF;

  -- The public preview is a name, a tier and a rating. No deck, no user id.
  IF EXISTS (
    SELECT 1 FROM public.challenge_preview(v_code) p
    WHERE p.username <> 'DreadBear'
  ) THEN
    RAISE EXCEPTION 'preview did not show the saved name';
  END IF;
  IF to_jsonb((SELECT p FROM public.challenge_preview(v_code) p))::text LIKE '%user_id%'
     OR to_jsonb((SELECT p FROM public.challenge_preview(v_code) p))::text LIKE '%deck%' THEN
    RAISE EXCEPTION 'preview leaked a private column';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.open_challenge(v_code);
  IF v_json->>'reason' <> 'self' THEN RAISE EXCEPTION 'self challenge was not refused: %', v_json; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  -- Even ratings, so the attested win is the +12 the formula gives equals.
  UPDATE public.ladder_players SET rating = 1000 WHERE user_id IN (v_a, v_b);
  v_json := public.open_challenge(v_code);
  v_match := (v_json->>'match_id')::uuid;
  IF v_match IS NULL OR jsonb_typeof(v_json->'deck') <> 'array' THEN
    RAISE EXCEPTION 'challenge did not issue a ticket: %', v_json;
  END IF;
  v_json := public.report_ladder_result(v_match, true, false);
  IF v_json->>'reason' <> 'early' THEN RAISE EXCEPTION 'instant win was accepted: %', v_json; END IF;
  SELECT rating INTO v_rating FROM public.ladder_players WHERE user_id = v_a;
  IF v_rating <> 1000 THEN RAISE EXCEPTION 'early report moved the rating to %', v_rating; END IF;

  UPDATE public.ladder_matches SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_match;
  v_json := public.report_ladder_result(v_match, true, false);
  IF v_json->>'ok' <> 'true' OR (v_json->>'delta')::int <> 12 OR (v_json->>'won')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'equal-rating win was not +12: %', v_json;
  END IF;
  SELECT rating, wins INTO v_rating, v_wins FROM public.ladder_players WHERE user_id = v_a;
  SELECT rating INTO v_b_rating FROM public.ladder_players WHERE user_id = v_b;
  IF v_rating <> 1012 OR v_wins <> 1 OR v_b_rating <> 988 THEN
    RAISE EXCEPTION 'ratings after the win: A % (% wins), B %', v_rating, v_wins, v_b_rating;
  END IF;
  v_json := public.report_ladder_result(v_match, true, false);
  SELECT wins INTO v_wins FROM public.ladder_players WHERE user_id = v_a;
  IF v_wins <> 1 OR (v_json->>'delta')::int <> 12 THEN
    RAISE EXCEPTION 'a second report was applied again: wins %, body %', v_wins, v_json;
  END IF;

  -- p_forfeit cannot be combined with a win to skip the floor.
  v_json := public.open_challenge(v_code);
  v_match := (v_json->>'match_id')::uuid;
  v_json := public.report_ladder_result(v_match, true, true);
  SELECT wins, losses, rating INTO v_wins, v_losses, v_rating FROM public.ladder_players WHERE user_id = v_a;
  IF (v_json->>'won')::boolean IS TRUE OR v_wins <> 1 OR v_losses <> 1 THEN
    RAISE EXCEPTION 'forfeit-as-win landed: % wins % losses %', v_json, v_wins, v_losses;
  END IF;

  -- Someone else's ticket is invisible.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.report_ladder_result(v_match, true, false);
  IF v_json->>'reason' <> 'missing' THEN
    RAISE EXCEPTION 'B could report A''s ticket: %', v_json;
  END IF;

  -- A short deck is refused, and three copies are refused.
  BEGIN
    PERFORM public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9]::integer[], 'Nope');
    RAISE EXCEPTION 'a 9-card deck was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.publish_ghost(ARRAY[1,1,1,2,3,4,5,6,7,8]::integer[], 'Nope');
    RAISE EXCEPTION 'three copies were accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- Queue fights against the same ghost stop at 3 in a season. The two
  -- challenges above do not count toward that.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  FOR i IN 1..3 LOOP
    v_json := public.draw_ghost();
    v_match := (v_json->>'match_id')::uuid;
    IF v_match IS NULL THEN RAISE EXCEPTION 'draw % failed: %', i, v_json; END IF;
    UPDATE public.ladder_matches SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_match;
    PERFORM public.report_ladder_result(v_match, false, false);
  END LOOP;
  v_json := public.draw_ghost();
  IF v_json->>'reason' <> 'empty' THEN
    RAISE EXCEPTION 'a fourth queue fight was still offered: %', v_json;
  END IF;

  -- Daily gain cap, then the challenge-link cap (8 a day against one deck).
  -- Earlier tickets would trip the link cap and the rate limit before the
  -- gain cap has anything to refuse, so they are cleared here.
  DELETE FROM public.ladder_matches WHERE challenger_id = v_a OR ghost_id = v_a;
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  UPDATE public.ladder_players SET day_gain = 0, day_loss = 0, rating = 1000 WHERE user_id = v_a;
  UPDATE public.ladder_players SET rating = 1000, day_gain = 0, day_loss = 0 WHERE user_id = v_b;
  v_delta := 0;
  FOR i IN 1..8 LOOP
    v_json := public.open_challenge(v_code);
    IF v_json->>'match_id' IS NULL THEN RAISE EXCEPTION 'cap setup fight % failed: %', i, v_json; END IF;
    v_match := (v_json->>'match_id')::uuid;
    UPDATE public.ladder_matches SET created_at = pg_catalog.now() - INTERVAL '1 minute',
      challenger_rating = 1000, ghost_rating = 1000
    WHERE id = v_match;
    -- The snapshot ratings are what the delta uses. Keep them even.
    v_json := public.report_ladder_result(v_match, true, false);
    v_delta := (v_json->>'delta')::int;
  END LOOP;
  IF v_delta <> 0 THEN
    RAISE EXCEPTION 'the 8th even win still paid rating: %', v_delta;
  END IF;
  SELECT day_gain INTO v_rating FROM public.ladder_players WHERE user_id = v_a;
  IF v_rating <> 80 THEN
    RAISE EXCEPTION 'day gain did not stop at 80 (got %)', v_rating;
  END IF;
  v_json := public.open_challenge(v_code);
  IF v_json->>'reason' <> 'capped' THEN
    RAISE EXCEPTION 'a ninth challenge link in a day was allowed: %', v_json;
  END IF;

  -- Past 24 attested wins the ticket closes and neither book moves.
  DELETE FROM public.ladder_matches WHERE challenger_id = v_a OR ghost_id = v_a;
  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b);
  UPDATE public.ladder_players SET day_attested = 24 WHERE user_id = v_a;
  SELECT wins, rating INTO v_wins, v_rating FROM public.ladder_players WHERE user_id = v_a;
  SELECT rating INTO v_b_rating FROM public.ladder_players WHERE user_id = v_b;
  v_json := public.open_challenge(v_code);
  v_match := (v_json->>'match_id')::uuid;
  IF v_match IS NULL THEN RAISE EXCEPTION 'attested-cap setup failed: %', v_json; END IF;
  UPDATE public.ladder_matches
     SET created_at = pg_catalog.now() - INTERVAL '1 minute'
   WHERE id = v_match;
  v_json := public.report_ladder_result(v_match, true, false);
  IF (v_json->>'capped') IS DISTINCT FROM 'true' OR (v_json->>'delta')::int <> 0 THEN
    RAISE EXCEPTION 'a win past the daily attested cap still paid: %', v_json;
  END IF;
  IF (SELECT wins FROM public.ladder_players WHERE user_id = v_a) <> v_wins
     OR (SELECT rating FROM public.ladder_players WHERE user_id = v_a) <> v_rating
     OR (SELECT rating FROM public.ladder_players WHERE user_id = v_b) <> v_b_rating THEN
    RAISE EXCEPTION 'a capped win moved the book';
  END IF;

  RAISE NOTICE 'social ladder assertions passed';
END $$;
SQL

echo "==> Asserting the back room (follows, gangs, cup, ribbon, referral, slip)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'c0ffee00-0000-4000-8000-0000000000a1';
  v_b UUID := 'c0ffee00-0000-4000-8000-0000000000b2';
  v_json JSONB;
  v_code TEXT;
  v_ref TEXT;
  v_ribbon TEXT;
  v_denied BOOLEAN;
  v_id UUID;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username) VALUES (v_a, 'Ada'), (v_b, 'Bea')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  v_code := v_json->>'code';
  v_json := public.my_room();
  v_ref := v_json->>'referral_code';
  IF v_ref !~ '^[0-9a-f]{10}$' THEN RAISE EXCEPTION 'no referral code: %', v_json; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.follow_player(v_code);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'follow failed: %', v_json; END IF;
  v_json := public.follow_player(v_code);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'second follow failed: %', v_json; END IF;
  IF (SELECT count(*) FROM public.follows WHERE follower = v_a) <> 1 THEN
    RAISE EXCEPTION 'follow was not idempotent';
  END IF;
  -- Publish A so self-follow can be attempted with A's own code.
  PERFORM public.publish_ghost(ARRAY[1,1,2,3,4,5,6,7,8,9]::integer[], 'Saved deck');
  v_json := public.follow_player((SELECT code FROM public.ghost_decks WHERE user_id = v_a));
  IF v_json->>'reason' <> 'self' THEN RAISE EXCEPTION 'self follow was allowed: %', v_json; END IF;

  v_json := public.set_rival(v_code);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'rival failed: %', v_json; END IF;
  v_json := public.my_room();
  IF v_json->'rival'->>'username' <> 'Bea' THEN RAISE EXCEPTION 'rival name drifted: %', v_json; END IF;

  v_json := public.create_gang('Night Shift', 'hot');
  IF v_json->>'tag' <> 'HOT' THEN RAISE EXCEPTION 'gang tag was not uppercased: %', v_json; END IF;
  v_json := public.create_gang('Other', 'HOT');
  IF v_json->>'reason' <> 'in' THEN RAISE EXCEPTION 'second gang was allowed: %', v_json; END IF;

  -- Ribbon: a played week, then the season rolls.
  UPDATE public.ladder_players
  SET week_wins = 3, week_losses = 1, week_delta = 20, season_id = '1999-W01'
  WHERE user_id = v_a;
  PERFORM public.my_social();
  SELECT ribbon INTO v_ribbon FROM public.ladder_players WHERE user_id = v_a;
  IF v_ribbon <> 'Top stool' THEN RAISE EXCEPTION 'ribbon was %', v_ribbon; END IF;

  -- Taunt allowlist.
  v_json := public.set_greeting(9);
  IF v_json->>'reason' <> 'missing' THEN RAISE EXCEPTION 'bad taunt accepted: %', v_json; END IF;
  v_json := public.set_greeting(3);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'greeting failed: %', v_json; END IF;

  -- Referral: A has reported matches? The follow path did not fight. Publish and a real result.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.redeem_referral(v_ref);
  IF v_json->>'reason' <> 'play' THEN RAISE EXCEPTION 'referral paid before a fight: %', v_json; END IF;

  -- One reported loss so the "played" gate opens, then redeem.
  v_json := public.open_challenge(v_code);
  v_id := (v_json->>'match_id')::uuid;
  UPDATE public.ladder_matches SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_id;
  PERFORM public.report_ladder_result(v_id, false, false);
  v_json := public.redeem_referral(v_ref);
  IF v_json->>'ok' <> 'true' OR (v_json->>'bonus')::int <> 15 THEN
    RAISE EXCEPTION 'referral did not pay 15: %', v_json;
  END IF;
  v_json := public.redeem_referral(v_ref);
  IF v_json->>'reason' <> 'used' THEN RAISE EXCEPTION 'referral was reusable: %', v_json; END IF;

  -- Slip is public and has no deck.
  IF to_jsonb((SELECT s FROM public.slip_preview(v_id) s))::text LIKE '%deck%' THEN
    RAISE EXCEPTION 'slip leaked a deck';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.slip_preview(v_id) WHERE username = 'Ada' AND won IS FALSE) THEN
    RAISE EXCEPTION 'slip did not show the loss';
  END IF;

  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.follow_player(v_code);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'anon could follow'; END IF;

  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.follows SET follower = v_b WHERE follower = v_a;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'authenticated could rewrite follows'; END IF;

  -- Cup: both entered, A draws one, a fourth is impossible before three, and the cap holds at 3.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.enter_cup();
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.enter_cup();
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'cup entry failed: %', v_json; END IF;
  v_json := public.draw_cup();
  IF v_json->>'match_id' IS NULL THEN RAISE EXCEPTION 'cup draw failed: %', v_json; END IF;

  RAISE NOTICE 'back room assertions passed';
END $$;
SQL

echo "==> Asserting retention marks: own row, allowlist, one each, rate limit, no anon"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a    UUID := 'a71a71a7-1111-4111-8111-111111111171';
  v_b    UUID := 'b72b72b7-2222-4222-8222-222222222272';
  v_fresh BOOLEAN;
  v_rows INTEGER;
  i      INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'claim_retention_mark' AND p.prosecdef
      AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
  ) THEN
    RAISE EXCEPTION 'claim_retention_mark is not SECURITY DEFINER with a pinned search_path';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.retention_marks'::regclass) THEN
    RAISE EXCEPTION 'RLS is not enabled on retention_marks';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'claim_retention_mark'
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'anon can EXECUTE claim_retention_mark';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  BEGIN
    INSERT INTO public.retention_marks (user_id, mark) VALUES (v_a, 'plaque_10');
    RAISE EXCEPTION 'authenticated inserted a retention mark directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM claim_retention_mark('not-a-mark');
    RAISE EXCEPTION 'an unknown mark was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  BEGIN
    PERFORM claim_retention_mark('plaque_10');
    RAISE EXCEPTION 'an unearned plaque was stored';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;

  RESET ROLE;
  INSERT INTO public.players (user_id, level, total_damage_dealt)
  VALUES (v_a, 10, 0)
  ON CONFLICT (user_id) DO UPDATE SET level = 10, total_damage_dealt = 0;
  INSERT INTO public.reward_tickets (user_id, kind, created_at, redeemed_at, won, counted)
  VALUES
    (v_a, 'house', pg_catalog.now() - INTERVAL '2 minutes', pg_catalog.now(), true, true),
    (v_a, 'house', pg_catalog.now() - INTERVAL '3 minutes', pg_catalog.now(), true, true);
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  SELECT claim_retention_mark('plaque_10') INTO v_fresh;
  IF v_fresh IS NOT TRUE THEN RAISE EXCEPTION 'the first plaque mark was not fresh (%)', v_fresh; END IF;
  SELECT claim_retention_mark('plaque_10') INTO v_fresh;
  IF v_fresh IS NOT FALSE THEN RAISE EXCEPTION 'a repeat plaque mark was fresh'; END IF;

  -- Two calls so far. Eighteen more fill the window of twenty.
  FOR i IN 1..18 LOOP
    PERFORM claim_retention_mark('level_2');
  END LOOP;
  BEGIN
    PERFORM claim_retention_mark('level_3');
    RAISE EXCEPTION 'the 21st mark in a minute was allowed';
  EXCEPTION WHEN SQLSTATE 'PT429' THEN NULL;
  END;

  RESET ROLE;
  -- Count as the owner. The table has no client policy, so the role above
  -- cannot see the rows it just wrote through the function.
  SELECT count(*) INTO v_rows FROM public.retention_marks WHERE user_id = v_a AND mark = 'plaque_10';
  IF v_rows <> 1 THEN RAISE EXCEPTION 'plaque_10 was stored % times', v_rows; END IF;
  SELECT count(*) INTO v_rows FROM public.retention_marks WHERE user_id = v_a AND mark = 'level_3';
  IF v_rows <> 0 THEN RAISE EXCEPTION 'a rate-limited mark was stored'; END IF;
  SELECT count(*) INTO v_rows FROM public.retention_marks WHERE user_id = v_b;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'another account received % marks', v_rows; END IF;

  RAISE NOTICE 'retention mark assertions passed';
END $$;
SQL

echo "==> Pack economy: server rolls, storage cap, crawl price"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_buyer UUID := 'a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1';
  v_other UUID := 'b2b2b2b2-b2b2-42b2-82b2-b2b2b2b2b2b2';
  v_row   JSONB;
  v_gems  INTEGER;
  v_owned INTEGER;
  v_rares INTEGER;
  v_pity  INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_buyer), (v_other) ON CONFLICT DO NOTHING;
  INSERT INTO public.user_gems (user_id, gems) VALUES (v_buyer, 100)
  ON CONFLICT (user_id) DO UPDATE SET gems = 100;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'settle_pack_open'
      AND pg_get_function_identity_arguments(p.oid) LIKE '%integer%'
  ) THEN
    RAISE EXCEPTION 'settle_pack_open still accepts card ids';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'settle_pack_open'
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'anon can EXECUTE settle_pack_open';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  BEGIN
    PERFORM public.settle_pack_open('pack-nonce-bad', 'regular', ARRAY[1]);
    RAISE EXCEPTION 'client card ids were accepted';
  EXCEPTION WHEN undefined_function THEN NULL;
  END;

  v_row := public.settle_pack_open('pack-nonce-1', 'regular');
  IF jsonb_array_length(v_row->'card_ids') <> 5 THEN
    RAISE EXCEPTION 'a regular pack rolled % cards', v_row->'card_ids';
  END IF;
  v_row := public.settle_pack_open('pack-nonce-1', 'legendary');
  IF (v_row->>'replay')::boolean IS NOT TRUE OR jsonb_array_length(v_row->'card_ids') <> 5 THEN
    RAISE EXCEPTION 'replay changed the roll %', v_row;
  END IF;

  RESET ROLE;
  CREATE TEMP TABLE pack_cat_bak AS SELECT id, rarity FROM public.pack_catalog;
  CREATE TEMP TABLE pack_odds_bak AS SELECT rarity, weight FROM public.pack_odds;
  UPDATE public.pack_catalog SET rarity = 'common';
  UPDATE public.pack_catalog SET rarity = 'legendary' WHERE id = 'ma-1';
  UPDATE public.pack_odds SET weight = CASE WHEN rarity = 'legendary' THEN 100 ELSE 0 END;
  INSERT INTO public.card_seasons (id, name, theme, starts_at, ends_at, card_ids, pack_weight_boost)
  VALUES ('ma-shut', 'Shut', 'test', pg_catalog.now() + interval '10 days', pg_catalog.now() + interval '20 days', ARRAY['ma-1'], 1);
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('pack-nonce-shut', 'regular');
  IF v_row->'card_ids' ? 'ma-1' THEN
    RAISE EXCEPTION 'a closed season still dropped %', v_row->'card_ids';
  END IF;
  RESET ROLE;
  DELETE FROM public.card_seasons WHERE id = 'ma-shut';
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('pack-nonce-string', 'regular');
  IF NOT (v_row->'card_ids' ? 'ma-1') THEN
    RAISE EXCEPTION 'an open string-id card was not rolled: %', v_row->'card_ids';
  END IF;
  RESET ROLE;
  IF NOT EXISTS (
    SELECT 1 FROM public.pack_owned WHERE user_id = v_buyer AND card_id = 'ma-1'
  ) THEN
    RAISE EXCEPTION 'ma-1 was rolled but not stored';
  END IF;
  UPDATE public.pack_catalog c SET rarity = b.rarity FROM pack_cat_bak b WHERE c.id = b.id;
  UPDATE public.pack_odds o SET weight = b.weight FROM pack_odds_bak b WHERE o.rarity = b.rarity;
  DROP TABLE pack_cat_bak;
  DROP TABLE pack_odds_bak;

  DELETE FROM public.pack_owned WHERE user_id = v_buyer;
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_buyer, id FROM public.pack_catalog ORDER BY id LIMIT 36;
  UPDATE public.pack_wallet SET wins = 0 WHERE user_id = v_buyer;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.settle_pack_open('pack-nonce-cap', 'regular');
  RESET ROLE;
  SELECT count(*) INTO v_owned FROM public.pack_owned WHERE user_id = v_buyer;
  IF v_owned <> 36 THEN RAISE EXCEPTION 'storage cap let the binder grow to %', v_owned; END IF;

  UPDATE public.pack_odds SET weight = CASE WHEN rarity = 'common' THEN 100 ELSE 0 END;
  UPDATE public.pack_wallet SET pity = 9 WHERE user_id = v_buyer;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('pack-nonce-pity', 'regular');
  RESET ROLE;
  SELECT count(*) INTO v_rares FROM public.pack_catalog
  WHERE id = ANY (ARRAY(SELECT jsonb_array_elements_text(v_row->'card_ids')))
    AND rarity = 'rare';
  IF v_rares < 1 THEN RAISE EXCEPTION 'pity did not place a rare: %', v_row; END IF;
  SELECT pity INTO v_pity FROM public.pack_wallet WHERE user_id = v_buyer;
  IF v_pity <> 0 THEN RAISE EXCEPTION 'pity did not reset: %', v_pity; END IF;
  UPDATE public.pack_odds SET weight = CASE rarity
    WHEN 'legendary' THEN 1 WHEN 'epic' THEN 5 WHEN 'rare' THEN 15
    WHEN 'uncommon' THEN 30 ELSE 49 END;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.buy_convenience('conv-no-walk', 'crawl_skip');
    RAISE EXCEPTION 'a skip with no walk was charged';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;
  v_row := public.buy_convenience('conv-nonce-1', 'instant_open');
  IF (v_row->>'charged')::int <> 80 OR (v_row->>'balance')::int <> 20 THEN
    RAISE EXCEPTION 'instant open priced %', v_row;
  END IF;
  v_row := public.buy_convenience('conv-nonce-1', 'instant_open');
  IF (v_row->>'replay')::boolean IS NOT TRUE OR (v_row->>'charged')::int <> 0 THEN
    RAISE EXCEPTION 'shortcut replay charged again %', v_row;
  END IF;
  BEGIN
    PERFORM public.buy_convenience('conv-nonce-2', 'instant_open');
    RAISE EXCEPTION 'instant open was sold twice';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;

  RESET ROLE;
  UPDATE public.pack_wallet
     SET crawl_gate_until = pg_catalog.now() + interval '2 hours'
   WHERE user_id = v_buyer;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.buy_convenience('conv-nonce-crawl', 'crawl_skip');
  IF (v_row->>'charged')::int <> 2 THEN
    RAISE EXCEPTION 'a two-hour walk cost %', v_row;
  END IF;
  BEGIN
    PERFORM public.buy_convenience('conv-nonce-3', 'cash_out');
    RAISE EXCEPTION 'a cash-out sku was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  RESET ROLE;
  SELECT gems INTO v_gems FROM public.user_gems WHERE user_id = v_buyer;
  IF v_gems <> 18 THEN RAISE EXCEPTION 'gems should be 100-80-2, got %', v_gems; END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_gems' AND column_name = 'withdrawable'
  ) THEN
    RAISE EXCEPTION 'gems grew a withdrawable balance';
  END IF;

  UPDATE public.user_gems SET gems = 40 WHERE user_id = v_buyer;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_buyer::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.buy_convenience('reroll-1', 'quest_reroll');
  PERFORM public.buy_convenience('reroll-2', 'quest_reroll');
  PERFORM public.buy_convenience('reroll-3', 'quest_reroll');
  BEGIN
    PERFORM public.buy_convenience('reroll-4', 'quest_reroll');
    RAISE EXCEPTION 'a fourth reroll cleared the daily cap';
  EXCEPTION WHEN SQLSTATE 'PT429' THEN NULL;
  END;
  RESET ROLE;

  RAISE NOTICE 'pack economy assertions passed';
END $$;
SQL

echo "==> Asserting card seasons: clients get the server clock, not their own"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_start  timestamptz;
  v_end    timestamptz;
  v_json   jsonb;
  v_row    jsonb;
  v_raised boolean;
  v_role   text;
  v_xm     CONSTANT UUID := 'c3c3c3c3-c3c3-43c3-83c3-c3c3c3c3c3c3';
BEGIN
  SELECT starts_at, ends_at INTO v_start, v_end
  FROM public.card_seasons WHERE id = 'naughty-list';
  IF v_start IS DISTINCT FROM (timestamp '2026-12-01 00:00:00' AT TIME ZONE 'Australia/Brisbane') THEN
    RAISE EXCEPTION 'naughty list does not open at Brisbane midnight (%)', v_start;
  END IF;
  IF v_end IS DISTINCT FROM (timestamp '2027-01-07 00:00:00' AT TIME ZONE 'Australia/Brisbane') THEN
    RAISE EXCEPTION 'naughty list does not close at the next Brisbane midnight (%)', v_end;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'open_card_pack' AND p.prosecdef
      AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
  ) THEN
    RAISE EXCEPTION 'open_card_pack is not SECURITY DEFINER with a pinned search_path';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'card_seasons_snapshot'
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'a client role can EXECUTE card_seasons_snapshot';
  END IF;

  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_raised := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.card_seasons_snapshot(pg_catalog.now());
    EXCEPTION WHEN insufficient_privilege THEN
      v_raised := TRUE;
    END;
    RESET ROLE;
    IF NOT v_raised THEN
      RAISE EXCEPTION '% could call card_seasons_snapshot', v_role;
    END IF;
  END LOOP;

  -- now() is the transaction start, so these bounds do not race the clock.
  -- ends_at is exclusive: equal to now() is already ended.
  UPDATE public.card_seasons
  SET starts_at = pg_catalog.now() - interval '1 day',
      ends_at = pg_catalog.now()
  WHERE id = 'naughty-list';

  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', v_role);
    SELECT public.open_card_pack() INTO v_json;
    RESET ROLE;
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_json->'seasons') s
      WHERE s->>'id' = 'naughty-list' AND s->>'status' = 'ended'
    ) THEN
      RAISE EXCEPTION '% open_card_pack treated the exclusive end as still open (%)', v_role, v_json;
    END IF;
  END LOOP;

  UPDATE public.card_seasons
  SET starts_at = pg_catalog.now() - interval '1 day',
      ends_at = pg_catalog.now() + interval '1 day'
  WHERE id = 'naughty-list';

  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', v_role);
    SELECT public.open_card_pack() INTO v_json;
    RESET ROLE;
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_json->'seasons') s
      WHERE s->>'id' = 'naughty-list' AND s->>'status' = 'active'
    ) THEN
      RAISE EXCEPTION '% open_card_pack did not return the active season (%)', v_role, v_json;
    END IF;
  END LOOP;

  -- Only xm-santa is legendary, and the season window is still in the future,
  -- so a legendary-only pack cannot come back with an xm- id.
  CREATE TEMP TABLE xm_cat_bak AS SELECT id, rarity FROM public.pack_catalog;
  CREATE TEMP TABLE xm_odds_bak AS SELECT rarity, weight FROM public.pack_odds;
  UPDATE public.pack_catalog SET rarity = 'common';
  UPDATE public.pack_catalog SET rarity = 'legendary' WHERE id = 'xm-santa';
  UPDATE public.pack_odds SET weight = CASE WHEN rarity = 'legendary' THEN 100 ELSE 0 END;
  UPDATE public.card_seasons
  SET starts_at = pg_catalog.now() + interval '2 days',
      ends_at = pg_catalog.now() + interval '9 days'
  WHERE id = 'naughty-list';

  INSERT INTO auth.users (id) VALUES (v_xm) ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_xm::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('xm-before-window', 'regular');
  RESET ROLE;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(v_row->'card_ids') AS rolled(id)
    WHERE rolled.id LIKE 'xm-%'
  ) THEN
    RAISE EXCEPTION 'a closed naughty list still rolled %', v_row->'card_ids';
  END IF;

  UPDATE public.card_seasons
  SET starts_at = pg_catalog.now() - interval '1 day',
      ends_at = pg_catalog.now() + interval '1 day'
  WHERE id = 'naughty-list';
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_xm::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('xm-inside-window', 'regular');
  RESET ROLE;
  IF NOT (v_row->'card_ids' ? 'xm-santa') THEN
    RAISE EXCEPTION 'an open naughty list did not roll xm-santa: %', v_row->'card_ids';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.pack_owned WHERE user_id = v_xm AND card_id = 'xm-santa'
  ) THEN
    RAISE EXCEPTION 'xm-santa was rolled but not stored';
  END IF;

  UPDATE public.pack_catalog c SET rarity = b.rarity FROM xm_cat_bak b WHERE c.id = b.id;
  UPDATE public.pack_odds o SET weight = b.weight FROM xm_odds_bak b WHERE o.rarity = b.rarity;
  DROP TABLE xm_cat_bak;
  DROP TABLE xm_odds_bak;

  UPDATE public.card_seasons
  SET starts_at = v_start, ends_at = v_end
  WHERE id = 'naughty-list';

  RAISE NOTICE 'card season assertions passed';
END $$;
SQL

echo "==> Asserting the Naughty List pack boost: 3x inside its window, nothing outside it"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_start   timestamptz;
  v_end     timestamptz;
  v_boost   numeric;
  v_xm      text;
  v_fn      text;
  v_role    text;
  v_users   uuid[] := ARRAY[]::uuid[];
  v_uid     uuid;
  v_row     jsonb;
  v_i       integer;
  v_j       integer;
  v_hits    integer;
  v_total   integer;
  v_pick    text;
  v_raised  boolean;
BEGIN
  SELECT starts_at, ends_at, pack_weight_boost INTO v_start, v_end, v_boost
  FROM public.card_seasons WHERE id = 'naughty-list';
  IF v_boost IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'naughty list boost is % not 3', v_boost;
  END IF;

  -- The helpers take a clock. A client must not be able to call them.
  FOREACH v_fn IN ARRAY ARRAY['pack_card_weight', 'pack_pick_card'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = v_fn
    ) THEN
      RAISE EXCEPTION '% was never created', v_fn;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = v_fn
        AND (has_function_privilege('anon', p.oid, 'EXECUTE')
          OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    ) THEN
      RAISE EXCEPTION 'a client role can EXECUTE %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_raised := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.pack_pick_card('legendary', v_start);
    EXCEPTION WHEN insufficient_privilege THEN
      v_raised := TRUE;
    END;
    RESET ROLE;
    IF NOT v_raised THEN
      RAISE EXCEPTION '% could call pack_pick_card with its own clock', v_role;
    END IF;
  END LOOP;

  -- settle_pack_open must roll through the weighted pick, not a flat random().
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'settle_pack_open'
      AND p.prosrc LIKE '%public.pack_pick_card(v_rarity, v_now)%'
      AND p.prosrc NOT LIKE '%ORDER BY pg_catalog.random()%'
  ) THEN
    RAISE EXCEPTION 'settle_pack_open does not roll through pack_pick_card';
  END IF;

  -- Weights at the real window edges. ends_at is exclusive.
  FOR v_xm IN SELECT unnest(card_ids) FROM public.card_seasons WHERE id = 'naughty-list' LOOP
    IF public.pack_card_weight(v_xm, v_start - interval '1 microsecond') <> 0
       OR public.pack_card_weight(v_xm, v_start) <> 3
       OR public.pack_card_weight(v_xm, v_start + interval '20 days') <> 3
       OR public.pack_card_weight(v_xm, v_end - interval '1 microsecond') <> 3
       OR public.pack_card_weight(v_xm, v_end) <> 0
       OR public.pack_card_weight(v_xm, v_end + interval '300 days') <> 0 THEN
      RAISE EXCEPTION '% has the wrong weight around the naughty list window', v_xm;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM public.pack_catalog c
    WHERE c.id NOT LIKE 'xm-%'
      AND (public.pack_card_weight(c.id, v_start - interval '1 day') <> 1
        OR public.pack_card_weight(c.id, v_start + interval '1 day') <> 1)
  ) THEN
    RAISE EXCEPTION 'an evergreen card does not weigh 1 in and out of season';
  END IF;

  -- Statistical, on the real catalog: 38 evergreen commons and 4 xm-
  -- commons. Boosted, xm- is 12/50 = 24% of commons; flat it would be
  -- 4/42 = 9.5%. 5000 draws: mean 1200, sd 30. Accept +-5 sd.
  SELECT count(*) FILTER (WHERE id NOT LIKE 'xm-%'), count(*) FILTER (WHERE id LIKE 'xm-%')
    INTO v_i, v_j FROM public.pack_catalog WHERE rarity = 'common';
  IF v_i <> 38 OR v_j <> 4 THEN
    RAISE EXCEPTION 'common pool changed (% evergreen, % xm); update this test', v_i, v_j;
  END IF;
  v_hits := 0;
  FOR v_i IN 1..5000 LOOP
    v_pick := public.pack_pick_card('common', v_start + interval '10 days');
    IF v_pick LIKE 'xm-%' THEN v_hits := v_hits + 1; END IF;
  END LOOP;
  IF v_hits < 1049 OR v_hits > 1351 THEN
    RAISE EXCEPTION 'in season xm- commons came up %/5000, expected ~1200 (3x boost)', v_hits;
  END IF;
  RAISE NOTICE 'in season: xm- commons % of 5000 picks (boosted ~1200, flat ~476)', v_hits;
  v_hits := 0;
  FOR v_i IN 1..5000 LOOP
    v_pick := public.pack_pick_card('common', v_start - interval '1 day');
    IF v_pick LIKE 'xm-%' THEN v_hits := v_hits + 1; END IF;
    v_pick := public.pack_pick_card(NULL, v_end);
    IF v_pick LIKE 'xm-%' THEN v_hits := v_hits + 1; END IF;
  END LOOP;
  IF v_hits <> 0 THEN
    RAISE EXCEPTION 'out of season an xm- card was picked % times', v_hits;
  END IF;

  -- End to end through settle_pack_open, as an authenticated player.
  -- Legendary-only odds: the pool is 8 evergreen legendaries plus
  -- xm-santa. Boosted, xm-santa is 3/11 = 27%; flat it is 1/9 = 11%.
  -- 20 players x 10 legendary packs x 10 cards = 2000 cards: mean 545,
  -- sd 20. Accept +-5 sd. Fresh players each run, 10 opens each, so the
  -- pack_open rate limit (30 a minute) never trips.
  CREATE TEMP TABLE boost_odds_bak AS SELECT rarity, weight FROM public.pack_odds;
  UPDATE public.pack_odds SET weight = CASE WHEN rarity = 'legendary' THEN 100 ELSE 0 END;
  FOR v_i IN 1..40 LOOP
    v_uid := pg_catalog.gen_random_uuid();
    INSERT INTO auth.users (id) VALUES (v_uid) ON CONFLICT DO NOTHING;
    v_users := v_users || v_uid;
  END LOOP;

  UPDATE public.card_seasons
  SET starts_at = pg_catalog.now() - interval '1 day',
      ends_at = pg_catalog.now() + interval '1 day'
  WHERE id = 'naughty-list';
  v_hits := 0;
  v_total := 0;
  FOR v_i IN 1..20 LOOP
    FOR v_j IN 1..10 LOOP
      PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_users[v_i]::text, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_row := public.settle_pack_open(format('boost-in-%s-%s', v_i, v_j), 'legendary');
      RESET ROLE;
      SELECT v_hits + count(*) FILTER (WHERE x = 'xm-santa'), v_total + count(*)
        INTO v_hits, v_total
      FROM jsonb_array_elements_text(v_row->'card_ids') x;
    END LOOP;
  END LOOP;
  IF v_total <> 2000 THEN
    RAISE EXCEPTION 'expected 2000 rolled cards, got %', v_total;
  END IF;
  IF v_hits < 445 OR v_hits > 645 THEN
    RAISE EXCEPTION 'in season settle_pack_open rolled xm-santa %/2000, expected ~545 (3x boost)', v_hits;
  END IF;
  RAISE NOTICE 'in season: settle_pack_open rolled xm-santa % of 2000 (boosted ~545, flat ~222)', v_hits;

  -- Same pool, season not open yet, then already closed: never rolled.
  v_hits := 0;
  FOR v_i IN 21..40 LOOP
    FOR v_j IN 1..10 LOOP
      IF v_j <= 5 THEN
        UPDATE public.card_seasons
        SET starts_at = pg_catalog.now() + interval '1 day',
            ends_at = pg_catalog.now() + interval '9 days'
        WHERE id = 'naughty-list';
      ELSE
        UPDATE public.card_seasons
        SET starts_at = pg_catalog.now() - interval '9 days',
            ends_at = pg_catalog.now()
        WHERE id = 'naughty-list';
      END IF;
      PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_users[v_i]::text, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_row := public.settle_pack_open(format('boost-out-%s-%s', v_i, v_j), 'legendary');
      RESET ROLE;
      SELECT v_hits + count(*) FILTER (WHERE x LIKE 'xm-%') INTO v_hits
      FROM jsonb_array_elements_text(v_row->'card_ids') x;
    END LOOP;
  END LOOP;
  IF v_hits <> 0 THEN
    RAISE EXCEPTION 'out of season settle_pack_open rolled xm- cards % times', v_hits;
  END IF;

  -- A replayed nonce returns the stored cards; it does not reroll.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_users[1]::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('boost-in-1-1', 'legendary');
  RESET ROLE;
  IF NOT (v_row->>'replay')::boolean OR (v_row->'card_ids') IS DISTINCT FROM (
    SELECT to_jsonb(card_ids) FROM public.pack_receipts WHERE user_id = v_users[1] AND nonce = 'boost-in-1-1'
  ) THEN
    RAISE EXCEPTION 'a replayed pack nonce rerolled: %', v_row;
  END IF;

  UPDATE public.pack_odds o SET weight = b.weight FROM boost_odds_bak b WHERE o.rarity = b.rarity;
  DROP TABLE boost_odds_bak;
  UPDATE public.card_seasons SET starts_at = v_start, ends_at = v_end WHERE id = 'naughty-list';
  DELETE FROM auth.users WHERE id = ANY (v_users);

  RAISE NOTICE 'naughty list pack boost assertions passed';
END $$;
SQL

echo "==> Asserting social links: friends, guild hashes, presence, invites, challenge seam"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'a11ce000-0000-4000-8000-0000000000a1';
  v_b UUID := 'b0b00000-0000-4000-8000-0000000000b2';
  v_c UUID := 'c0de0000-0000-4000-8000-0000000000c3';
  v_guild TEXT := '111111111111111111';
  v_json JSONB;
  v_code TEXT;
  v_id UUID;
  v_n INTEGER;
  v_seen BOOLEAN;
  v_hash TEXT;
  v_denied BOOLEAN;
BEGIN
  CREATE TABLE IF NOT EXISTS auth.identities (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_id TEXT,
    identity_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
  );

  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username) VALUES
    (v_a, 'Ada'), (v_b, 'Bea'), (v_c, 'Cid')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  INSERT INTO auth.identities (user_id, provider, provider_id, identity_data) VALUES
    (v_a, 'discord', '100000000000000001', jsonb_build_object('preferred_username', 'ada.bear', 'email', 'ada@secret.example')),
    (v_b, 'discord', '100000000000000002', jsonb_build_object('preferred_username', 'bea.bear', 'email', 'bea@secret.example')),
    (v_b, 'twitter', '200000000000000002', jsonb_build_object('user_name', 'bea_x', 'email', 'bea@secret.example'));

  IF pg_catalog.length(public.social_digest('pepper:guild')) <> 64 THEN
    RAISE EXCEPTION 'guild digest is not sha-256';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.sync_links();
  IF v_json->>'discord' <> 'true' OR v_json->>'x' <> 'false' THEN
    RAISE EXCEPTION 'A sync drifted: %', v_json;
  END IF;
  IF EXISTS (SELECT 1 FROM public.linked_identities WHERE display_name LIKE '%@%') THEN
    RAISE EXCEPTION 'a linked handle stored an email';
  END IF;
  v_json := public.remember_guilds(ARRAY[v_guild, 'not-a-guild', v_guild]);
  IF v_json->>'count' <> '1' OR v_json::text LIKE '%' || v_guild || '%' THEN
    RAISE EXCEPTION 'guild ids were stored or echoed: %', v_json;
  END IF;
  SELECT guild_hash INTO v_hash FROM public.discord_guilds WHERE user_id = v_a;
  IF v_hash IS NULL OR v_hash = v_guild OR pg_catalog.length(v_hash) <> 64 THEN
    RAISE EXCEPTION 'guild hash was not a keyed sha-256: %', v_hash;
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.sync_links();
  IF (SELECT display_name FROM public.linked_identities WHERE user_id = v_b AND provider = 'x') <> 'bea_x' THEN
    RAISE EXCEPTION 'X handle was not stored';
  END IF;
  PERFORM public.remember_guilds(ARRAY[v_guild]);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.suggest_friends();
  IF v_json->'rows'->0->>'username' <> 'Bea' OR (v_json->'rows'->0->>'shared')::int <> 1 THEN
    RAISE EXCEPTION 'shared-server suggestion missed Bea: %', v_json;
  END IF;
  IF v_json::text LIKE '%' || v_guild || '%' OR v_json::text LIKE '%' || v_hash || '%' THEN
    RAISE EXCEPTION 'suggestion leaked a guild id or hash';
  END IF;

  v_json := public.find_players('bea');
  IF v_json->'rows'->0->>'username' <> 'Bea' THEN
    RAISE EXCEPTION 'name search missed Bea: %', v_json;
  END IF;
  v_json := public.find_players('bea.bear');
  IF v_json->'rows'->0->>'discord_name' <> 'bea.bear' THEN
    RAISE EXCEPTION 'discord search missed Bea: %', v_json;
  END IF;

  v_json := public.request_friend(v_a);
  IF v_json->>'reason' <> 'self' THEN RAISE EXCEPTION 'self request was allowed: %', v_json; END IF;
  v_json := public.request_friend(v_b);
  IF v_json->>'status' <> 'pending' THEN RAISE EXCEPTION 'request failed: %', v_json; END IF;
  v_json := public.request_friend(v_b);
  IF v_json->>'status' <> 'pending' THEN RAISE EXCEPTION 'repeat request failed: %', v_json; END IF;
  IF (SELECT count(*) FROM public.friend_requests WHERE from_user = v_a AND to_user = v_b AND status = 'pending') <> 1 THEN
    RAISE EXCEPTION 'a repeat request duplicated the row';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.request_friend(v_a);
  IF v_json->>'status' <> 'accepted' THEN RAISE EXCEPTION 'mutual request did not accept: %', v_json; END IF;
  IF (SELECT count(*) FROM public.friendships) < 1 THEN RAISE EXCEPTION 'no friendship row'; END IF;
  IF (SELECT count(*) FROM public.follows WHERE follower = v_a AND followee = v_b) <> 1
     OR (SELECT count(*) FROM public.follows WHERE follower = v_b AND followee = v_a) <> 1 THEN
    RAISE EXCEPTION 'accept did not follow both ways';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  v_json := public.request_friend(v_a);
  v_id := (SELECT id FROM public.friend_requests WHERE from_user = v_c AND to_user = v_a AND status = 'pending');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.respond_friend(v_id, false);
  IF v_json->>'status' <> 'declined' THEN RAISE EXCEPTION 'decline failed: %', v_json; END IF;
  IF public.social_friends(v_a, v_c) THEN RAISE EXCEPTION 'a decline became a friendship'; END IF;

  v_json := public.create_friend_invite();
  v_code := v_json->>'code';
  IF v_code !~ '^[0-9a-f]{12}$' THEN RAISE EXCEPTION 'bad invite: %', v_json; END IF;
  v_json := public.redeem_friend_invite(v_code);
  IF v_json->>'reason' <> 'self' THEN RAISE EXCEPTION 'self-redeem worked: %', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  v_json := public.redeem_friend_invite(v_code);
  IF v_json->>'ok' <> 'true' OR NOT public.social_friends(v_a, v_c) THEN
    RAISE EXCEPTION 'invite did not auto-friend: %', v_json;
  END IF;
  v_json := public.redeem_friend_invite(v_code);
  IF v_json->>'reason' <> 'used' THEN RAISE EXCEPTION 'invite redeemed twice: %', v_json; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.challenge_friend(v_b, 'live');
  IF v_json->>'seam' <> 'friend_challenges' OR v_json->>'mode' <> 'live' OR (v_json ? 'deck') THEN
    RAISE EXCEPTION 'live challenge was not the seam: %', v_json;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ladder_matches WHERE challenger_id = v_a AND ghost_id = v_b) THEN
    RAISE EXCEPTION 'live challenge dealt a ghost brawl';
  END IF;
  v_json := public.challenge_friend(v_b, 'ghost');
  IF v_json->>'match_id' IS NULL OR jsonb_array_length(v_json->'deck') <> 10 THEN
    RAISE EXCEPTION 'ghost challenge did not deal: %', v_json;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.friend_challenges
    WHERE challenger_id = v_a AND friend_id = v_b AND mode = 'ghost' AND ladder_match_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'ghost challenge was not recorded';
  END IF;

  SELECT count(*) INTO v_n FROM public.friends_board();
  IF v_n < 2 THEN RAISE EXCEPTION 'friends board was % rows', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.friend_ghosts() WHERE user_id = v_b) THEN
    RAISE EXCEPTION 'friend ghost was not first-class';
  END IF;

  IF NOT public.can_see_presence(v_b) THEN RAISE EXCEPTION 'a friend was invisible'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.set_appear_offline(true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  IF public.can_see_presence(v_b) THEN RAISE EXCEPTION 'appear-offline was still visible'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  IF NOT public.can_see_presence(v_b) THEN RAISE EXCEPTION 'a player could not see their own presence slot'; END IF;
  PERFORM public.set_appear_offline(false);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.block_player(v_b);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'block failed: %', v_json; END IF;
  IF public.social_friends(v_a, v_b) OR public.can_see_presence(v_b) THEN
    RAISE EXCEPTION 'block left the friendship or the presence';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.follows
    WHERE (follower = v_a AND followee = v_b) OR (follower = v_b AND followee = v_a)
  ) THEN
    RAISE EXCEPTION 'block left a follow';
  END IF;
  v_json := public.request_friend(v_b);
  IF v_json->>'reason' <> 'no' THEN RAISE EXCEPTION 'a blocked request was accepted: %', v_json; END IF;
  v_json := public.suggest_friends();
  IF v_json::text LIKE '%Bea%' THEN RAISE EXCEPTION 'a blocked player was still suggested: %', v_json; END IF;

  -- Unlink deletes the derived rows.
  DELETE FROM auth.identities WHERE user_id = v_a AND provider = 'discord';
  v_json := public.sync_links();
  IF EXISTS (SELECT 1 FROM public.discord_guilds WHERE user_id = v_a)
     OR EXISTS (SELECT 1 FROM public.linked_identities WHERE user_id = v_a AND provider = 'discord') THEN
    RAISE EXCEPTION 'unlink left derived Discord data: %', v_json;
  END IF;

  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.request_friend(v_b);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'anon could request a friend'; END IF;

  EXECUTE 'GRANT SELECT ON public.friendships, public.discord_guilds, public.social_pepper TO authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  -- C is friends with A (the invite) and must not see A's friendship with nobody else,
  -- nor any guild hash, nor the pepper.
  SELECT count(*) INTO v_n FROM public.discord_guilds;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a client read % guild hashes', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.social_pepper;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a client read the pepper'; END IF;
  SELECT count(*) INTO v_n FROM public.friendships WHERE user_low = v_c OR user_high = v_c;
  IF v_n <> 1 THEN RAISE EXCEPTION 'friendship RLS returned % rows for C', v_n; END IF;
  v_seen := FALSE;
  BEGIN
    INSERT INTO public.friendships (user_low, user_high) VALUES (v_a, v_b);
    v_seen := TRUE;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  IF v_seen THEN RAISE EXCEPTION 'authenticated inserted a friendship directly'; END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'REVOKE ALL ON public.friendships, public.discord_guilds, public.social_pepper FROM authenticated';

  IF to_regclass('realtime.messages') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname = 'social_presence_select'
     ) THEN
    RAISE EXCEPTION 'realtime.messages exists without the presence policy';
  END IF;

  RAISE NOTICE 'social links assertions passed';
END $$;
SQL

echo "==> Asserting push notifications: opt-in, debounce, quiet hours, focus, the turn hook"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'd1a10000-0000-4000-8000-00000000a111';
  v_b UUID := 'd1b10000-0000-4000-8000-00000000b222';
  v_c UUID := 'd1c10000-0000-4000-8000-00000000c333';
  v_json JSONB;
  v_n INTEGER;
  v_id UUID;
  v_denied BOOLEAN;
  v_hour INTEGER;
  i INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username) VALUES
    (v_a, 'Ada'), (v_b, 'Bea'), (v_c, 'Cid')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  -- No prefs: nothing is sent.
  IF public.push_enqueue(v_b, 'challenge_live', v_a, '/', true) THEN
    RAISE EXCEPTION 'a ping was sent before anyone opted in';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.set_notification_prefs(true, true, true, true, false, 2, 8, 0);
  IF v_json->>'enabled' <> 'true' THEN RAISE EXCEPTION 'prefs did not stick: %', v_json; END IF;

  -- Ten live dares land. The eleventh is the hourly cap.
  FOR i IN 1..10 LOOP
    IF NOT public.push_enqueue(v_b, 'challenge_live', v_a, '/', true) THEN
      RAISE EXCEPTION 'ping % was refused before the cap', i;
    END IF;
  END LOOP;
  IF public.push_enqueue(v_b, 'challenge_live', v_a, '/', true) THEN
    RAISE EXCEPTION 'the 11th ping in an hour was allowed';
  END IF;
  SELECT count(*) INTO v_n FROM public.push_outbox WHERE user_id = v_b;
  IF v_n <> 10 THEN RAISE EXCEPTION 'expected 10 outbox rows, got %', v_n; END IF;

  -- Quiet hours cover the current UTC hour: inbox yes, web push no.
  UPDATE public.push_hourly SET sent = 0, window_start = pg_catalog.now() WHERE user_id = v_b;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_hour := pg_catalog.date_part('hour', pg_catalog.now())::integer;
  PERFORM public.set_notification_prefs(true, true, true, true, true, v_hour, (v_hour + 1) % 24, 0);
  DELETE FROM public.push_outbox WHERE user_id = v_b;
  DELETE FROM public.push_inbox WHERE user_id = v_b;
  IF NOT public.push_enqueue(v_b, 'challenge_ghost', v_a, '/', true) THEN
    RAISE EXCEPTION 'quiet hours dropped the toast as well';
  END IF;
  IF EXISTS (SELECT 1 FROM public.push_outbox WHERE user_id = v_b) THEN
    RAISE EXCEPTION 'quiet hours still sent a web push';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_inbox WHERE user_id = v_b AND kind = 'challenge_ghost') THEN
    RAISE EXCEPTION 'quiet hours dropped the in-app toast';
  END IF;

  -- Friend came online: one ping, then the four-hour debounce.
  PERFORM public.set_notification_prefs(true, true, true, true, false, 2, 8, 0);
  UPDATE public.push_hourly SET sent = 0 WHERE user_id = v_b;
  DELETE FROM public.push_outbox WHERE user_id = v_b;
  DELETE FROM public.push_inbox WHERE user_id = v_b;
  DELETE FROM public.push_debounce WHERE user_id = v_b;
  INSERT INTO public.friendships (user_low, user_high)
  VALUES (LEAST(v_a, v_b), GREATEST(v_a, v_b))
  ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.report_presence('online');
  IF v_json->>'status' <> 'online' THEN RAISE EXCEPTION 'presence was not stored: %', v_json; END IF;
  SELECT count(*) INTO v_n FROM public.push_outbox WHERE user_id = v_b AND kind = 'friends_online';
  IF v_n <> 1 THEN RAISE EXCEPTION 'coming online wrote % pings', v_n; END IF;
  IF (SELECT body FROM public.push_outbox WHERE user_id = v_b AND kind = 'friends_online')
       NOT LIKE '%just walked in%' THEN
    RAISE EXCEPTION 'the online copy drifted';
  END IF;
  UPDATE public.player_presence SET status = 'offline' WHERE user_id = v_a;
  v_json := public.report_presence('bar');
  SELECT count(*) INTO v_n FROM public.push_outbox WHERE user_id = v_b AND kind = 'friends_online';
  IF v_n <> 1 THEN RAISE EXCEPTION 'the debounce let a second online ping through (% )', v_n; END IF;

  -- A challenge trigger, then an accept.
  PERFORM public.set_notification_prefs(true, true, true, true, false, 2, 8, 0);
  UPDATE public.push_hourly SET sent = 0 WHERE user_id = v_b;
  DELETE FROM public.push_outbox WHERE user_id = v_b;
  INSERT INTO public.friend_challenges (challenger_id, friend_id, mode, status)
  VALUES (v_a, v_b, 'live', 'open')
  RETURNING id INTO v_id;
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE user_id = v_b AND kind = 'challenge_live') THEN
    RAISE EXCEPTION 'a live dare did not ping the friend';
  END IF;
  -- Challenger opts in, then the friend accepts.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  PERFORM public.set_notification_prefs(true, true, true, true, false, 2, 8, 0);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.accept_friend_challenge(v_id);
  IF v_json->>'status' <> 'accepted' THEN RAISE EXCEPTION 'accept failed: %', v_json; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.push_inbox WHERE user_id = v_a AND kind = 'accept_challenge'
  ) THEN
    RAISE EXCEPTION 'accepting a dare did not tell the challenger';
  END IF;

  -- Focused tab: toast only.
  UPDATE public.push_hourly SET sent = 0 WHERE user_id = v_b;
  DELETE FROM public.push_outbox WHERE user_id = v_b;
  DELETE FROM public.push_inbox WHERE user_id = v_b;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.set_tab_focused(true);
  PERFORM public.push_your_turn(v_id, v_b, v_a);
  IF EXISTS (SELECT 1 FROM public.push_outbox WHERE user_id = v_b AND kind = 'your_turn') THEN
    RAISE EXCEPTION 'a focused tab still got a web push';
  END IF;
  IF (SELECT body FROM public.push_inbox WHERE user_id = v_b AND kind = 'your_turn')
       NOT LIKE '%darling%' THEN
    RAISE EXCEPTION 'the turn copy drifted';
  END IF;
  -- Background tab: web push too.
  PERFORM public.set_tab_focused(false);
  UPDATE public.push_hourly SET sent = 0 WHERE user_id = v_b;
  PERFORM public.push_your_turn(v_id, v_b, v_a);
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE user_id = v_b AND kind = 'your_turn') THEN
    RAISE EXCEPTION 'a background tab did not get a web push';
  END IF;

  -- Clients cannot read the outbox or call the turn hook.
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.push_your_turn(v_id, v_b, v_a);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'a player could call push_your_turn'; END IF;

  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.save_push_subscription('https://push.example/x', 'abcdefghij', 'abcdefghij');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'anon could save a subscription'; END IF;

  EXECUTE 'GRANT SELECT ON public.push_outbox TO authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_n FROM public.push_outbox;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a client read % outbox rows', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.push_inbox WHERE user_id = v_b;
  IF v_n < 1 THEN RAISE EXCEPTION 'the player could not read their own toast'; END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'REVOKE SELECT ON public.push_outbox FROM authenticated';

  -- Subscriptions stay on their owner even if SELECT is granted later.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.save_push_subscription('https://push.example/bea', 'abcdefghij', 'klmnopqrst');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'could not save a subscription: %', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  PERFORM public.save_push_subscription('https://push.example/ada', 'abcdefghij', 'klmnopqrst');
  EXECUTE 'GRANT SELECT ON public.push_subscriptions TO authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_n FROM public.push_subscriptions;
  IF v_n <> 1 THEN RAISE EXCEPTION 'subscription RLS returned % rows', v_n; END IF;
  IF EXISTS (SELECT 1 FROM public.push_subscriptions WHERE endpoint LIKE '%bea%') THEN
    RAISE EXCEPTION 'a player read someone else''s push subscription';
  END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'REVOKE SELECT ON public.push_subscriptions FROM authenticated';
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.drop_push_endpoint('https://push.example/bea');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'a player could prune someone else''s subscription'; END IF;

  RAISE NOTICE 'push notification assertions passed';
END $$;
SQL

echo "==> Asserting match replays: hidden until finished, participants friends or a public link, last 50"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_owner    UUID := '11111111-1111-4111-8111-111111111111';
  v_friend   UUID := '22222222-2222-4222-8222-222222222222';
  v_stranger UUID := '33333333-3333-4333-8333-333333333333';
  v_hoarder  UUID := '44444444-4444-4444-8444-444444444444';
  v_id       UUID;
  v_house    UUID;
  v_match    UUID;
  v_out      JSONB;
  v_code     TEXT;
  v_n        INTEGER;
  v_i        INTEGER;
  v_log      JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_owner), (v_friend), (v_stranger), (v_hoarder)
  ON CONFLICT DO NOTHING;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.match_replays'::regclass) THEN
    RAISE EXCEPTION 'RLS is not enabled on match_replays';
  END IF;
  IF has_table_privilege('anon', 'public.match_replays', 'SELECT')
     OR has_table_privilege('authenticated', 'public.match_replays', 'SELECT') THEN
    RAISE EXCEPTION 'a client role can read match_replays';
  END IF;
  IF has_function_privilege('anon', 'public.replay_put(uuid,uuid,uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.replay_put(uuid,uuid,uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.replay_prune(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a client role can write replays';
  END IF;
  IF NOT has_function_privilege('anon', 'public.replay_open(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a public link cannot call replay_open';
  END IF;
  IF NOT has_function_privilege('anon', 'public.replay_slip(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a fight slip cannot ask for a public tape';
  END IF;

  INSERT INTO public.pvp_matches (kind, status, seed, state, setup, rules, state_hash)
  VALUES ('ladder', 'active', 1, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'x')
  RETURNING id INTO v_match;

  EXECUTE 'SET LOCAL ROLE service_role';
  SELECT public.replay_put(v_owner, v_friend, v_match, v_log) INTO v_out;
  IF v_out->>'error' IS DISTINCT FROM 'live' THEN
    RAISE EXCEPTION 'an active brawl was stored (%)', v_out;
  END IF;
  RESET ROLE;

  UPDATE public.pvp_matches SET status = 'finished' WHERE id = v_match;
  EXECUTE 'SET LOCAL ROLE service_role';
  SELECT public.replay_put(v_owner, v_friend, v_match, v_log) INTO v_out;
  IF v_out->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a finished brawl was refused (%)', v_out;
  END IF;
  v_id := (v_out->>'id')::uuid;
  SELECT public.replay_put(v_owner, NULL, NULL, '{"v":9}'::jsonb) INTO v_out;
  IF v_out->>'error' IS DISTINCT FROM 'incompatible' THEN
    RAISE EXCEPTION 'a foreign engine version was stored (%)', v_out;
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_stranger::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_open(v_id, '') INTO v_out;
  IF v_out->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'a stranger opened a private tape (%)', v_out;
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_open(v_id, '') INTO v_out;
  IF v_out->>'ok' IS DISTINCT FROM 'true' OR v_out->'log' IS NULL THEN
    RAISE EXCEPTION 'the owner could not watch (%)', v_out;
  END IF;
  SELECT public.replay_share(v_id, 'friends') INTO v_out;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_friend::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_open(v_id, '') INTO v_out;
  IF v_out->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the other player could not watch their own brawl (%)', v_out;
  END IF;
  RESET ROLE;

  EXECUTE 'SET LOCAL ROLE service_role';
  SELECT public.replay_put(v_owner, NULL, NULL, v_log) INTO v_out;
  v_house := (v_out->>'id')::uuid;
  RESET ROLE;
  INSERT INTO public.follows (follower, followee) VALUES (v_friend, v_owner)
  ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_share(v_house, 'friends') INTO v_out;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_friend::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_open(v_house, '') INTO v_out;
  IF v_out->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a friend could not watch a friends tape (%)', v_out;
  END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_stranger::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_open(v_house, '') INTO v_out;
  IF v_out->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'a stranger watched a friends tape (%)', v_out;
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_owner::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT public.replay_share(v_id, 'public') INTO v_out;
  v_code := v_out->>'code';
  IF v_code IS NULL THEN RAISE EXCEPTION 'sharing did not mint a code (%)', v_out; END IF;
  SELECT public.replay_star(v_id, true) INTO v_out;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);

  EXECUTE 'SET LOCAL ROLE anon';
  SELECT public.replay_open(NULL, v_code) INTO v_out;
  IF v_out->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a public link did not open (%)', v_out;
  END IF;
  SELECT public.replay_open(v_id, '') INTO v_out;
  IF v_out->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'the public id opened without the link (%)', v_out;
  END IF;
  SELECT public.replay_slip(v_match) INTO v_out;
  IF v_out->>'code' IS DISTINCT FROM v_code THEN
    RAISE EXCEPTION 'the slip did not reveal the public code (%)', v_out;
  END IF;
  RESET ROLE;

  EXECUTE 'SET LOCAL ROLE service_role';
  FOR v_i IN 1..51 LOOP
    PERFORM public.replay_put(v_hoarder, NULL, NULL, v_log);
  END LOOP;
  RESET ROLE;
  SELECT count(*) INTO v_n FROM public.match_replays
  WHERE owner_id = v_hoarder AND starred = FALSE AND share_code IS NULL;
  IF v_n <> 50 THEN RAISE EXCEPTION 'retention kept % ordinary tapes', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.match_replays WHERE id = v_id AND starred = TRUE;
  IF v_n <> 1 THEN RAISE EXCEPTION 'a starred tape was pruned'; END IF;

  RAISE NOTICE 'match replay assertions passed';
END $$;
SQL

echo "==> Asserting a block closes the follow path: no re-follow, no tape through an old follow"
# One transaction, rolled back, with the migration's own file applied in the
# middle of it. The one-off that deletes the follows a block should have
# taken has to be shown working on rows (the chain replays from empty, where
# it finds nothing), and applying the file again must be harmless. It is
# rolled back because the file redefines functions that later migrations
# define again (replay_share), and the chain's own versions must stay. The
# first half also holds the answers that do not depend on the clean-up: with
# the old follows still in the table, replay_allowed and replay_feed must
# refuse them.
"${PSQL[@]}" <<'SQL'
BEGIN;
DO $$
DECLARE
  v_a        UUID := 'b10c0000-0000-4000-8000-0000000000a1';
  v_b        UUID := 'b10c0000-0000-4000-8000-0000000000b2';
  v_c        UUID := 'b10c0000-0000-4000-8000-0000000000c3';
  v_log      JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_json     JSONB;
  v_code_a   TEXT;
  v_code_b   TEXT;
  v_a_friend UUID;
  v_a_public UUID;
  v_b_friend UUID;
  v_link     TEXT;
  v_n        INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, username)
  VALUES (v_a, 'Ada'), (v_b, 'Bea'), (v_c, 'Cyd')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  PERFORM public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  SELECT code INTO v_code_a FROM public.ghost_decks WHERE user_id = v_a;
  SELECT code INTO v_code_b FROM public.ghost_decks WHERE user_id = v_b;

  EXECUTE 'SET LOCAL ROLE service_role';
  v_a_friend := (public.replay_put(v_a, NULL, NULL, v_log)->>'id')::uuid;
  v_a_public := (public.replay_put(v_a, NULL, NULL, v_log)->>'id')::uuid;
  v_b_friend := (public.replay_put(v_b, NULL, NULL, v_log)->>'id')::uuid;
  EXECUTE 'RESET ROLE';

  -- Ordinary life first: B and C follow A, A follows B, and the owners
  -- share what their followers may watch.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  IF public.follow_player(v_code_a)->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'B could not follow A'; END IF;
  v_json := public.replay_share(v_b_friend, 'friends');
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'B could not share (%)', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  IF public.follow_player(v_code_a)->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'C could not follow A'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  IF public.follow_player(v_code_b)->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not follow B'; END IF;
  v_json := public.replay_share(v_a_friend, 'friends');
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not share (%)', v_json; END IF;
  v_json := public.replay_share(v_a_public, 'public');
  v_link := v_json->>'code';
  IF v_link IS NULL THEN RAISE EXCEPTION 'A got no public link (%)', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_a_friend, '')->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a follower could not watch a friends tape before the block';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_b_friend, '')->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a follower could not watch the other way before the block';
  END IF;

  -- A blocks B. block_player drops the follows between them.
  v_json := public.block_player(v_b);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not block B (%)', v_json; END IF;
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n FROM public.follows
  WHERE (follower = v_a AND followee = v_b) OR (follower = v_b AND followee = v_a);
  IF v_n <> 0 THEN RAISE EXCEPTION 'a block left % follows between the two', v_n; END IF;

  -- What an older build, or a follow that raced the block, left behind: a
  -- follow each way across the block. The follows are not what is tested
  -- here; the doors are.
  INSERT INTO public.follows (follower, followee) VALUES (v_b, v_a), (v_a, v_b)
  ON CONFLICT DO NOTHING;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_a_friend, '')->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'a blocked follower watched a friends tape';
  END IF;
  IF public.replay_open(v_a_public, '')->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'a blocked follower watched a public tape by its id';
  END IF;
  -- A link is an address anyone may hold; the block is about the follow.
  IF public.replay_open(NULL, v_link)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the block closed a public link';
  END IF;
  v_json := public.replay_feed();
  IF jsonb_array_length(v_json->'rows') <> 0 THEN
    RAISE EXCEPTION 'a blocked follower''s feed listed the blocker''s tapes (%)', v_json;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_b_friend, '')->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'the blocker watched the blocked player''s friends tape';
  END IF;
  v_json := public.replay_feed();
  IF jsonb_array_length(v_json->'rows') <> 0 THEN
    RAISE EXCEPTION 'the blocker''s feed listed the blocked player''s tapes (%)', v_json;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_a_friend, '')->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a block closed the tape to a follower who was not blocked';
  END IF;
  v_json := public.replay_feed();
  IF jsonb_array_length(v_json->'rows') <> 2 THEN
    RAISE EXCEPTION 'an unblocked follower''s feed lost tapes (%)', v_json;
  END IF;
  EXECUTE 'RESET ROLE';

  SELECT count(*) INTO v_n FROM public.follows
  WHERE (follower = v_a AND followee = v_b) OR (follower = v_b AND followee = v_a);
  IF v_n <> 2 THEN RAISE EXCEPTION 'the old follows were not in place to be cleaned (%)', v_n; END IF;

  RAISE NOTICE 'block and replay door assertions passed';
END $$;

-- The one-off, run again over the rows the first half left.
\i supabase/migrations/20261212140000_block_closes_follow.sql

DO $$
DECLARE
  v_a        UUID := 'b10c0000-0000-4000-8000-0000000000a1';
  v_b        UUID := 'b10c0000-0000-4000-8000-0000000000b2';
  v_c        UUID := 'b10c0000-0000-4000-8000-0000000000c3';
  v_json     JSONB;
  v_code_a   TEXT;
  v_code_b   TEXT;
  v_a_friend UUID;
  v_share    TEXT;
  v_privacy  TEXT;
  v_n        INTEGER;
BEGIN
  SELECT code INTO v_code_a FROM public.ghost_decks WHERE user_id = v_a;
  SELECT code INTO v_code_b FROM public.ghost_decks WHERE user_id = v_b;

  SELECT count(*) INTO v_n FROM public.follows
  WHERE (follower = v_a AND followee = v_b) OR (follower = v_b AND followee = v_a);
  IF v_n <> 0 THEN RAISE EXCEPTION 'the one-off left % follows across a block', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.follows WHERE follower = v_c AND followee = v_a) THEN
    RAISE EXCEPTION 'the one-off took a follow that crossed no block';
  END IF;

  EXECUTE 'SET LOCAL ROLE authenticated';
  -- The blocked player cannot follow the blocker again with the code the
  -- board prints, and the blocker cannot follow them either. Both get the
  -- answer an unknown code gets, so the block is not announced.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.follow_player(v_code_a);
  IF v_json IS DISTINCT FROM '{"ok": false, "reason": "missing"}'::jsonb THEN
    RAISE EXCEPTION 'a blocked player followed the blocker (%)', v_json;
  END IF;
  v_json := public.follow_player('no-such-code');
  IF v_json IS DISTINCT FROM '{"ok": false, "reason": "missing"}'::jsonb THEN
    RAISE EXCEPTION 'an unknown code answered differently from a block (%)', v_json;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.follow_player(v_code_b);
  IF v_json IS DISTINCT FROM '{"ok": false, "reason": "missing"}'::jsonb THEN
    RAISE EXCEPTION 'the blocker followed the blocked player (%)', v_json;
  END IF;
  v_json := public.follow_player(v_code_a);
  IF v_json->>'reason' IS DISTINCT FROM 'self' THEN RAISE EXCEPTION 'a self follow changed (%)', v_json; END IF;
  -- Someone who blocked nobody follows either of them as before.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  IF public.follow_player(v_code_b)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a block stopped a third player following';
  END IF;
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n FROM public.follows
  WHERE (follower = v_a AND followee = v_b) OR (follower = v_b AND followee = v_a);
  IF v_n <> 0 THEN RAISE EXCEPTION 'a refused follow still wrote a row'; END IF;

  -- replay_share used to read a privacy it did not know as 'public' and mint
  -- a link for it. It refuses, and the tape is as it was.
  SELECT id INTO v_a_friend FROM public.match_replays WHERE owner_id = v_a AND privacy = 'friends';
  SELECT share_code, privacy INTO v_share, v_privacy FROM public.match_replays WHERE id = v_a_friend;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.replay_share(v_a_friend, NULL);
  IF v_json IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb THEN
    RAISE EXCEPTION 'a NULL privacy was not refused (%)', v_json;
  END IF;
  v_json := public.replay_share(v_a_friend, 'private');
  IF v_json IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb THEN
    RAISE EXCEPTION 'an unknown privacy was not refused (%)', v_json;
  END IF;
  v_json := public.replay_share(v_a_friend, '');
  IF v_json IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb THEN
    RAISE EXCEPTION 'an empty privacy was not refused (%)', v_json;
  END IF;
  EXECUTE 'RESET ROLE';
  IF (SELECT share_code IS DISTINCT FROM v_share OR privacy IS DISTINCT FROM v_privacy
      FROM public.match_replays WHERE id = v_a_friend) THEN
    RAISE EXCEPTION 'a refused share changed the tape';
  END IF;

  RAISE NOTICE 'block closes follow path assertions passed';
END $$;
ROLLBACK;
SQL

echo "==> Asserting replay limits: nights kept, the pace of saving and keeping, a prune that ranks one player"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_k     UUID := 'b10c0000-0000-4000-8000-0000000000e1';
  v_other UUID := 'b10c0000-0000-4000-8000-0000000000e2';
  v_log   JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_json  JSONB;
  v_ord1  UUID;
  v_ord2  UUID;
  v_kept1 UUID;
  v_kept2 UUID;
  v_theirs UUID;
  v_n     INTEGER;
  v_bad   TEXT;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_k), (v_other) ON CONFLICT DO NOTHING;

  -- Who may call what. The pace is the edge function's (service_role); the
  -- count is for the two functions that use it and nobody else.
  IF has_function_privilege('anon', 'public.replay_throttle(uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.replay_throttle(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a client role can spend a player''s replay pace';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.replay_throttle(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the edge function cannot ask the replay pace';
  END IF;
  IF has_function_privilege('anon', 'public.replay_keep_full(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.replay_keep_full(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.replay_keep_full(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a role can call the replay count directly';
  END IF;

  -- Fifty nights kept, three that are not. The kept ones are older, as a
  -- player's favourites are.
  INSERT INTO public.match_replays (owner_id, kind, log, starred, created_at)
  SELECT v_k, 'house', v_log, TRUE, pg_catalog.now() - make_interval(days => 1, mins => g)
  FROM generate_series(1, 50) g;
  EXECUTE 'SET LOCAL ROLE service_role';
  v_ord1 := (public.replay_put(v_k, NULL, NULL, v_log)->>'id')::uuid;
  v_ord2 := (public.replay_put(v_k, NULL, NULL, v_log)->>'id')::uuid;
  v_theirs := (public.replay_put(v_other, NULL, NULL, v_log)->>'id')::uuid;
  EXECUTE 'RESET ROLE';
  SELECT id INTO v_kept1 FROM public.match_replays WHERE owner_id = v_k AND starred ORDER BY created_at LIMIT 1;
  SELECT id INTO v_kept2 FROM public.match_replays WHERE owner_id = v_k AND starred ORDER BY created_at DESC LIMIT 1;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_k::text, 'role', 'authenticated')::text, true);
  v_json := public.replay_star(v_ord1, TRUE);
  IF v_json IS DISTINCT FROM '{"ok": false, "error": "full"}'::jsonb THEN
    RAISE EXCEPTION 'a fifty-first star was not refused (%)', v_json;
  END IF;
  v_json := public.replay_share(v_ord1, 'friends');
  IF v_json IS DISTINCT FROM '{"ok": false, "error": "full"}'::jsonb THEN
    RAISE EXCEPTION 'a fifty-first share was not refused (%)', v_json;
  END IF;
  v_json := public.replay_share(v_ord1, 'public');
  IF v_json->>'error' IS DISTINCT FROM 'full' THEN
    RAISE EXCEPTION 'a fifty-first public share was not refused (%)', v_json;
  END IF;
  -- A privacy it does not know is refused before anything is counted.
  FOREACH v_bad IN ARRAY ARRAY['private', '', 'PUBLIC'] LOOP
    IF public.replay_share(v_kept1, v_bad) IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb THEN
      RAISE EXCEPTION 'the privacy "%" was not refused', v_bad;
    END IF;
  END LOOP;
  IF public.replay_share(v_kept1, NULL) IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb THEN
    RAISE EXCEPTION 'a NULL privacy was not refused';
  END IF;
  EXECUTE 'RESET ROLE';
  IF EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_ord1 AND (starred OR share_code IS NOT NULL OR privacy <> 'participants')) THEN
    RAISE EXCEPTION 'a refused keep still changed the night';
  END IF;

  -- A night already kept takes no new place: it can be shared, shared again
  -- and starred again with the shelf full.
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.replay_share(v_kept1, 'public');
  IF v_json->>'ok' IS DISTINCT FROM 'true' OR v_json->>'code' IS NULL THEN
    RAISE EXCEPTION 'a kept night could not be shared at the limit (%)', v_json;
  END IF;
  v_json := public.replay_share(v_kept1, 'friends');
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a kept night could not be shared again at the limit (%)', v_json;
  END IF;
  v_json := public.replay_star(v_kept1, TRUE);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a starred night could not be starred again at the limit (%)', v_json;
  END IF;
  -- Taking a night off frees a place, and only one.
  v_json := public.replay_star(v_kept2, FALSE);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'unstarring failed (%)', v_json; END IF;
  v_json := public.replay_star(v_ord1, TRUE);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a freed place was not given (%)', v_json;
  END IF;
  v_json := public.replay_star(v_ord2, TRUE);
  IF v_json->>'error' IS DISTINCT FROM 'full' THEN
    RAISE EXCEPTION 'one freed place held two nights (%)', v_json;
  END IF;
  -- A night that is not theirs is missing, not full, however full they are.
  v_json := public.replay_star(v_theirs, TRUE);
  IF v_json->>'error' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'another player''s night was not missing (%)', v_json;
  END IF;
  v_json := public.replay_share(v_theirs, 'public');
  IF v_json->>'error' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'another player''s night could be shared (%)', v_json;
  END IF;
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n FROM public.match_replays WHERE owner_id = v_k AND (starred OR share_code IS NOT NULL);
  IF v_n <> 50 THEN RAISE EXCEPTION 'a player keeps % nights', v_n; END IF;
  IF EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_theirs AND (starred OR share_code IS NOT NULL)) THEN
    RAISE EXCEPTION 'a player kept someone else''s night';
  END IF;

  -- Nobody signed in has no nights.
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF public.replay_star(v_ord2, TRUE)->>'error' IS DISTINCT FROM 'auth' THEN
    RAISE EXCEPTION 'a star with no account was not refused';
  END IF;
  IF public.replay_share(v_ord2, 'public')->>'error' IS DISTINCT FROM 'auth' THEN
    RAISE EXCEPTION 'a share with no account was not refused';
  END IF;
  EXECUTE 'RESET ROLE';

  RAISE NOTICE 'replay limit assertions passed';
END $$;
SQL

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_p    UUID := 'b10c0000-0000-4000-8000-0000000000f1';
  v_q    UUID := 'b10c0000-0000-4000-8000-0000000000f2';
  v_log  JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_json JSONB;
  v_row  UUID;
  v_i    INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_p), (v_q) ON CONFLICT DO NOTHING;
  INSERT INTO public.match_replays (owner_id, kind, log) VALUES (v_p, 'house', v_log)
  RETURNING id INTO v_row;

  -- Starring and sharing share one pace: thirty in ten minutes, then 'slow',
  -- whichever of the two is asked. An unstar counts, since it is a write.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_p::text, 'role', 'authenticated')::text, true);
  FOR v_i IN 1..30 LOOP
    v_json := public.replay_star(v_row, FALSE);
    IF v_json->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'star % of 30 was refused (%)', v_i, v_json;
    END IF;
  END LOOP;
  IF public.replay_star(v_row, FALSE)->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'the thirty-first star was not slow';
  END IF;
  IF public.replay_share(v_row, 'friends')->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'a share did not meet the star''s pace';
  END IF;
  -- The pace is its own: the played-match log's bucket is still open.
  IF NOT public.check_rate_limit('match_log') THEN
    RAISE EXCEPTION 'keeping nights spent the played-match log''s pace';
  END IF;
  EXECUTE 'RESET ROLE';
  IF EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_row AND share_code IS NOT NULL) THEN
    RAISE EXCEPTION 'a slow share still minted a link';
  END IF;

  -- Saving: sixty an hour, asked by the edge function before it walks a log.
  EXECUTE 'SET LOCAL ROLE service_role';
  FOR v_i IN 1..60 LOOP
    IF NOT public.replay_throttle(v_q, 'replay_save') THEN
      RAISE EXCEPTION 'save % of 60 was refused', v_i;
    END IF;
  END LOOP;
  IF public.replay_throttle(v_q, 'replay_save') THEN
    RAISE EXCEPTION 'the sixty-first save of the hour was allowed';
  END IF;
  IF public.replay_throttle(v_q, 'replay_keep') IS NOT TRUE THEN
    RAISE EXCEPTION 'saving spent the keeping pace';
  END IF;
  IF public.replay_throttle(v_q, 'no_such_pace') THEN
    RAISE EXCEPTION 'an unknown pace was allowed';
  END IF;
  IF public.replay_throttle(NULL, 'replay_save') THEN
    RAISE EXCEPTION 'a save with no player was allowed';
  END IF;
  EXECUTE 'RESET ROLE';

  RAISE NOTICE 'replay pace assertions passed';
END $$;
SQL

# The count has its own lock. Held open by one caller, a second must wait for
# it and then see the place taken: without the lock it reads 49 beside the
# first and both walk through.
KEEP_USER='b10c0000-0000-4000-8000-0000000000e3'
"${PSQL[@]}" -c "INSERT INTO auth.users(id) VALUES ('$KEEP_USER') ON CONFLICT DO NOTHING;"
"${PSQL[@]}" -c "INSERT INTO public.match_replays (owner_id, kind, log, starred) SELECT '$KEEP_USER', 'house', '{\"v\":1,\"kind\":\"house\",\"names\":[\"Ada\",\"Bea\"]}'::jsonb, TRUE FROM generate_series(1, 49);"
KEEP_A=$("${PSQL[@]}" -t -A -c "INSERT INTO public.match_replays (owner_id, kind, log) VALUES ('$KEEP_USER', 'house', '{\"v\":1,\"kind\":\"house\",\"names\":[\"Ada\",\"Bea\"]}'::jsonb) RETURNING id;")
KEEP_B=$("${PSQL[@]}" -t -A -c "INSERT INTO public.match_replays (owner_id, kind, log) VALUES ('$KEEP_USER', 'house', '{\"v\":1,\"kind\":\"house\",\"names\":[\"Ada\",\"Bea\"]}'::jsonb) RETURNING id;")
"${PSQL[@]}" -c "BEGIN; SELECT public.replay_keep_full('$KEEP_USER', '$KEEP_A'); UPDATE public.match_replays SET starred = TRUE WHERE id = '$KEEP_A'; SELECT pg_sleep(3); COMMIT;" >/dev/null &
KEEP_PID=$!
sleep 1
KEEP_OUT=$(psql "$DB" -q -t -A -c "SELECT public.replay_keep_full('$KEEP_USER', '$KEEP_B');" 2>&1 || true)
wait "$KEEP_PID"
if [ "$KEEP_OUT" != "t" ]; then
  echo "    FAIL overlapping keeps: the second read $KEEP_OUT (expected t: the first one's place counted)"
  exit 1
fi
echo "    ok   the second keep waited for the first and found the shelf full"

echo "==> Asserting replay_prune ranks the saver's tapes, not the table's, and replay_summary draws clean names"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_log    JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_users  UUID[];
  v_saver  UUID;
  v_oid    OID := 'public.match_replays'::regclass;
  v_before BIGINT;
  v_read   BIGINT;
  v_n      INTEGER;
BEGIN
  -- The work a save does must not grow with the table. A thousand players
  -- with twenty tapes of their own and twenty across the table is 20,000
  -- rows; one player with sixty more is pruned by reading a few hundred of
  -- them, where the whole-table ranking read every one.
  SELECT array_agg(pg_catalog.gen_random_uuid()) INTO v_users FROM generate_series(1, 1000);
  INSERT INTO auth.users (id) SELECT u FROM unnest(v_users) u;
  INSERT INTO public.match_replays (owner_id, opponent_id, kind, log, created_at)
  SELECT v_users[1 + (g % 1000)], v_users[1 + ((g * 7 + 13) % 1000)], 'pvp', v_log,
         pg_catalog.now() - make_interval(secs => g)
  FROM generate_series(1, 20000) g;
  v_saver := v_users[1];
  INSERT INTO public.match_replays (owner_id, kind, log, created_at)
  SELECT v_saver, 'house', v_log, pg_catalog.now() + make_interval(secs => g)
  FROM generate_series(1, 60) g;
  EXECUTE 'ANALYZE public.match_replays';

  v_before := pg_catalog.pg_stat_get_xact_tuples_returned(v_oid) + pg_catalog.pg_stat_get_xact_tuples_fetched(v_oid);
  EXECUTE 'SET LOCAL ROLE service_role';
  v_n := public.replay_prune(v_saver);
  EXECUTE 'RESET ROLE';
  v_read := pg_catalog.pg_stat_get_xact_tuples_returned(v_oid) + pg_catalog.pg_stat_get_xact_tuples_fetched(v_oid) - v_before;
  IF v_n < 10 THEN RAISE EXCEPTION 'the prune had nothing to do (%), so it proved nothing', v_n; END IF;
  IF v_read > 4000 THEN
    RAISE EXCEPTION 'pruning one player read % rows of a 20,000 row table', v_read;
  END IF;

  DELETE FROM auth.users WHERE id = ANY (v_users);
  RAISE NOTICE 'replay prune cost assertions passed (% rows read)', v_read;
END $$;
SQL

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_log       JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_users     UUID[] := ARRAY[
    'b10c0000-0000-4000-8000-0000000000d1', 'b10c0000-0000-4000-8000-0000000000d2',
    'b10c0000-0000-4000-8000-0000000000d3', 'b10c0000-0000-4000-8000-0000000000d4'
  ]::uuid[];
  v_u         UUID;
  v_ordinary  UUID[];
  v_doomed    UUID[];
  v_left      UUID[];
  v_kept_n    INTEGER;
  v_protected INTEGER;
BEGIN
  INSERT INTO auth.users (id) SELECT u FROM unnest(v_users) u ON CONFLICT DO NOTHING;

  -- The same rule as the sweep, one player at a time: 240 tapes among four
  -- players, each at its own minute. The first player plays alone (no
  -- opponent on any tape), so the second sits across from tapes that are
  -- outside the first's fifty and inside their own; a fifth of everyone
  -- else's have no opponent; some are starred and some shared (never
  -- ordinary, never counted).
  INSERT INTO public.match_replays (owner_id, opponent_id, kind, log, starred, share_code, created_at)
  SELECT v_users[1 + (g % 4)],
         CASE WHEN g % 4 = 0 OR g % 5 = 0 THEN NULL ELSE v_users[1 + ((g * 3 + 1) % 4)] END,
         'pvp', v_log, (g % 23 = 0),
         CASE WHEN g % 31 = 0 AND g % 23 <> 0 THEN 'b10c' || lpad(g::text, 8, '0') END,
         pg_catalog.now() - make_interval(mins => g)
  FROM generate_series(1, 240) g;
  SELECT count(*) INTO v_kept_n FROM public.match_replays
  WHERE owner_id = ANY (v_users) AND (starred OR share_code IS NOT NULL);
  SELECT array_agg(id) INTO v_ordinary FROM public.match_replays
  WHERE owner_id = ANY (v_users) AND NOT starred AND share_code IS NULL;

  -- What the whole-table ranking removes: a tape goes when it is outside the
  -- last fifty ordinary ones of everyone in it. And how many tapes sit
  -- outside one side's fifty but inside the other's, the case the opponent
  -- check exists for: without any, this data would prove nothing.
  WITH ordinary AS (
    SELECT id, owner_id, opponent_id, created_at FROM public.match_replays WHERE id = ANY (v_ordinary)
  ),
  sides AS (
    SELECT id, owner_id AS player, created_at FROM ordinary
    UNION ALL
    SELECT id, opponent_id, created_at FROM ordinary WHERE opponent_id IS NOT NULL
  ),
  ranked AS (
    SELECT id, player, row_number() OVER (PARTITION BY player ORDER BY created_at DESC) AS n FROM sides
  )
  SELECT
    (SELECT array_agg(o.id) FROM ordinary o
       WHERE NOT EXISTS (SELECT 1 FROM ranked k WHERE k.id = o.id AND k.n <= 50)),
    (SELECT count(DISTINCT k.id) FROM ranked k
       WHERE k.n > 50 AND EXISTS (SELECT 1 FROM ranked j WHERE j.id = k.id AND j.n <= 50))
  INTO v_doomed, v_protected;
  IF COALESCE(array_length(v_doomed, 1), 0) < 10 OR v_protected < 3 THEN
    RAISE EXCEPTION 'the prune data is not exercising the rule (doomed %, protected %)',
      COALESCE(array_length(v_doomed, 1), 0), v_protected;
  END IF;

  EXECUTE 'SET LOCAL ROLE service_role';
  FOREACH v_u IN ARRAY v_users LOOP
    PERFORM public.replay_prune(v_u);
  END LOOP;
  EXECUTE 'RESET ROLE';
  SELECT array_agg(id ORDER BY id) INTO v_left FROM public.match_replays
  WHERE owner_id = ANY (v_users) AND NOT starred AND share_code IS NULL;
  IF v_left IS DISTINCT FROM (SELECT array_agg(i ORDER BY i) FROM unnest(v_ordinary) i WHERE i <> ALL (v_doomed)) THEN
    RAISE EXCEPTION 'a per-player prune did not leave what the sweep leaves';
  END IF;
  IF (SELECT count(*) FROM public.match_replays
      WHERE owner_id = ANY (v_users) AND (starred OR share_code IS NOT NULL)) <> v_kept_n THEN
    RAISE EXCEPTION 'the prune touched a starred or shared tape';
  END IF;

  -- The sweep, over what is left, has nothing more to take from them, and
  -- still takes what a save would not have reached.
  INSERT INTO public.match_replays (owner_id, kind, log, created_at)
  SELECT v_users[1], 'house', v_log, pg_catalog.now() - make_interval(days => 2, mins => g)
  FROM generate_series(1, 5) g;
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.replay_prune(NULL);
  EXECUTE 'RESET ROLE';
  IF (SELECT array_agg(id ORDER BY id) FROM public.match_replays
      WHERE owner_id = ANY (v_users) AND NOT starred AND share_code IS NULL) IS DISTINCT FROM v_left THEN
    RAISE EXCEPTION 'the sweep did not leave the same fifty a per-player prune does';
  END IF;

  RAISE NOTICE 'replay prune rule assertions passed (% tapes outside one side''s fifty kept by the other)', v_protected;
END $$;
SQL

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a    UUID := 'b10c0000-0000-4000-8000-0000000000c1';
  v_rows JSONB;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a) ON CONFLICT DO NOTHING;

  -- Whatever the log holds under `names`, the list a page draws is at most
  -- two short strings. A well-formed pair is not touched.
  INSERT INTO public.match_replays (owner_id, kind, log, created_at) VALUES
    (v_a, 'house', '{"v":1,"kind":"house","names":["Ada","Bea"]}', pg_catalog.now() - interval '1 minute'),
    (v_a, 'house', '{"v":1,"kind":"house","names":"oops"}',        pg_catalog.now() - interval '2 minutes'),
    (v_a, 'house', '{"v":1,"kind":"house","names":5}',             pg_catalog.now() - interval '3 minutes'),
    (v_a, 'house', '{"v":1,"kind":"house","names":{"a":"b"}}',     pg_catalog.now() - interval '4 minutes'),
    (v_a, 'house', '{"v":1,"kind":"house"}',                       pg_catalog.now() - interval '5 minutes'),
    (v_a, 'house', '{"v":1,"kind":"house","names":[1,"Bea",{"x":2},"Cy","Di"]}', pg_catalog.now() - interval '6 minutes'),
    (v_a, 'house', ('{"v":1,"kind":"house","names":["' || repeat('x', 200) || '","Bea"]}')::jsonb, pg_catalog.now() - interval '7 minutes');

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_rows := public.replay_mine()->'rows';
  EXECUTE 'RESET ROLE';
  IF jsonb_array_length(v_rows) <> 7 THEN RAISE EXCEPTION 'replay_mine listed % rows', jsonb_array_length(v_rows); END IF;
  IF v_rows->0->'names' IS DISTINCT FROM '["Ada", "Bea"]'::jsonb THEN
    RAISE EXCEPTION 'a well-formed pair changed (%)', v_rows->0->'names';
  END IF;
  IF v_rows->1->'names' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'a string for names was passed on (%)', v_rows->1->'names'; END IF;
  IF v_rows->2->'names' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'a number for names was passed on (%)', v_rows->2->'names'; END IF;
  IF v_rows->3->'names' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'an object for names was passed on (%)', v_rows->3->'names'; END IF;
  IF v_rows->4->'names' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'missing names were not an empty list (%)', v_rows->4->'names'; END IF;
  IF v_rows->5->'names' IS DISTINCT FROM '["Bea", "Cy"]'::jsonb THEN
    RAISE EXCEPTION 'mixed names were not cut to two strings (%)', v_rows->5->'names';
  END IF;
  IF jsonb_array_length(v_rows->6->'names') <> 2 OR length(v_rows->6->'names'->>0) <> 24 THEN
    RAISE EXCEPTION 'a long name was not cut to 24 (%)', v_rows->6->'names';
  END IF;

  RAISE NOTICE 'replay summary names assertions passed';
END $$;
SQL

echo "==> Asserting replay_unshare: a shared night is taken back, its link dies, its place is freed"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_o      UUID := 'b10c0000-0000-4000-8000-0000000000a2';
  v_f      UUID := 'b10c0000-0000-4000-8000-0000000000a3';
  v_x      UUID := 'b10c0000-0000-4000-8000-0000000000a4';
  v_log    JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_json   JSONB;
  v_pub    UUID;
  v_code   TEXT;
  v_fr     UUID;
  v_both   UUID;
  v_ord1   UUID;
  v_ord2   UUID;
  v_theirs UUID;
  v_n      INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_o), (v_f), (v_x) ON CONFLICT DO NOTHING;

  IF has_function_privilege('anon', 'public.replay_unshare(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can take a share back';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.replay_unshare(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a player cannot take a share back';
  END IF;

  -- Fifty nights kept, in every way a night can be: one public with a link,
  -- one for followers, one both starred and shared, forty-seven more shared
  -- with followers. Two ordinary nights are waiting for a place.
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code, created_at)
  VALUES (v_o, 'house', v_log, 'public', 'unsharepublic', pg_catalog.now() - interval '30 days')
  RETURNING id INTO v_pub;
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code, created_at)
  VALUES (v_o, 'house', v_log, 'friends', 'unsharefriend', pg_catalog.now() - interval '31 days')
  RETURNING id INTO v_fr;
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code, starred, created_at)
  VALUES (v_o, 'house', v_log, 'friends', 'unsharebothhh', TRUE, pg_catalog.now() - interval '32 days')
  RETURNING id INTO v_both;
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code, created_at)
  SELECT v_o, 'house', v_log, 'friends', pg_catalog.substr(pg_catalog.md5('unshare' || g::text), 1, 12),
         pg_catalog.now() - make_interval(days => 40 + g)
  FROM generate_series(1, 47) g;
  INSERT INTO public.match_replays (owner_id, kind, log) VALUES (v_o, 'house', v_log) RETURNING id INTO v_ord1;
  INSERT INTO public.match_replays (owner_id, kind, log) VALUES (v_o, 'house', v_log) RETURNING id INTO v_ord2;
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code)
  VALUES (v_x, 'house', v_log, 'friends', 'unsharetheirs') RETURNING id INTO v_theirs;
  INSERT INTO public.follows (follower, followee) VALUES (v_f, v_o) ON CONFLICT DO NOTHING;

  -- The shelf is full, so a fifty-first is refused. This is the lock-out.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  IF public.replay_star(v_ord1, TRUE)->>'error' IS DISTINCT FROM 'full' THEN
    RAISE EXCEPTION 'the shelf was not full, so nothing below proves a place was freed';
  END IF;

  -- Taking a share back: the night is participants-only, the link is gone,
  -- and a follower who could watch it no longer can, in the feed or by id.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_f::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_fr, '')->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a follower could not watch a night shared with followers';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  v_json := public.replay_unshare(v_fr);
  IF v_json IS DISTINCT FROM '{"ok": true}'::jsonb THEN
    RAISE EXCEPTION 'a share was not taken back (%)', v_json;
  END IF;
  EXECUTE 'RESET ROLE';
  IF NOT EXISTS (
    SELECT 1 FROM public.match_replays
    WHERE id = v_fr AND privacy = 'participants' AND share_code IS NULL AND NOT starred
  ) THEN
    RAISE EXCEPTION 'an unshared night kept its link, its privacy or a star it never had';
  END IF;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_f::text, 'role', 'authenticated')::text, true);
  IF public.replay_open(v_fr, '')->>'error' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'a follower still watched an unshared night';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.replay_feed()->'rows') r WHERE (r->>'id')::uuid = v_fr
  ) THEN
    RAISE EXCEPTION 'an unshared night was still in a follower''s feed';
  END IF;

  -- One share taken back is one place freed, and only one.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  IF public.replay_star(v_ord1, TRUE)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the place a share was taken back from was not given';
  END IF;
  IF public.replay_star(v_ord2, TRUE)->>'error' IS DISTINCT FROM 'full' THEN
    RAISE EXCEPTION 'one freed place held two nights';
  END IF;

  -- A night that is starred and shared keeps its star, and so its place, when
  -- the share goes: both have to go before it stops counting.
  v_json := public.replay_unshare(v_both);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'a starred share was not taken back (%)', v_json; END IF;
  EXECUTE 'RESET ROLE';
  IF NOT EXISTS (
    SELECT 1 FROM public.match_replays
    WHERE id = v_both AND starred AND share_code IS NULL AND privacy = 'participants'
  ) THEN
    RAISE EXCEPTION 'taking a share back touched the star';
  END IF;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  IF public.replay_star(v_ord2, TRUE)->>'error' IS DISTINCT FROM 'full' THEN
    RAISE EXCEPTION 'a starred night gave up its place when only its share went';
  END IF;
  IF public.replay_star(v_both, FALSE)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a star was not taken off';
  END IF;
  IF public.replay_star(v_ord2, TRUE)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a night with neither star nor share did not free its place';
  END IF;
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n FROM public.match_replays WHERE owner_id = v_o AND (starred OR share_code IS NOT NULL);
  IF v_n <> 50 THEN RAISE EXCEPTION 'a player keeps % nights', v_n; END IF;

  -- The link dies with the share, and does not come back with a new one.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', '', true);
  IF public.replay_open(NULL, 'unsharepublic')->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a public link did not open before it was taken back';
  END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  IF public.replay_unshare(v_pub)->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'a public share was not taken back'; END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', '', true);
  IF public.replay_open(NULL, 'unsharepublic')->>'error' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'a link still opened a night after it was taken back';
  END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  v_json := public.replay_share(v_pub, 'public');
  v_code := v_json->>'code';
  IF v_json->>'ok' IS DISTINCT FROM 'true' OR v_code IS NULL OR v_code = 'unsharepublic' THEN
    RAISE EXCEPTION 'sharing again did not mint a new link (%)', v_json;
  END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', '', true);
  IF public.replay_open(NULL, 'unsharepublic')->>'error' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'the old link came back to life';
  END IF;
  IF public.replay_open(NULL, v_code)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the new link did not open';
  END IF;
  EXECUTE 'RESET ROLE';

  -- Taking back a share that was never made changes nothing and is not an
  -- error. Another player's night is missing, and stays shared.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_o::text, 'role', 'authenticated')::text, true);
  IF public.replay_unshare(v_ord1)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a night that was never shared could not be unshared';
  END IF;
  IF public.replay_unshare(v_theirs)->>'error' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'another player''s night was not missing';
  END IF;
  EXECUTE 'RESET ROLE';
  IF NOT EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_ord1 AND starred AND share_code IS NULL) THEN
    RAISE EXCEPTION 'unsharing a night that was never shared changed it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_theirs AND privacy = 'friends' AND share_code = 'unsharetheirs') THEN
    RAISE EXCEPTION 'a player took back someone else''s share';
  END IF;

  -- Nobody signed in has no nights.
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF public.replay_unshare(v_ord1)->>'error' IS DISTINCT FROM 'auth' THEN
    RAISE EXCEPTION 'an unshare with no account was not refused';
  END IF;
  EXECUTE 'RESET ROLE';

  DELETE FROM auth.users WHERE id IN (v_o, v_f, v_x);
  RAISE NOTICE 'replay unshare assertions passed';
END $$;
SQL

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_p     UUID := 'b10c0000-0000-4000-8000-0000000000a5';
  v_q     UUID := 'b10c0000-0000-4000-8000-0000000000a6';
  v_log   JSONB := '{"v":1,"kind":"house","names":["Ada","Bea"]}'::jsonb;
  v_night UUID;
  v_old   UUID;
  v_old2  UUID;
  v_i     INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_p), (v_q) ON CONFLICT DO NOTHING;

  -- Taking a share back is a write, and spends the pace starring and sharing
  -- do: thirty in ten minutes, then 'slow', whichever of the three is asked.
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code)
  VALUES (v_p, 'house', v_log, 'friends', 'unsharepacing') RETURNING id INTO v_night;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_p::text, 'role', 'authenticated')::text, true);
  FOR v_i IN 1..30 LOOP
    IF public.replay_unshare(v_night)->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'unshare % of 30 was refused', v_i;
    END IF;
  END LOOP;
  IF public.replay_unshare(v_night)->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'the thirty-first unshare was not slow';
  END IF;
  IF public.replay_star(v_night, TRUE)->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'a star did not meet the unshare''s pace';
  END IF;
  IF public.replay_share(v_night, 'friends')->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'a share did not meet the unshare''s pace';
  END IF;
  EXECUTE 'RESET ROLE';
  IF EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_night AND (starred OR share_code IS NOT NULL)) THEN
    RAISE EXCEPTION 'a slow request still changed the night';
  END IF;

  -- What frees a place is what the player is told: a night that is neither
  -- starred nor shared is an ordinary one again, and goes with the fifty
  -- newer ones; a starred one stays.
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code, created_at)
  VALUES (v_q, 'house', v_log, 'public', 'unshareageout', pg_catalog.now() - interval '10 days')
  RETURNING id INTO v_old;
  INSERT INTO public.match_replays (owner_id, kind, log, privacy, share_code, starred, created_at)
  VALUES (v_q, 'house', v_log, 'friends', 'unshareagekep', TRUE, pg_catalog.now() - interval '11 days')
  RETURNING id INTO v_old2;
  INSERT INTO public.match_replays (owner_id, kind, log, created_at)
  SELECT v_q, 'house', v_log, pg_catalog.now() - make_interval(mins => g) FROM generate_series(1, 50) g;
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.replay_prune(v_q);
  EXECUTE 'RESET ROLE';
  IF (SELECT count(*) FROM public.match_replays WHERE id IN (v_old, v_old2)) <> 2 THEN
    RAISE EXCEPTION 'a shared night was pruned';
  END IF;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_q::text, 'role', 'authenticated')::text, true);
  IF public.replay_unshare(v_old)->>'ok' IS DISTINCT FROM 'true' OR public.replay_unshare(v_old2)->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the old nights were not unshared';
  END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.replay_prune(v_q);
  EXECUTE 'RESET ROLE';
  IF EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_old) THEN
    RAISE EXCEPTION 'an unshared, unstarred night outside the fifty newer ones was kept';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_replays WHERE id = v_old2) THEN
    RAISE EXCEPTION 'an unshared night that was starred was pruned';
  END IF;
  IF (SELECT count(*) FROM public.match_replays WHERE owner_id = v_q AND NOT starred AND share_code IS NULL) <> 50 THEN
    RAISE EXCEPTION 'the fifty newer nights did not all stay';
  END IF;

  DELETE FROM auth.users WHERE id IN (v_p, v_q);
  RAISE NOTICE 'replay unshare pace and prune assertions passed';
END $$;
SQL

echo "==> Asserting Pub Brawl and replay tables: RLS on, no client reads, own pvp_views row only, anon RPCs"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_tables CONSTANT TEXT[] := ARRAY[
    'pvp_matches', 'pvp_players', 'pvp_actions', 'pvp_views',
    'pvp_queue', 'pvp_invites', 'pvp_slips', 'match_replays'
  ];
  v_a      UUID := pg_catalog.gen_random_uuid();
  v_b      UUID := pg_catalog.gen_random_uuid();
  v_m1     UUID;
  v_m2     UUID;
  v_t      TEXT;
  v_role   TEXT;
  v_bad    TEXT := '';
  v_n      INTEGER;
  v_mine   INTEGER;
  v_other  INTEGER;
  v_raised BOOLEAN;
  v_anon   TEXT[];
BEGIN
  -- All eight tables exist and have row-level security on.
  FOREACH v_t IN ARRAY v_tables LOOP
    IF to_regclass('public.' || v_t) IS NULL THEN
      v_bad := v_bad || format('  %s does not exist%s', v_t, chr(10));
    ELSIF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || v_t)) THEN
      v_bad := v_bad || format('  RLS is off on %s%s', v_t, chr(10));
    END IF;
  END LOOP;
  -- A new pvp_ table must be added to the list above, not slip past it.
  FOR v_t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND (c.relname LIKE 'pvp\_%' OR c.relname LIKE 'match\_replays%')
      AND c.relname <> ALL (v_tables)
  LOOP
    v_bad := v_bad || format('  %s is a new brawl table this check does not cover%s', v_t, chr(10));
  END LOOP;

  -- Clients hold no write grant on any of them, and no read grant except
  -- SELECT on pvp_views for authenticated (filtered by its policy).
  FOREACH v_t IN ARRAY v_tables LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_table_privilege(v_role, 'public.' || v_t, 'INSERT')
         OR has_table_privilege(v_role, 'public.' || v_t, 'UPDATE')
         OR has_table_privilege(v_role, 'public.' || v_t, 'DELETE')
         OR has_table_privilege(v_role, 'public.' || v_t, 'TRUNCATE') THEN
        v_bad := v_bad || format('  %s can write %s%s', v_role, v_t, chr(10));
      END IF;
      IF has_any_column_privilege(v_role, 'public.' || v_t, 'SELECT')
         AND NOT (v_t = 'pvp_views' AND v_role = 'authenticated') THEN
        v_bad := v_bad || format('  %s can read %s%s', v_role, v_t, chr(10));
      END IF;
    END LOOP;
  END LOOP;

  -- anon may execute exactly replay_open and replay_slip among the brawl
  -- and replay functions. Everything else is authenticated or service only.
  SELECT coalesce(array_agg(DISTINCT p.proname::text ORDER BY p.proname::text), ARRAY[]::text[])
    INTO v_anon
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND (p.proname LIKE 'pvp\_%' OR p.proname LIKE 'replay\_%')
    AND has_function_privilege('anon', p.oid, 'EXECUTE');
  IF v_anon IS DISTINCT FROM ARRAY['replay_open', 'replay_slip'] THEN
    v_bad := v_bad || format('  anon can EXECUTE %s, expected only {replay_open,replay_slip}%s', v_anon, chr(10));
  END IF;
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND (p.proname LIKE 'pvp\_%' OR p.proname LIKE 'replay\_%');
  IF v_n < 20 THEN
    v_bad := v_bad || format('  only % brawl/replay functions found; the name filter is wrong%s', v_n, chr(10));
  END IF;

  IF v_bad <> '' THEN
    RAISE EXCEPTION 'brawl table security failed:%', chr(10) || v_bad;
  END IF;

  -- Behaviour, not just catalog flags: a client SELECT is refused.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_t IN ARRAY ARRAY['pvp_matches', 'match_replays'] LOOP
      v_raised := FALSE;
      PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_a::text, 'role', v_role)::text, true);
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', v_role);
        EXECUTE format('SELECT count(*) FROM public.%I', v_t) INTO v_n;
      EXCEPTION WHEN insufficient_privilege THEN
        v_raised := TRUE;
      END;
      RESET ROLE;
      IF NOT v_raised THEN
        RAISE EXCEPTION '% could SELECT from % (% rows)', v_role, v_t, v_n;
      END IF;
    END LOOP;
  END LOOP;

  -- pvp_views: two players, two matches, a projected row each per match.
  INSERT INTO auth.users (id) VALUES (v_a), (v_b);
  INSERT INTO public.pvp_matches (kind, status, seed, state, setup, rules, state_hash)
  VALUES ('ladder', 'active', 7, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'x')
  RETURNING id INTO v_m1;
  INSERT INTO public.pvp_matches (kind, status, seed, state, setup, rules, state_hash)
  VALUES ('friend', 'active', 8, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'y')
  RETURNING id INTO v_m2;
  INSERT INTO public.pvp_views (match_id, user_id, version, payload) VALUES
    (v_m1, v_a, 1, '{"seat":"a"}'::jsonb),
    (v_m1, v_b, 1, '{"seat":"b","hand":"secret"}'::jsonb),
    (v_m2, v_a, 1, '{"seat":"a"}'::jsonb),
    (v_m2, v_b, 1, '{"seat":"b","hand":"secret"}'::jsonb);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) FILTER (WHERE user_id = v_a), count(*) FILTER (WHERE user_id <> v_a)
    INTO v_mine, v_other
  FROM public.pvp_views WHERE match_id IN (v_m1, v_m2);
  RESET ROLE;
  IF v_mine <> 2 OR v_other <> 0 THEN
    RAISE EXCEPTION 'player A saw % own and % other pvp_views rows (want 2 and 0)', v_mine, v_other;
  END IF;

  -- Asking for the opponent's row by key still returns nothing.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_n FROM public.pvp_views WHERE match_id = v_m1 AND user_id = v_b;
  RESET ROLE;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'player A read player B''s pvp_views row';
  END IF;

  -- No JWT subject: no rows.
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_n FROM public.pvp_views WHERE match_id IN (v_m1, v_m2);
  RESET ROLE;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'an authenticated caller without a subject read % pvp_views rows', v_n;
  END IF;

  -- anon cannot read pvp_views at all.
  v_raised := FALSE;
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    SELECT count(*) INTO v_n FROM public.pvp_views;
  EXCEPTION WHEN insufficient_privilege THEN
    v_raised := TRUE;
  END;
  RESET ROLE;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'anon could SELECT pvp_views';
  END IF;

  -- A player cannot rewrite their own view either.
  v_raised := FALSE;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    UPDATE public.pvp_views SET payload = '{}'::jsonb WHERE user_id = v_a;
  EXCEPTION WHEN insufficient_privilege THEN
    v_raised := TRUE;
  END;
  RESET ROLE;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'authenticated could UPDATE its pvp_views row';
  END IF;

  DELETE FROM public.pvp_matches WHERE id IN (v_m1, v_m2);
  DELETE FROM auth.users WHERE id IN (v_a, v_b);
  PERFORM set_config('request.jwt.claims', '', true);

  RAISE NOTICE 'pub brawl table security assertions passed';
END $$;
SQL

echo "==> Asserting the Pub Brawl hot path: one trip opens a move, one peeks at the queue, service role only"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a      UUID := pg_catalog.gen_random_uuid();
  v_b      UUID := pg_catalog.gen_random_uuid();
  v_c      UUID := pg_catalog.gen_random_uuid();
  v_done   UUID := pg_catalog.gen_random_uuid();
  v_m      UUID;
  v_out    JSONB;
  v_role   TEXT;
  v_fn     TEXT;
  v_raised BOOLEAN;
  v_count  INTEGER;
BEGIN
  -- Catalog: the edge functions' service role may call both; no client may.
  FOREACH v_fn IN ARRAY ARRAY['public.pvp_turn_open(uuid,uuid,uuid)', 'public.pvp_queue_peek(uuid)'] LOOP
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role cannot EXECUTE %', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% can EXECUTE %', v_role, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.pvp_turn_open(uuid,uuid,uuid)'::regprocedure) IS NOT TRUE
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.pvp_queue_peek(uuid)'::regprocedure) IS NOT TRUE THEN
    RAISE EXCEPTION 'hot-path RPCs must be SECURITY DEFINER';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE oid = 'public.pvp_turn_open(uuid,uuid,uuid)'::regprocedure
      AND proconfig @> ARRAY['search_path=""']
  ) THEN
    RAISE EXCEPTION 'pvp_turn_open must pin an empty search_path';
  END IF;

  -- Behaviour: a real call as a client is refused.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    v_raised := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.pvp_turn_open(v_a, v_a, NULL);
    EXCEPTION WHEN insufficient_privilege THEN
      v_raised := TRUE;
    END;
    RESET ROLE;
    IF NOT v_raised THEN
      RAISE EXCEPTION '% could call pvp_turn_open', v_role;
    END IF;
  END LOOP;

  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c);
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash)
  VALUES ('ladder', 'active', 3, 7, '{"turn":"a"}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'x')
  RETURNING id INTO v_m;
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_m, v_a, 'a', 1000, 'A'), (v_m, v_b, 'b', 1000, 'B');
  INSERT INTO public.pvp_actions (match_id, action_id, user_id, turn_number, version, intent)
  VALUES (v_m, v_done, v_a, 1, 2, '{"type":"end"}'::jsonb);

  -- The match as pvp_load returns it, plus whether the action id is applied.
  v_out := public.pvp_turn_open(v_a, v_m, v_done);
  IF (v_out->>'ok')::boolean IS NOT TRUE OR (v_out->>'id')::uuid <> v_m
     OR (v_out->>'version')::integer <> 3 OR jsonb_array_length(v_out->'players') <> 2
     OR v_out->'state'->>'turn' <> 'a' THEN
    RAISE EXCEPTION 'pvp_turn_open did not return the loaded match: %', v_out;
  END IF;
  IF (v_out->>'applied')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'pvp_turn_open missed an applied action: %', v_out->'applied';
  END IF;
  IF (public.pvp_turn_open(v_a, v_m, pg_catalog.gen_random_uuid())->>'applied')::boolean IS NOT FALSE
     OR (public.pvp_turn_open(v_a, v_m, NULL)->>'applied')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'pvp_turn_open called a new action applied';
  END IF;
  IF public.pvp_turn_open(v_a, pg_catalog.gen_random_uuid(), NULL)->>'error' IS DISTINCT FROM 'missing'
     OR public.pvp_turn_open(NULL, v_m, NULL)->>'error' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'pvp_turn_open did not refuse a missing match or caller';
  END IF;

  -- The rate budget is the same one pvp_rate kept: counted per call, and a
  -- spent window answers slow without loading anything.
  SELECT request_count INTO v_count FROM public.rate_limits WHERE user_id = v_a AND action_type = 'pvp_action';
  IF v_count IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'pvp_turn_open counted % calls against the budget, want 4', v_count;
  END IF;
  UPDATE public.rate_limits SET request_count = 600, window_start = pg_catalog.now()
  WHERE user_id = v_a AND action_type = 'pvp_action';
  v_out := public.pvp_turn_open(v_a, v_m, NULL);
  IF v_out IS DISTINCT FROM '{"ok": false, "error": "slow"}'::jsonb THEN
    RAISE EXCEPTION 'a spent budget answered %', v_out;
  END IF;

  -- The queue peek: a seated player gets the match with the row, a waiting
  -- one just the row, a stranger an empty row.
  v_out := public.pvp_queue_peek(v_b);
  IF v_out->>'status' <> 'active' OR (v_out->>'match_id')::uuid <> v_m
     OR (v_out->'match'->>'ok')::boolean IS NOT TRUE OR (v_out->'match'->>'id')::uuid <> v_m THEN
    RAISE EXCEPTION 'pvp_queue_peek for a seated player: %', v_out;
  END IF;
  INSERT INTO public.pvp_queue (user_id, deck, rating, display_name) VALUES (v_c, ARRAY[1,2,3], 1000, 'C');
  v_out := public.pvp_queue_peek(v_c);
  IF v_out->>'status' <> 'waiting' OR v_out ? 'match' THEN
    RAISE EXCEPTION 'pvp_queue_peek for a waiting player: %', v_out;
  END IF;
  IF public.pvp_queue_peek(pg_catalog.gen_random_uuid())->>'status' <> 'empty' THEN
    RAISE EXCEPTION 'pvp_queue_peek for a stranger was not empty';
  END IF;

  DELETE FROM public.pvp_matches WHERE id = v_m;
  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_c);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c);
  RAISE NOTICE 'pub brawl hot path assertions passed';
END $$;
SQL

echo "==> Asserting party doors: Brisbane day, one claim, fixed coins, no anon, no direct write"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a     UUID := 'a71a71a7-1111-4111-8111-111111111181';
  v_b     UUID := 'b72b72b7-2222-4222-8222-222222222282';
  v_json  JSONB;
  v_rows  INTEGER;
  v_open  BOOLEAN;
  v_today DATE;
  i       INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'claim_party_door' AND p.prosecdef
      AND p.pronargs = 0
      AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
  ) THEN
    RAISE EXCEPTION 'claim_party_door is not a zero-arg SECURITY DEFINER with a pinned search_path';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.party_doors'::regclass) THEN
    RAISE EXCEPTION 'RLS is not enabled on party_doors';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('claim_party_door', 'party_door_view', 'party_door_payload')
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'anon can EXECUTE a party door function';
  END IF;

  v_today := (pg_catalog.now() AT TIME ZONE 'Australia/Brisbane')::date;
  SELECT EXISTS (
    SELECT 1 FROM public.card_seasons s
    WHERE s.id = 'naughty-list'
      AND v_today >= (s.starts_at AT TIME ZONE 'Australia/Brisbane')::date
      AND v_today < (s.ends_at AT TIME ZONE 'Australia/Brisbane')::date
  ) INTO v_open;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  BEGIN
    INSERT INTO public.party_doors (user_id, season_id, door_date, coins)
    VALUES (v_a, 'naughty-list', v_today, 40);
    RAISE EXCEPTION 'authenticated inserted a party door directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF NOT v_open THEN
    v_json := public.claim_party_door();
    IF v_json->>'open' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'a closed party answered %', v_json;
    END IF;
  ELSE
    v_json := public.claim_party_door();
    IF v_json->>'fresh' IS DISTINCT FROM 'true' OR (v_json->>'coins')::int IS DISTINCT FROM 40
       OR (v_json->>'purse')::int IS DISTINCT FROM 40
       OR v_json->>'door_date' IS DISTINCT FROM to_char(v_today, 'YYYY-MM-DD') THEN
      RAISE EXCEPTION 'the first door was %', v_json;
    END IF;
    v_json := public.claim_party_door();
    IF v_json->>'fresh' IS DISTINCT FROM 'false' OR (v_json->>'purse')::int IS DISTINCT FROM 40 THEN
      RAISE EXCEPTION 'a second claim the same night paid again: %', v_json;
    END IF;
    -- Six more calls fill the window of eight. The ninth is refused.
    FOR i IN 1..6 LOOP
      PERFORM public.claim_party_door();
    END LOOP;
    BEGIN
      PERFORM public.claim_party_door();
      RAISE EXCEPTION 'the 9th claim in a minute was allowed';
    EXCEPTION WHEN SQLSTATE 'PT429' THEN NULL;
    END;
  END IF;

  RESET ROLE;

  SELECT count(*) INTO v_rows FROM public.party_doors WHERE user_id = v_a;
  IF v_open AND v_rows <> 1 THEN
    RAISE EXCEPTION 'the open night stored % doors', v_rows;
  END IF;
  IF NOT v_open AND v_rows <> 0 THEN
    RAISE EXCEPTION 'a closed night stored a door';
  END IF;
  SELECT count(*) INTO v_rows FROM public.party_doors WHERE user_id = v_b;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'another account received a door'; END IF;

  -- B cannot see A's door through the view.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.party_door_view();
  IF v_open AND (v_json->>'purse')::int IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'another account saw the purse: %', v_json;
  END IF;

  RAISE NOTICE 'party door assertions passed';
END $$;
SQL

echo "==> Policies hoist auth.uid() and every foreign key has a covering index"
"${PSQL[@]}" <<'SQL'
-- The performance-advisor lints this schema once failed, asserted here
-- so a new table or policy cannot quietly bring them back.
--
-- auth_rls_initplan: a bare auth.uid() in a policy is re-evaluated for every
-- row; (SELECT auth.uid()) is an InitPlan, evaluated once per statement.
-- Postgres deparses the wrapped form as "( SELECT auth.uid() AS uid)", so a
-- policy is clean when it has as many wrapped calls as calls. purchases and
-- user_gems are included: 20261205200000_perf_advisor_money_rls.sql wrapped
-- them too.
--
-- unindexed_foreign_keys: every FK's columns lead some index on its table,
-- so a parent delete or a "my rows" lookup is an index scan. That includes
-- purchases.user_id.
--
-- multiple_permissive_policies: two permissive policies with the same
-- table, command and role list. FOR ALL overlapping a specific command is
-- not what this count sees; those tables have a single policy, so the
-- count still holds.
DO $$
DECLARE
  bad TEXT;
BEGIN
  SELECT string_agg(format('%I.%I', tablename, policyname), ', ' ORDER BY tablename, policyname) INTO bad
  FROM pg_policies,
       LATERAL (SELECT coalesce(qual, '') || ' ' || coalesce(with_check, '') AS expr) e
  WHERE schemaname = 'public'
    AND (SELECT count(*) FROM regexp_matches(e.expr, 'auth\.(uid|jwt|role)\(\)', 'g'))
        <> (SELECT count(*) FROM regexp_matches(e.expr, 'SELECT auth\.(uid|jwt|role)\(\)', 'g'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'policies call auth.uid()/jwt()/role() per row; wrap them as (SELECT auth.uid()): %', bad;
  END IF;

  SELECT string_agg(format('%I %s %s', tablename, cmd, roles::text), ', ' ORDER BY tablename, cmd) INTO bad
  FROM (
    SELECT tablename, cmd, roles::text
    FROM pg_policies
    WHERE schemaname = 'public' AND permissive = 'PERMISSIVE'
    GROUP BY tablename, cmd, roles::text
    HAVING count(*) > 1
  ) dup;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'duplicate permissive policies for the same role and command: %', bad;
  END IF;

  SELECT string_agg(format('%s (%s)', c.conrelid::regclass, c.conname), ', ' ORDER BY c.conname) INTO bad
  FROM pg_constraint c
  WHERE c.contype = 'f'
    AND c.connamespace = 'public'::regnamespace
    AND NOT EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indrelid = c.conrelid
        AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
        AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey
    );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'foreign keys without a covering index: %', bad;
  END IF;
  RAISE NOTICE 'initplan and foreign-key index assertions passed';
END $$;
SQL

echo "==> Asserting rate limits and gem spends hold under overlap"
# The empty-row bypass only shows up when a second caller arrives while the
# first still holds the lock a fresh insert would not have taken. Hold that
# exact advisory key, then time a checkout: it has to wait. After the wait,
# five checkouts fill the window and the sixth is refused.
RATE_USER='d4d4d4d4-d4d4-44d4-84d4-d4d4d4d4d4d4'
SHIELD_USER='e5e5e5e5-e5e5-45e5-85e5-e5e5e5e5e5e5'
PACK_USER='f6f6f6f6-f6f6-46f6-86f6-f6f6f6f6f6f6'
"${PSQL[@]}" -c "INSERT INTO auth.users (id) VALUES ('$RATE_USER'), ('$SHIELD_USER'), ('$PACK_USER') ON CONFLICT DO NOTHING;"
"${PSQL[@]}" -c "INSERT INTO public.user_gems (user_id, gems) VALUES ('$SHIELD_USER', 100) ON CONFLICT (user_id) DO UPDATE SET gems = 100;"
"${PSQL[@]}" <<SQL
DO \$\$
DECLARE
  v_wins INTEGER;
  v_gems INTEGER;
  v_denied BOOLEAN;
  v_json JSONB;
  v_ticket UUID;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('consume_rate_limit', 'consume_push_hour')
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'a client role can EXECUTE a rate-limit helper';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'record_pack_win'
      AND pg_get_function_identity_arguments(p.oid) = ''
  ) THEN
    RAISE EXCEPTION 'record_pack_win() still counts a bare call';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$PACK_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.issue_reward_ticket('house');
  v_ticket := (v_json->>'ticket_id')::uuid;
  IF v_ticket IS NULL THEN RAISE EXCEPTION 'no house ticket: %', v_json; END IF;
  v_json := public.record_pack_win(v_ticket);
  IF v_json->>'reason' IS DISTINCT FROM 'early' THEN
    RAISE EXCEPTION 'an instant pack win was accepted: %', v_json;
  END IF;
  RESET ROLE;
  UPDATE public.reward_tickets
     SET created_at = pg_catalog.now() - INTERVAL '1 minute'
   WHERE id = v_ticket;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$PACK_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.record_pack_win(v_ticket);
  PERFORM public.record_pack_win(v_ticket);
  RESET ROLE;
  SELECT wins INTO v_wins FROM public.pack_wallet WHERE user_id = '$PACK_USER';
  IF v_wins IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a retried pack win counted % times', v_wins;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$PACK_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.issue_reward_ticket('house');
  v_ticket := (v_json->>'ticket_id')::uuid;
  IF v_ticket IS NULL THEN RAISE EXCEPTION 'no second house ticket: %', v_json; END IF;
  RESET ROLE;
  UPDATE public.reward_tickets
     SET created_at = pg_catalog.now() - INTERVAL '1 minute'
   WHERE id = v_ticket;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$PACK_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.record_pack_win(v_ticket);
  IF v_json->>'reason' IS DISTINCT FROM 'repeat' THEN
    RAISE EXCEPTION 'a second win inside 2 seconds was not collapsed: %', v_json;
  END IF;
  RESET ROLE;
  SELECT wins INTO v_wins FROM public.pack_wallet WHERE user_id = '$PACK_USER';
  IF v_wins IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a collapsed pack win counted % times', v_wins;
  END IF;
  UPDATE public.pack_wallet
     SET win_marked_at = pg_catalog.now() - INTERVAL '3 seconds'
   WHERE user_id = '$PACK_USER';
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$PACK_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.record_pack_win(v_ticket);
  RESET ROLE;
  SELECT wins INTO v_wins FROM public.pack_wallet WHERE user_id = '$PACK_USER';
  IF v_wins IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'a later pack win did not count (wins %)', v_wins;
  END IF;

  UPDATE public.user_gems SET gems = 10 WHERE user_id = '$SHIELD_USER';
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$SHIELD_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_denied := FALSE;
  BEGIN
    PERFORM public.buy_convenience('shield-short', 'streak_shield');
  EXCEPTION WHEN SQLSTATE 'PT403' THEN
    v_denied := TRUE;
  END;
  RESET ROLE;
  IF NOT v_denied THEN RAISE EXCEPTION 'a 15-gem shield was sold for 10 gems'; END IF;
  SELECT gems INTO v_gems FROM public.user_gems WHERE user_id = '$SHIELD_USER';
  IF v_gems IS DISTINCT FROM 10 THEN
    RAISE EXCEPTION 'a refused shield moved the balance to %', v_gems;
  END IF;
  UPDATE public.user_gems SET gems = 100 WHERE user_id = '$SHIELD_USER';

  -- One nonce is one receipt. A shortcut cannot replay as a pack, or the
  -- other way round.
  INSERT INTO public.user_gems (user_id, gems) VALUES ('$RATE_USER', 40)
  ON CONFLICT (user_id) DO UPDATE SET gems = 40;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', '$RATE_USER', 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.buy_convenience('shared-nonce-1', 'quest_reroll');
  v_denied := FALSE;
  BEGIN
    PERFORM public.settle_pack_open('shared-nonce-1', 'regular');
  EXCEPTION WHEN invalid_parameter_value THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN RAISE EXCEPTION 'a shortcut nonce opened a pack'; END IF;
  PERFORM public.settle_pack_open('shared-nonce-2', 'regular');
  v_denied := FALSE;
  BEGIN
    PERFORM public.buy_convenience('shared-nonce-2', 'quest_reroll');
  EXCEPTION WHEN invalid_parameter_value THEN
    v_denied := TRUE;
  END;
  RESET ROLE;
  IF NOT v_denied THEN RAISE EXCEPTION 'a pack nonce bought a shortcut'; END IF;
END \$\$;
SQL

"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'rate-holder';
BEGIN;
SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtext('rate:' || '$RATE_USER'),
  pg_catalog.hashtext('checkout')
);
SELECT pg_sleep(4);
COMMIT;
SQL
RATE_HOLDER=$!
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  locked=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'rate-holder' AND query LIKE '%pg_sleep%';")
  if [ "$locked" = "1" ]; then break; fi
  sleep 0.1
done
if [ "$locked" != "1" ]; then
  echo "    FAIL rate-limit holder never reached its sleep" >&2
  wait "$RATE_HOLDER" || true
  exit 1
fi
RATE_MS=$(python3 - <<PY
import subprocess, time
sql = """
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$RATE_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.check_rate_limit('checkout');
COMMIT;
"""
start = time.monotonic()
run = subprocess.run(["psql", "$DB", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], input=sql, text=True, capture_output=True)
elapsed = time.monotonic() - start
print(f"{elapsed:.3f}")
if run.returncode != 0:
    raise SystemExit(run.stderr)
PY
)
python3 - <<PY
elapsed = float("$RATE_MS")
if elapsed < 1.5:
    raise SystemExit(f"checkout did not wait on the empty-row lock ({elapsed:.3f}s)")
PY
wait "$RATE_HOLDER"
RATE_FILL=$("${PSQL[@]}" -tA <<SQL | tail -n 1
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$RATE_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT (
  public.check_rate_limit('checkout')
  AND public.check_rate_limit('checkout')
  AND public.check_rate_limit('checkout')
  AND public.check_rate_limit('checkout')
  AND NOT public.check_rate_limit('checkout')
)::text;
COMMIT;
SQL
)
if [ "$RATE_FILL" != "true" ]; then
  echo "    FAIL checkout window was not 5 after the waited first call (got $RATE_FILL)" >&2
  exit 1
fi
echo "    ok   a second checkout waited, and the sixth in the window was refused"

# Overlapping streak shields. The first purchase holds its transaction open.
# The second must wait, then be refused, and the balance moves by 15 once.
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'shield-holder';
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$SHIELD_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.buy_convenience('shield-race-a', 'streak_shield');
RESET ROLE;
SELECT pg_sleep(4);
COMMIT;
SQL
SHIELD_HOLDER=$!
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  holding=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'shield-holder' AND query LIKE '%pg_sleep%';")
  if [ "$holding" = "1" ]; then break; fi
  sleep 0.1
done
if [ "$holding" != "1" ]; then
  echo "    FAIL shield holder never reached its sleep" >&2
  wait "$SHIELD_HOLDER" || true
  exit 1
fi
SHIELD_B=$("${PSQL[@]}" -v ON_ERROR_STOP=1 -q -t -A <<SQL 2>&1 || true
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$SHIELD_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.buy_convenience('shield-race-b', 'streak_shield');
COMMIT;
SQL
)
wait "$SHIELD_HOLDER"
SHIELD_GEMS=$("${PSQL[@]}" -tA -c "SELECT gems FROM public.user_gems WHERE user_id = '$SHIELD_USER';")
SHIELD_USED=$("${PSQL[@]}" -tA -c "SELECT used FROM public.convenience_uses WHERE user_id = '$SHIELD_USER' AND sku = 'streak_shield';")
if [ "$SHIELD_GEMS" != "85" ] || [ "$SHIELD_USED" != "1" ] || ! grep -q 'daily cap' <<<"$SHIELD_B"; then
  echo "    FAIL overlapping shields: gems=$SHIELD_GEMS used=$SHIELD_USED second=$SHIELD_B" >&2
  exit 1
fi
echo "    ok   the second shield waited and was not charged"

# Overlapping pack nonce. The waiter must replay the stored roll, not error
# and not open a second pack.
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'pack-holder';
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$PACK_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.settle_pack_open('race-nonce-1', 'regular');
RESET ROLE;
SELECT pg_sleep(4);
COMMIT;
SQL
PACK_HOLDER=$!
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  holding=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'pack-holder' AND query LIKE '%pg_sleep%';")
  if [ "$holding" = "1" ]; then break; fi
  sleep 0.1
done
if [ "$holding" != "1" ]; then
  echo "    FAIL pack holder never reached its sleep" >&2
  wait "$PACK_HOLDER" || true
  exit 1
fi
PACK_B=$("${PSQL[@]}" -v ON_ERROR_STOP=1 -q -t -A <<SQL 2>&1 || true
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$PACK_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.settle_pack_open('race-nonce-1', 'regular')->>'replay';
COMMIT;
SQL
)
wait "$PACK_HOLDER"
PACK_OPENS=$("${PSQL[@]}" -tA -c "SELECT opens FROM public.pack_wallet WHERE user_id = '$PACK_USER';")
PACK_RECEIPTS=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM public.pack_receipts WHERE user_id = '$PACK_USER' AND nonce = 'race-nonce-1';")
PACK_B=$(printf '%s\n' "$PACK_B" | tail -n 1)
if [ "$PACK_B" != "true" ] || [ "$PACK_OPENS" != "1" ] || [ "$PACK_RECEIPTS" != "1" ]; then
  echo "    FAIL overlapping pack nonce: replay=$PACK_B opens=$PACK_OPENS receipts=$PACK_RECEIPTS" >&2
  exit 1
fi
echo "    ok   an overlapping pack nonce replayed the stored roll"

echo "==> Asserting reward tickets, retention evidence, and live brawl settlement"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_house UUID := 'd0d0d0d0-d0d0-40d0-80d0-d0d0d0d0d0d0';
  v_other UUID := 'e1e1e1e1-e1e1-41e1-81e1-e1e1e1e1e1e1';
  v_win   UUID := 'f2f2f2f2-f2f2-42f2-82f2-f2f2f2f2f2f2';
  v_lose  UUID := 'a3a3a3a3-a3a3-43a3-83a3-a3a3a3a3a3a3';
  v_match UUID := 'b4b4b4b4-b4b4-44b4-84b4-b4b4b4b4b4b4';
  v_json  JSONB;
  v_ticket UUID;
  v_wins  INTEGER;
  v_pvp   INTEGER;
  v_fresh BOOLEAN;
  v_denied BOOLEAN;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_house), (v_other), (v_win), (v_lose) ON CONFLICT DO NOTHING;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('issue_reward_ticket', 'record_pack_win', 'close_reward_ticket', 'claim_retention_mark')
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'anon can execute a reward function';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('retention_earned', 'pvp_settle')
      AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'authenticated can execute a server-only reward helper';
  END IF;

  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT 1 FROM public.reward_tickets;
    RAISE EXCEPTION 'authenticated read reward_tickets';
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'reward_tickets are readable'; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_house::text, 'role', 'authenticated')::text, true);
  v_json := public.issue_reward_ticket('house');
  v_ticket := (v_json->>'ticket_id')::uuid;
  UPDATE public.reward_tickets SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_ticket;
  PERFORM public.close_reward_ticket(v_ticket);
  v_json := public.record_pack_win(v_ticket);
  IF v_json->>'reason' IS DISTINCT FROM 'spent' THEN
    RAISE EXCEPTION 'a closed ticket still counted as a win: %', v_json;
  END IF;
  SELECT COALESCE((SELECT wins FROM public.pack_wallet WHERE user_id = v_house), 0) INTO v_wins;
  IF v_wins IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a closed ticket moved wins to %', v_wins; END IF;

  v_json := public.issue_reward_ticket('house');
  v_ticket := (v_json->>'ticket_id')::uuid;
  UPDATE public.reward_tickets SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_ticket;
  INSERT INTO public.pack_wallet (user_id, wins, reward_wins_today, reward_wins_day, win_marked_at)
  VALUES (
    v_house, 0, 48,
    (pg_catalog.now() AT TIME ZONE 'utc')::date,
    pg_catalog.now() - INTERVAL '1 hour'
  )
  ON CONFLICT (user_id) DO UPDATE SET
    wins = 0,
    reward_wins_today = 48,
    reward_wins_day = EXCLUDED.reward_wins_day,
    win_marked_at = EXCLUDED.win_marked_at;
  v_json := public.record_pack_win(v_ticket);
  IF (v_json->>'counted')::boolean IS NOT FALSE OR v_json->>'reason' IS DISTINCT FROM 'capped' THEN
    RAISE EXCEPTION 'the 49th pack win of the day was counted: %', v_json;
  END IF;
  SELECT wins INTO v_wins FROM public.pack_wallet WHERE user_id = v_house;
  IF v_wins IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a capped pack win moved wins to %', v_wins; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other::text, 'role', 'authenticated')::text, true);
  v_json := public.record_pack_win(v_ticket);
  IF v_json->>'reason' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'another account redeemed the ticket: %', v_json;
  END IF;

  -- A full legendary set in the server ledger can be starred. Commons cannot.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_house::text, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.claim_retention_mark('star_legendary');
    RAISE EXCEPTION 'an empty legendary set was starred';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_house, c.id FROM public.pack_catalog c
  WHERE c.rarity = 'legendary' AND public.pack_card_in_pool(c.id);
  SELECT public.claim_retention_mark('star_legendary') INTO v_fresh;
  IF v_fresh IS NOT TRUE THEN RAISE EXCEPTION 'a complete legendary set was refused'; END IF;

  -- Live brawl: too fast, then agreed, then the same result does not pay twice.
  INSERT INTO public.pvp_matches (
    id, kind, status, version, seed, state, setup, rules, state_hash,
    winner_seat, finish_reason, created_at
  ) VALUES (
    v_match, 'friend', 'finished', 2, 1,
    '{"winner":"a","reason":"hp"}'::jsonb,
    '{}'::jsonb, '{}'::jsonb, 'h',
    'a', 'hp', pg_catalog.now()
  );
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_match, v_win, 'a', 1000, 'Ada'),
    (v_match, v_lose, 'b', 1000, 'Bea');
  INSERT INTO public.pvp_actions (match_id, action_id, user_id, turn_number, version, intent)
  VALUES (v_match, gen_random_uuid(), v_win, 1, 1, '{"type":"end"}'::jsonb);

  v_json := public.pvp_settle(v_match, '{"winner":"a"}'::jsonb, 'hp');
  IF v_json->>'error' IS DISTINCT FROM 'early' THEN
    RAISE EXCEPTION 'an instant brawl was paid: %', v_json;
  END IF;
  v_json := public.pvp_settle(v_match, '{"winner":"b"}'::jsonb, 'hp');
  IF v_json->>'error' IS DISTINCT FROM 'disagree' THEN
    RAISE EXCEPTION 'a disagreeing winner was accepted: %', v_json;
  END IF;
  UPDATE public.pvp_matches SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_match;
  v_json := public.pvp_settle(v_match, '{"winner":"a"}'::jsonb, 'hp');
  IF (v_json->>'ok') IS DISTINCT FROM 'true' OR (v_json->>'winner_delta')::int <> 12 THEN
    RAISE EXCEPTION 'an agreed brawl did not pay +12: %', v_json;
  END IF;
  v_json := public.pvp_settle(v_match, '{"winner":"a"}'::jsonb, 'hp');
  IF (v_json->>'winner_delta')::int <> 12 THEN
    RAISE EXCEPTION 'a second settle changed the receipt: %', v_json;
  END IF;
  SELECT pvp_wins INTO v_pvp FROM public.ladder_players WHERE user_id = v_win;
  IF v_pvp IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the brawl paid % times', v_pvp; END IF;

  RAISE NOTICE 'reward proof assertions passed';
END $$;
SQL

echo "==> Migrations apply cleanly and the security properties hold"

# Every card the client can roll has a catalog row. A future set that is
# only in the client fails here until its migration adds the rows.
client_ids="$(node --input-type=module <<'NODE'
import { readFileSync, readdirSync } from 'node:fs';
const files = ['src/stores/gameStore.js', ...readdirSync('src/data').map((n) => `src/data/${n}`)];
const ids = new Set();
const pat = /\{\s*id:\s*(\d+|'[^']+')[\s\S]*?rarity:\s*'(\w+)'/g;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(pat)) ids.add(m[1].replace(/'/g, ''));
}
process.stdout.write([...ids].sort().join('\n'));
NODE
)"
server_ids="$(psql "$DB" -tA -c "SELECT id FROM public.pack_catalog ORDER BY id")"
missing="$(comm -23 <(printf '%s\n' "$client_ids") <(printf '%s\n' "$server_ids"))"
client_count="$(printf '%s\n' "$client_ids" | grep -c .)"
server_count="$(psql "$DB" -tA -c "SELECT count(*) FROM public.pack_catalog")"
if [ "$client_count" -ne 140 ] || [ "$server_count" -ne 140 ]; then
  echo "pack_catalog should hold all 140 client card ids (client ${client_count}, server ${server_count})" >&2
  exit 1
fi
if [ -n "$missing" ]; then
  echo "pack_catalog is missing client card ids:" >&2
  printf '%s\n' "$missing" >&2
  exit 1
fi
echo "==> pack_catalog holds all 140 client card ids"
