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

-- What hosted Supabase installs for Realtime, and only what the migrations
-- touch: the messages table the private-channel policies attach to, and
-- realtime.topic(), which names the topic of the connection being served (a
-- setting here, which the assertions choose). Without them the DO block in
-- 20261110140000_social_links.sql returns at once, the presence policies are
-- never created, and nothing here ever ran them: one called a function the
-- signed-in role may not execute, so no player could join a presence channel.
CREATE SCHEMA IF NOT EXISTS realtime;
CREATE TABLE IF NOT EXISTS realtime.messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  topic       TEXT NOT NULL,
  extension   TEXT NOT NULL,
  payload     JSONB,
  event       TEXT,
  private     BOOLEAN DEFAULT FALSE,
  inserted_at TIMESTAMP NOT NULL DEFAULT now()
);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION realtime.topic() RETURNS TEXT LANGUAGE sql STABLE AS $fn$
  SELECT nullif(current_setting('realtime.topic', true), '')
$fn$;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;
GRANT SELECT, INSERT ON realtime.messages TO authenticated;
GRANT EXECUTE ON FUNCTION realtime.topic() TO anon, authenticated, service_role;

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
  --     5 per window, the 6th win in one window must not land. The 20-second
  --     gap between counted results (20261212110200) would drop calls 2 to 6
  --     before this limit is ever reached, so the gap's row is aged out between
  --     the calls: what is asserted here is still the per-minute limit alone.
  --     The gap and the daily ceiling have their own assertions further down.
  FOR i IN 1..6 LOOP
    PERFORM public.sync_battle_result(true, 0, 0, 0);
    UPDATE public.rate_limits SET window_start = window_start - interval '1 minute'
    WHERE user_id = uid AND action_type = 'battle_result_gap';
  END LOOP;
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

  -- A dispute won for a sale whose account is gone. purchases.user_id is ON
  -- DELETE SET NULL and delete_my_account keeps the sale, so there is no
  -- balance to put the gems back into. The restore used to INSERT into
  -- user_gems with a NULL user (23502): the webhook answered 500, Stripe
  -- retried a won dispute for days, and the row went on saying the money was
  -- lost. It now has nothing to credit, and says the sale stands.
  DECLARE
    v_gone    UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002';
    v_gone2   UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0003';
    v_owner   UUID;
    v_status  TEXT;
    v_figure  INTEGER;
    v_before  BIGINT;
    v_after   BIGINT;
  BEGIN
    INSERT INTO auth.users(id) VALUES (v_gone) ON CONFLICT DO NOTHING;
    SELECT fulfill_gem_purchase(v_gone, 'gems_medium', 160, 'cs_check_gone', 799, 'pi_check_gone') INTO v_out;
    IF v_out <> 'credited' THEN RAISE EXCEPTION 'the sale of the leaving buyer was not credited (%)', v_out; END IF;
    SELECT reverse_gem_purchase('pi_check_gone', 'disputed') INTO v_out;
    IF v_out <> 'reversed' THEN RAISE EXCEPTION 'the leaving buyer''s dispute was not reversed (%)', v_out; END IF;

    -- The buyer deletes the account, as themselves, then the server is the
    -- caller again.
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_gone::text, 'role', 'authenticated')::text, true);
    PERFORM public.delete_my_account();
    PERFORM set_config('request.jwt.claims', '', true);
    SELECT user_id, status, gems_reversed INTO v_owner, v_status, v_figure
    FROM purchases WHERE stripe_session_id = 'cs_check_gone';
    IF NOT FOUND OR v_owner IS NOT NULL OR v_status <> 'disputed' OR v_figure IS DISTINCT FROM 160 THEN
      RAISE EXCEPTION 'setup: the sale should outlive its account as a disputed row with no owner (found=%, owner=%, status=%, gems_reversed=%)',
        FOUND, v_owner, v_status, v_figure;
    END IF;

    SELECT COALESCE(sum(gems), 0) INTO v_before FROM user_gems;
    SELECT restore_gem_purchase('pi_check_gone') INTO v_out;
    SELECT COALESCE(sum(gems), 0) INTO v_after FROM user_gems;
    SELECT user_id, status, gems_reversed INTO v_owner, v_status, v_figure
    FROM purchases WHERE stripe_session_id = 'cs_check_gone';
    IF v_out <> 'restored' THEN
      RAISE EXCEPTION 'a won dispute for a deleted account was not restored (out=%)', v_out;
    END IF;
    IF v_status <> 'completed' OR v_figure IS NOT NULL OR v_owner IS NOT NULL THEN
      RAISE EXCEPTION 'the restored sale was not reset (status=%, gems_reversed=%, owner=%)', v_status, v_figure, v_owner;
    END IF;
    IF v_after <> v_before THEN
      RAISE EXCEPTION 'a restore with no account to credit moved gems anyway (% -> %)', v_before, v_after;
    END IF;

    -- A replay is a no-op, as for any other restore.
    SELECT restore_gem_purchase('pi_check_gone') INTO v_out;
    IF v_out <> 'not_reversed' THEN
      RAISE EXCEPTION 'a replayed restore of a deleted account''s sale answered % (expected not_reversed)', v_out;
    END IF;

    -- The other order: the account is deleted first and the dispute arrives
    -- after. There is no balance to take from, so the reversal takes nothing
    -- (a figure of 0, not NULL: a restore reads NULL as the whole bundle), moves
    -- no one else's gems, and the win that follows puts nothing anywhere.
    INSERT INTO auth.users(id) VALUES (v_gone2) ON CONFLICT DO NOTHING;
    SELECT fulfill_gem_purchase(v_gone2, 'gems_medium', 160, 'cs_check_gone2', 799, 'pi_check_gone2') INTO v_out;
    IF v_out <> 'credited' THEN RAISE EXCEPTION 'the sale of the second leaving buyer was not credited (%)', v_out; END IF;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_gone2::text, 'role', 'authenticated')::text, true);
    PERFORM public.delete_my_account();
    PERFORM set_config('request.jwt.claims', '', true);

    SELECT COALESCE(sum(gems), 0) INTO v_before FROM user_gems;
    SELECT reverse_gem_purchase('pi_check_gone2', 'disputed') INTO v_out;
    SELECT COALESCE(sum(gems), 0) INTO v_after FROM user_gems;
    SELECT user_id, status, gems_reversed INTO v_owner, v_status, v_figure
    FROM purchases WHERE stripe_session_id = 'cs_check_gone2';
    IF v_out <> 'reversed' OR v_owner IS NOT NULL OR v_status <> 'disputed' OR v_figure IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'a dispute after the account was deleted did not record that it took nothing (out=%, owner=%, status=%, gems_reversed=%)',
        v_out, v_owner, v_status, v_figure;
    END IF;
    IF v_after <> v_before THEN
      RAISE EXCEPTION 'a reversal with no account to debit moved gems anyway (% -> %)', v_before, v_after;
    END IF;
    SELECT restore_gem_purchase('pi_check_gone2') INTO v_out;
    SELECT COALESCE(sum(gems), 0) INTO v_after FROM user_gems;
    SELECT status, gems_reversed INTO v_status, v_figure
    FROM purchases WHERE stripe_session_id = 'cs_check_gone2';
    IF v_out <> 'restored' OR v_status <> 'completed' OR v_figure IS NOT NULL OR v_after <> v_before THEN
      RAISE EXCEPTION 'a won dispute after the account was deleted was not put back cleanly (out=%, status=%, gems_reversed=%, gems % -> %)',
        v_out, v_status, v_figure, v_before, v_after;
    END IF;
  END;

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

  -- In step: base 1 lands as rev 2. The level claim is above the anchor and
  -- no battle has been counted, so the stored level stays 3.
  r := public.put_player_save('{"level": 4}'::jsonb, 1);
  IF NOT (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'a write from the current rev was not accepted: %', r;
  END IF;
  IF r->'save'->>'level' <> '3' THEN
    RAISE EXCEPTION 'a level the server cannot explain was stored: %', r->'save'->>'level';
  END IF;

  -- Stale: base 1 again, now that the save is at 2. Refused, reporting 2.
  r := public.put_player_save('{"level": 5}'::jsonb, 1);
  IF (r->>'ok')::BOOLEAN OR (r->>'rev')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'a write from a stale rev was not refused with the current rev: %', r;
  END IF;
  r := public.get_player_save();
  -- Level 4 is not a grant. The anchored level stays 3.
  IF r->'save'->>'level' <> '3' OR (r->>'rev')::BIGINT <> 2 THEN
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
  IF v_rev <> 3 OR v_save->>'level' <> '3' OR v_save ? 'who' OR NOT (v_save ? 'blob') THEN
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

echo "==> Asserting server-authoritative save economy (clamp, tamper log, rate limit)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_c UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3';
  r JSONB;
  v_rev BIGINT;
  v_hits INTEGER := 0;
  v_blocked BOOLEAN := false;
  v_audits INTEGER;
  i INTEGER;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_c) ON CONFLICT DO NOTHING;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  r := public.put_player_save(jsonb_build_object(
    'coins', 100, 'gems', 10, 'level', 1, 'xp', 0,
    'ownedCards', jsonb_build_array(1, 2, 3),
    'playerName', 'Honest',
    'lastLoginDate', 'Mon Dec 14 2026'
  ), 0);
  IF NOT (r->>'ok')::boolean OR (r->'save'->>'coins')::int <> 100 OR (r->'save'->>'level')::int <> 1 THEN
    RAISE EXCEPTION 'an honest first save was not anchored: %', r;
  END IF;
  v_rev := (r->>'rev')::bigint;

  -- Inflated coins get a day's allowance and no more. The name on the same
  -- upload is kept.
  r := public.put_player_save(jsonb_build_object(
    'coins', 999999, 'gems', 10, 'level', 1, 'xp', 0,
    'ownedCards', jsonb_build_array(1, 2, 3),
    'playerName', 'Still Honest'
  ), v_rev);
  IF NOT (r->>'ok')::boolean OR (r->'save'->>'coins')::int <> 100100 THEN
    RAISE EXCEPTION 'inflated coins were stored: %', r->'save'->>'coins';
  END IF;
  IF (r->>'clamped')::boolean IS NOT TRUE OR r->'save'->>'playerName' <> 'Still Honest' THEN
    RAISE EXCEPTION 'a clamped save dropped an honest field or hid the notice: %', r;
  END IF;
  v_rev := (r->>'rev')::bigint;

  -- Injected card, inflated XP, future claim date.
  r := public.put_player_save(jsonb_build_object(
    'coins', 100, 'level', 40, 'xp', 0,
    'ownedCards', jsonb_build_array(1, 2, 3, 999),
    'lastLoginDate', 'Wed Dec 15 2099',
    'playerName', 'Still Honest'
  ), v_rev);
  IF (r->'save'->>'level')::int > 12        -- 25,000 XP, a day's allowance
     OR r->'save'->>'lastLoginDate' = 'Wed Dec 15 2099'
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_array_elements_text(COALESCE(r->'save'->'ownedCards', '[]'::jsonb)) AS card(id)
       WHERE card.id = '999'
     ) THEN
    RAISE EXCEPTION 'xp, cards or a future stamp were trusted: %', r->'save';
  END IF;
  v_rev := (r->>'rev')::bigint;

  -- Forged integrity mac and a replayed economy revision are logged, not applied.
  r := public.put_player_save(jsonb_build_object(
    'coins', 100, 'level', 1, 'economyMac', 'forged', 'economyRev', 0,
    'playerName', 'Still Honest'
  ), v_rev);
  IF NOT (r->>'ok')::boolean OR (r->'save'->>'coins')::int <> 100 THEN
    RAISE EXCEPTION 'a forged mac changed the till: %', r;
  END IF;
  v_rev := (r->>'rev')::bigint;

  -- Stale save revision writes nothing.
  r := public.put_player_save(jsonb_build_object('coins', 100, 'level', 1), 1);
  IF (r->>'ok')::boolean OR (r->>'rev')::bigint <> v_rev THEN
    RAISE EXCEPTION 'a replayed old revision was accepted: %', r;
  END IF;

  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM public.save_tamper_log WHERE user_id = v_c AND reason = 'economy') THEN
    RAISE EXCEPTION 'an inflated save was not logged';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.save_tamper_log WHERE user_id = v_c AND reason = 'timestamp') THEN
    RAISE EXCEPTION 'a future stamp was not logged';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.save_tamper_log WHERE user_id = v_c AND reason = 'integrity') THEN
    RAISE EXCEPTION 'a forged integrity mac was not logged';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.save_tamper_log WHERE user_id = v_c AND reason = 'replay') THEN
    RAISE EXCEPTION 'a replayed economy revision was not logged';
  END IF;
  IF has_table_privilege('authenticated', 'public.save_tamper_log', 'SELECT')
     OR has_table_privilege('authenticated', 'public.economy_wallet', 'SELECT')
     OR has_table_privilege('authenticated', 'public.economy_mac_key', 'SELECT') THEN
    RAISE EXCEPTION 'a client role can read the economy ledger or its key';
  END IF;

  -- A server coin grant raises the ceiling. The device can upload it once.
  INSERT INTO public.players (user_id, coins) VALUES (v_c, 40)
  ON CONFLICT (user_id) DO UPDATE SET coins = 40;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  r := public.put_player_save(jsonb_build_object(
    'coins', 140, 'level', 1, 'playerName', 'Still Honest'
  ), v_rev);
  IF NOT (r->>'ok')::boolean OR (r->'save'->>'coins')::int <> 140 THEN
    RAISE EXCEPTION 'a ledger coin grant was refused: %', r->'save'->>'coins';
  END IF;
  v_rev := (r->>'rev')::bigint;

  -- Spent coins do not come back, now that the day's allowance is used.
  r := public.put_player_save(jsonb_build_object('coins', 90, 'level', 1), v_rev);
  IF (r->'save'->>'coins')::int <> 90 THEN
    RAISE EXCEPTION 'a spend was refused: %', r->'save'->>'coins';
  END IF;
  v_rev := (r->>'rev')::bigint;
  r := public.put_player_save(jsonb_build_object('coins', 140, 'level', 1), v_rev);
  IF (r->'save'->>'coins')::int <> 90 THEN
    RAISE EXCEPTION 'a spent balance was restored: %', r->'save'->>'coins';
  END IF;
  v_rev := (r->>'rev')::bigint;

  -- Old client: no mac, no economyRev, a partial save keeps the till.
  r := public.put_player_save(jsonb_build_object('playerName', 'Old Client'), v_rev);
  IF (r->>'clamped')::boolean IS TRUE OR (r->'save'->>'coins')::int <> 90
     OR r->'save'->>'playerName' <> 'Old Client' THEN
    RAISE EXCEPTION 'an old client partial save was not fail-safe: %', r;
  END IF;
  v_rev := (r->>'rev')::bigint;

  FOR i IN 1..40 LOOP
    BEGIN
      r := public.put_player_save(jsonb_build_object('playerName', 'Busy', 'coins', 90, 'level', 1), v_rev);
      IF (r->>'ok')::boolean THEN
        v_hits := v_hits + 1;
        v_rev := (r->>'rev')::bigint;
      END IF;
    EXCEPTION WHEN SQLSTATE 'PT429' THEN
      v_blocked := true;
      EXIT;
    END;
  END LOOP;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'save writes were not rate limited (% landed)', v_hits;
  END IF;
  BEGIN
    PERFORM public.put_player_save(jsonb_build_object('coins', 90, 'level', 1), v_rev);
    RAISE EXCEPTION 'a write over the rate limit was accepted';
  EXCEPTION WHEN SQLSTATE 'PT429' THEN
    NULL;
  END;
  r := public.get_player_save();
  IF (r->>'rev')::bigint <> v_rev OR (r->'save'->>'coins')::int <> 90 THEN
    RAISE EXCEPTION 'a rate-limited write changed the save: %', r;
  END IF;

  RESET ROLE;
  RAISE NOTICE 'server save economy assertions passed';
END $$;
SQL

echo "==> Asserting the save allowance BEHAVIOUR (rewards kept, a daily cap, gem books that follow the save)"
"${PSQL[@]}" <<'SQL'
-- One upload over the last: what `p_over` changes, on the save as it was sent.
CREATE FUNCTION pg_temp.send(INOUT p_sent JSONB, p_over JSONB, OUT r JSONB) LANGUAGE plpgsql AS $$
BEGIN
  p_sent := p_sent || p_over;
  r := public.put_player_save(p_sent, (public.get_player_save()->>'rev')::bigint);
  IF NOT (r->>'ok')::boolean THEN RAISE EXCEPTION 'an upload was refused: %', r; END IF;
END $$;

DO $$
DECLARE
  v_u    UUID := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4';
  v_sent JSONB;
  v_want JSONB;
  v_got  JSONB;
  r      JSONB;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_u) ON CONFLICT DO NOTHING;
  INSERT INTO public.players(user_id, coins) VALUES (v_u, 0) ON CONFLICT (user_id) DO UPDATE SET coins = 0;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_u::text, 'role', 'authenticated')::text, true);

  v_sent := '{"coins": 100, "gems": 10, "gemDebt": 0, "lastSyncedServerGems": 0, "pendingGemCharges": [],
    "level": 10, "xp": 0, "seasonXP": 0, "cardPacks": 0, "premiumPacks": 0, "legendaryPacks": 0,
    "ownedCards": [1, 2, 3], "cardStars": {}, "unlockedCosmetics": [], "claimedPlaques": [],
    "instantOpen": false, "decksUnlocked": false, "hasBattlePassPremium": false, "writeId": "tablet1-1"}'::jsonb;
  r := public.put_player_save(v_sent, 0);
  IF NOT (r->>'ok')::boolean THEN RAISE EXCEPTION 'the first save was refused: %', r; END IF;

  -- Rewards no ledger has are kept, all of them, and read back as they were.
  v_want := jsonb_build_object('writeId', 'phone1-1', 'coins', 1000, 'gems', 45, 'xp', 60, 'seasonXP', 700,
    'cardPacks', 2, 'premiumPacks', 1, 'legendaryPacks', 1, 'ownedCards', '[1, 2, 3, 66, "ck-top-up"]'::jsonb,
    'cardStars', '{"1": 2}'::jsonb, 'unlockedCosmetics', '["gold-border"]'::jsonb,
    'claimedPlaques', '["plaque_10"]'::jsonb, 'instantOpen', true, 'hasBattlePassPremium', true,
    'coinDoublerExpiresAt', floor(extract(epoch FROM now()) * 1000)::bigint + 7200000);
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, v_want);
  v_got := public.get_player_save();
  IF NOT (r->'save') @> v_want OR NOT (v_got->'save') @> v_want OR (r->>'clamped')::boolean THEN
    RAISE EXCEPTION 'earned rewards were dropped: put % get %', r, v_got;
  END IF;
  IF (v_got->>'gems_settled')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'the save does not say its gems are settled'; END IF;

  -- What is no reward is not: a star on a card not owned, a plaque above the
  -- level, a cosmetic that is no id.
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"cardStars": {"1": 2, "77": 3}, "claimedPlaques": ["plaque_10", "plaque_50"], "unlockedCosmetics": ["gold-border", "<b>"]}');
  IF r->'save'->'cardStars' <> '{"1": 2}' OR r->'save'->'claimedPlaques' <> '["plaque_10"]'
     OR r->'save'->'unlockedCosmetics' <> '["gold-border"]' OR NOT (r->>'clamped')::boolean THEN
    RAISE EXCEPTION 'something that is no reward was stored: %', r->'save';
  END IF;
  v_sent := v_sent || '{"cardStars": {"1": 2}, "claimedPlaques": ["plaque_10"], "unlockedCosmetics": ["gold-border"]}';

  -- Coins the ledger paid and the device has spent are not paid again.
  UPDATE public.players SET coins = coins + 60 WHERE user_id = v_u;
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"coins": 900}');
  IF public.get_player_save()->'save'->>'coins' <> '900' THEN
    RAISE EXCEPTION 'spent coins came back on a read: %', public.get_player_save()->'save'->>'coins';
  END IF;

  -- A purchase: the next reader has it, once, with a mark that says so. The
  -- largest bundle is no stranger to it.
  INSERT INTO public.user_gems(user_id, gems, total_purchased) VALUES (v_u, 3750, 3750);
  v_got := public.get_player_save()->'save';
  IF (v_got->>'gems')::int <> 3795 OR (v_got->>'lastSyncedServerGems')::int <> 3750 THEN
    RAISE EXCEPTION 'a purchase was not read with its mark: %', v_got;
  END IF;
  -- And the deck slot a first purchase brings: the mark says it is counted, so
  -- the device that reads this will not add it.
  IF v_got->>'bonusDeckSlot' <> 'true' THEN RAISE EXCEPTION 'a buyer''s deck slot was not read: %', v_got; END IF;

  -- What the server has sold is in the next read, not only after an upload. A
  -- doubler that has run out is not.
  IF v_got->>'storageUnlocked' = 'true' THEN RAISE EXCEPTION 'a shortcut nobody bought was read: %', v_got; END IF;
  INSERT INTO public.convenience_unlocks(user_id, storage) VALUES (v_u, true)
    ON CONFLICT (user_id) DO UPDATE SET storage = true;
  INSERT INTO public.coin_doubler_spans(user_id, nonce, starts_at, ends_at)
    VALUES (v_u, 'read-old', now() - interval '3 hours', now() - interval '2 hours');
  IF public.get_player_save()->'save'->'coinDoublerExpiresAt' IS DISTINCT FROM v_got->'coinDoublerExpiresAt' THEN
    RAISE EXCEPTION 'a doubler that had run out was read';
  END IF;
  INSERT INTO public.coin_doubler_spans(user_id, nonce, starts_at, ends_at)
    VALUES (v_u, 'read-new', now(), now() + interval '20 hours');
  v_got := public.get_player_save()->'save';
  IF v_got->>'storageUnlocked' <> 'true' OR v_got->>'decksUnlocked' = 'true' THEN
    RAISE EXCEPTION 'the shortcut sold is not the one read: %', v_got;
  END IF;
  IF (v_got->>'coinDoublerExpiresAt')::bigint IS DISTINCT FROM floor(date_part('epoch', now() + interval '20 hours') * 1000)::bigint THEN
    RAISE EXCEPTION 'a running doubler was not read: %', v_got;
  END IF;
  DELETE FROM public.convenience_unlocks WHERE user_id = v_u;
  DELETE FROM public.coin_doubler_spans WHERE user_id = v_u;

  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"gems": 3795, "lastSyncedServerGems": 3750}');
  v_got := public.get_player_save()->'save';
  IF (r->>'clamped')::boolean OR (v_got->>'gems')::int <> 3795 THEN
    RAISE EXCEPTION 'a credited purchase was refused or paid twice: %', v_got;
  END IF;

  -- A shortcut charged on the server after the save had paid for it, with
  -- another whose charge has not come: only the mark moves.
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"gems": 3665, "pendingGemCharges": [50, 80]}');
  UPDATE public.user_gems SET gems = 3670 WHERE user_id = v_u;
  v_got := public.get_player_save()->'save';
  IF (v_got->>'gems')::int <> 3665 OR (v_got->>'lastSyncedServerGems')::int <> 3670 OR v_got->'pendingGemCharges' <> '[50]' THEN
    RAISE EXCEPTION 'a charge the save had paid was taken again: %', v_got;
  END IF;

  -- A refund takes the gems, and what was spent of them is owed. Winning the
  -- dispute puts them back.
  UPDATE public.user_gems SET gems = 0 WHERE user_id = v_u;
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"gems": 165, "lastSyncedServerGems": 3670, "pendingGemCharges": []}');
  v_got := public.get_player_save()->'save';
  IF (v_got->>'gems')::int <> 0 OR (v_got->>'gemDebt')::int <> 3505 THEN
    RAISE EXCEPTION 'a refund was not taken back: %', v_got;
  END IF;
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"gems": 0, "gemDebt": 3505, "lastSyncedServerGems": 0}');
  UPDATE public.user_gems SET gems = 3670 WHERE user_id = v_u;
  v_got := public.get_player_save()->'save';
  IF (v_got->>'gems')::int <> 165 OR (v_got->>'gemDebt')::int <> 0 THEN
    RAISE EXCEPTION 'a won dispute did not come back through the debt: %', v_got;
  END IF;

  -- Books that forget the purchase, or the debt, do not mint gems past the
  -- day's allowance (35 of it went on the rewards above, 500 on the pass).
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"gems": 165, "gemDebt": 0, "lastSyncedServerGems": 0}');
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"gems": 3835, "lastSyncedServerGems": 0}');
  v_got := public.get_player_save()->'save';
  IF (v_got->>'gems')::int - (v_got->>'gemDebt')::int > 165 + 1500 OR NOT (r->>'clamped')::boolean THEN
    RAISE EXCEPTION 'forged gem books minted gems: %', v_got;
  END IF;

  -- Nor do gems that a made-up mark, debt or charge stands beside turn into
  -- coins and packs when the next upload is without them.
  FOR v_want IN SELECT * FROM jsonb_array_elements('[{"lastSyncedServerGems": 1000000}, {"gemDebt": 1000000}]') LOOP
    v_got := public.get_player_save()->'save';
    v_sent := v_sent || jsonb_build_object('gems', v_got->'gems', 'gemDebt', v_got->'gemDebt',
      'lastSyncedServerGems', v_got->'lastSyncedServerGems', 'pendingGemCharges', '[]'::jsonb, 'coins', 900, 'legendaryPacks', 1);
    SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{}');
    SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, v_want || jsonb_build_object('gems', (v_sent->>'gems')::int + 1000000));
    SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, jsonb_build_object('gems', v_got->'gems', 'gemDebt', 0,
      'lastSyncedServerGems', v_got->'lastSyncedServerGems', 'coins', 900, 'legendaryPacks', 40000));
    IF (r->'save'->>'legendaryPacks')::int > 501 THEN
      RAISE EXCEPTION 'made-up gems bought packs: %', r->'save'->>'legendaryPacks';
    END IF;
  END LOOP;
  UPDATE public.economy_wallet SET allow_day = NULL WHERE user_id = v_u;
  v_sent := v_sent || '{"legendaryPacks": 1}';

  -- The last write of each page, newest last, the account's first save among
  -- them.
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"writeId": "phone1-2"}');
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"writeId": "laptop1-1"}');
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"writeId": "laptop1-2"}');
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"writeId": "<b>"}');
  IF public.get_player_save()->'writes' <> '["tablet1-1", "phone1-2", "laptop1-2"]' THEN
    RAISE EXCEPTION 'the last writes are wrong: %', public.get_player_save()->'writes';
  END IF;
  -- So is the one on the account when this migration came, which no list had.
  UPDATE public.economy_wallet SET writes = '[]' WHERE user_id = v_u;
  UPDATE public.player_saves SET save = save || '{"writeId": "laptop1-3"}' WHERE user_id = v_u;
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"writeId": "phone1-3"}');
  IF public.get_player_save()->'writes' <> '["laptop1-3", "phone1-3"]' THEN
    RAISE EXCEPTION 'a write from before the list is not in it: %', public.get_player_save()->'writes';
  END IF;

  -- The allowance is a day's: it runs out, says so in the log, and is whole
  -- again tomorrow. (It was put back to whole just now.)
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"coins": 60000}');
  IF (r->'save'->>'coins')::int <> 60000 THEN RAISE EXCEPTION 'a day''s coins were refused: %', r->'save'->>'coins'; END IF;
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"coins": 120000}');
  IF (r->'save'->>'coins')::int NOT BETWEEN 99000 AND 101000 THEN
    RAISE EXCEPTION 'the day''s allowance did not hold: %', r->'save'->>'coins';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.save_tamper_log WHERE user_id = v_u AND reason = 'allowance' AND detail->'refused' ? 'coins') THEN
    RAISE EXCEPTION 'coins past the allowance were not logged';
  END IF;
  -- Cards that no receipt explains: twenty a day.
  v_want := (SELECT jsonb_agg(n) FROM generate_series(1, 40) AS n);
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, jsonb_build_object('ownedCards', (v_sent->'ownedCards') || v_want));
  IF jsonb_array_length(r->'save'->'ownedCards') <> 5 + 20 THEN
    RAISE EXCEPTION 'the day''s cards did not hold: %', r->'save'->'ownedCards';
  END IF;
  UPDATE public.economy_wallet SET allow_day = allow_day - 1 WHERE user_id = v_u;
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, '{"coins": 120000}');
  IF (r->'save'->>'coins')::int <> 120000 OR jsonb_array_length(r->'save'->'ownedCards') <> 42 THEN
    RAISE EXCEPTION 'a new day had no allowance: %', r->'save';
  END IF;

  -- A reset goes up as it is.
  v_want := '{"coins": 500, "level": 1, "xp": 0, "seasonXP": 0, "cardPacks": 0, "ownedCards": [1, 2],
    "cardStars": {}, "claimedPlaques": [], "hasBattlePassPremium": false}';
  SELECT * INTO v_sent, r FROM pg_temp.send(v_sent, v_want);
  IF NOT (public.get_player_save()->'save') @> v_want OR public.get_player_save()->'save'->'cardStars' <> '{}'
     OR jsonb_array_length(public.get_player_save()->'save'->'ownedCards') <> 2 THEN
    RAISE EXCEPTION 'a reset did not hold: %', public.get_player_save();
  END IF;

  RAISE NOTICE 'save allowance assertions passed';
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

echo "==> A mark asks for the level its reward hangs at now, not the number in its name"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_u   UUID := 'a73a73a7-3333-4333-8333-333333333373';
  v_row RECORD;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_u) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, level, total_damage_dealt) VALUES (v_u, 1, 200)
  ON CONFLICT (user_id) DO UPDATE SET level = 1, total_damage_dealt = 200;
  -- Twelve wins whose tickets have been pruned: only the wallet remembers them.
  INSERT INTO public.pack_wallet (user_id, wins) VALUES (v_u, 12)
  ON CONFLICT (user_id) DO UPDATE SET wins = 12;

  FOR v_row IN SELECT * FROM (VALUES
    ('plaque_10', 7), ('plaque_25', 11), ('plaque_50', 14),
    ('level_2', 2), ('level_10', 10), ('level_15', 9), ('level_20', 11),
    ('level_25', 12), ('level_35', 13), ('level_50', 14)
  ) AS t (mark, level) LOOP
    UPDATE public.players SET level = v_row.level - 1 WHERE user_id = v_u;
    IF public.retention_earned(v_u, v_row.mark) THEN
      RAISE EXCEPTION '% was earned at level %', v_row.mark, v_row.level - 1;
    END IF;
    UPDATE public.players SET level = v_row.level WHERE user_id = v_u;
    IF NOT public.retention_earned(v_u, v_row.mark) THEN
      RAISE EXCEPTION '% was refused at level %, where the game pays it', v_row.mark, v_row.level;
    END IF;
  END LOOP;

  -- Eleven starters and three from packs are fourteen. One more is fifteen, and
  -- a starter dealt again is not one more.
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_u, id FROM unnest(ARRAY['7', '8', '9', '1']) AS id ON CONFLICT DO NOTHING;
  IF public.retention_earned(v_u, 'story_first_round') THEN
    RAISE EXCEPTION 'a starter in the ledger was counted twice toward fifteen cards';
  END IF;
  INSERT INTO public.pack_owned (user_id, card_id) VALUES (v_u, '10') ON CONFLICT DO NOTHING;
  IF NOT public.retention_earned(v_u, 'story_first_round') THEN
    RAISE EXCEPTION 'fifteen cards, twelve wins, and the first chapter was refused';
  END IF;
  RAISE NOTICE 'retention level assertions passed';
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

echo "==> Asserting pack repeats: a card the account holds sells back, whoever dealt it"
"${PSQL[@]}" <<'SQL'
-- One pack for one player, as that player.
CREATE FUNCTION pg_temp.open_pack(p_uid UUID, p_nonce TEXT) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v_row JSONB;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', p_uid::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open(p_nonce, 'regular');
  EXECUTE 'RESET ROLE';
  RETURN v_row;
END $$;
-- Deals every pack from one card, a common (15 coins sold back).
CREATE FUNCTION pg_temp.deal_only(p_id TEXT) RETURNS VOID LANGUAGE sql AS $$
  UPDATE public.pack_catalog SET rarity = CASE WHEN id = p_id THEN 'common' ELSE 'epic' END;
$$;

DO $$
DECLARE
  v_new    UUID := '5c5c5c5c-0001-4c5c-8c5c-5c5c5c5c5c01';
  v_saved  UUID := '5c5c5c5c-0002-4c5c-8c5c-5c5c5c5c5c02';
  v_unwal  UUID := '5c5c5c5c-0003-4c5c-8c5c-5c5c5c5c5c03';
  v_odd    UUID := '5c5c5c5c-0004-4c5c-8c5c-5c5c5c5c5c04';
  v_full   UUID := '5c5c5c5c-0005-4c5c-8c5c-5c5c5c5c5c05';
  v_row    JSONB;
  v_again  JSONB;
  v_id     TEXT;
  v_shape  JSONB;
  v_n      INTEGER;
  v_i      INTEGER := 0;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_new), (v_saved), (v_unwal), (v_odd), (v_full) ON CONFLICT DO NOTHING;
  CREATE TEMP TABLE rep_cat_bak AS SELECT id, rarity FROM public.pack_catalog;
  CREATE TEMP TABLE rep_odds_bak AS SELECT rarity, weight FROM public.pack_odds;
  UPDATE public.pack_odds SET weight = CASE WHEN rarity = 'common' THEN 100 ELSE 0 END;

  IF has_function_privilege('anon', 'public.settle_pack_open(text, text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.settle_pack_open(text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'settle_pack_open lost its grants';
  END IF;

  -- The starting deck, on an account that has saved nothing yet: all five
  -- copies sell, and the ledger still takes the card once.
  PERFORM pg_temp.deal_only('1');
  v_row := pg_temp.open_pack(v_new, 'repeat-starter-1');
  IF v_row->'card_ids' <> '["1", "1", "1", "1", "1"]'::jsonb THEN
    RAISE EXCEPTION 'the pack was not all card 1: %', v_row;
  END IF;
  IF (v_row->>'coins')::int <> 75 OR v_row->'kept_ids' <> '[]'::jsonb OR (v_row->>'bonus')::int <> 0 THEN
    RAISE EXCEPTION 'five copies of a starting card should sell for 75 and be kept by nobody: %', v_row;
  END IF;
  SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = v_new AND card_id = '1';
  IF v_n <> 1 THEN RAISE EXCEPTION 'the ledger holds the starting card % times', v_n; END IF;

  -- A card the account does not hold is new once, and pays for its repeats.
  PERFORM pg_temp.deal_only('7');
  v_row := pg_temp.open_pack(v_new, 'repeat-new-1');
  IF (v_row->>'coins')::int <> 60 OR v_row->'kept_ids' <> '["7"]'::jsonb THEN
    RAISE EXCEPTION 'a new card and four repeats should be 60 coins and one card: %', v_row;
  END IF;
  v_row := pg_temp.open_pack(v_new, 'repeat-new-2');
  IF (v_row->>'coins')::int <> 75 OR v_row->'kept_ids' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'the same card again should be 75 coins: %', v_row;
  END IF;

  -- The sixth pack: the bonus is in the coins, named, and named the same when
  -- the answer is asked for again.
  PERFORM pg_temp.open_pack(v_new, 'repeat-new-4');
  PERFORM pg_temp.open_pack(v_new, 'repeat-new-5');
  v_row := pg_temp.open_pack(v_new, 'repeat-new-6');
  IF (v_row->>'coins')::int <> 147 OR (v_row->>'bonus')::int <> 72 THEN
    RAISE EXCEPTION 'the sixth pack should be 75 sold and 72 on the house: %', v_row;
  END IF;
  v_again := pg_temp.open_pack(v_new, 'repeat-new-6');
  IF (v_again->>'replay')::boolean IS NOT TRUE OR (v_again - 'replay') <> (v_row - 'replay') THEN
    RAISE EXCEPTION 'a replay answered % for %', v_again, v_row;
  END IF;
  -- A receipt from before the column says so, and the page works it out.
  UPDATE public.pack_receipts SET bonus = NULL WHERE user_id = v_new AND nonce = 'repeat-new-6';
  v_again := pg_temp.open_pack(v_new, 'repeat-new-6');
  IF v_again->'bonus' <> 'null'::jsonb OR (v_again->>'coins')::int <> 147 THEN
    RAISE EXCEPTION 'an old receipt answered %', v_again;
  END IF;

  -- A card the accepted save holds, as the number the game writes. The stored
  -- save is not asked where there is a wallet.
  INSERT INTO public.economy_wallet (user_id, accepted) VALUES (v_saved, '{"ownedCards": [1, 7, "xm-santa"]}');
  INSERT INTO public.player_saves (user_id, save, rev) VALUES (v_saved, '{"ownedCards": [1, 7, 8]}', 1);
  v_row := pg_temp.open_pack(v_saved, 'repeat-saved-1');
  IF (v_row->>'coins')::int <> 75 OR v_row->'kept_ids' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'a card the save holds should sell: %', v_row;
  END IF;
  -- What a forged list is worth: the one sell-back, once. The next pack of the
  -- card pays what it pays an account that never saved it.
  v_row := pg_temp.open_pack(v_saved, 'repeat-saved-2');
  IF (v_row->>'coins')::int <> 75 THEN
    RAISE EXCEPTION 'a saved card paid twice for being saved: %', v_row;
  END IF;
  PERFORM pg_temp.deal_only('8');
  v_row := pg_temp.open_pack(v_saved, 'repeat-saved-3');
  IF v_row->'kept_ids' <> '["8"]'::jsonb THEN
    RAISE EXCEPTION 'the stored save was read over the accepted one: %', v_row;
  END IF;
  SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = v_saved;
  IF v_n <> 2 THEN RAISE EXCEPTION 'two cards were dealt and the ledger holds %', v_n; END IF;

  -- The day's tally still halves what is sold past 1,700.
  UPDATE public.pack_wallet SET sellback_coins = 1700 WHERE user_id = v_saved;
  v_row := pg_temp.open_pack(v_saved, 'repeat-saved-4');
  IF (v_row->>'coins')::int <> 35 THEN
    RAISE EXCEPTION 'past the day''s 1,700 five commons should sell for 7 each: %', v_row;
  END IF;

  -- No wallet row: the stored save answers.
  INSERT INTO public.player_saves (user_id, save, rev) VALUES (v_unwal, '{"ownedCards": [8]}', 1);
  v_row := pg_temp.open_pack(v_unwal, 'repeat-stored-1');
  IF v_row->'kept_ids' <> '[]'::jsonb OR (v_row->>'coins')::int <> 75 THEN
    RAISE EXCEPTION 'a card the stored save holds should sell: %', v_row;
  END IF;

  -- A save with no list of cards in it is no reason to refuse a pack.
  INSERT INTO public.economy_wallet (user_id, accepted) VALUES (v_odd, '{}');
  FOREACH v_shape IN ARRAY ARRAY['{}', '{"ownedCards": "7"}', '{"ownedCards": {"7": 1}}', '{"ownedCards": [null, {"a": 1}]}', '[]', 'null']::jsonb[] LOOP
    v_i := v_i + 1;
    UPDATE public.economy_wallet SET accepted = v_shape WHERE user_id = v_odd;
    DELETE FROM public.pack_owned WHERE user_id = v_odd;
    v_row := pg_temp.open_pack(v_odd, 'repeat-odd-' || v_i);
    IF v_row->'kept_ids' <> '["8"]'::jsonb THEN
      RAISE EXCEPTION 'a save of % answered %', v_shape, v_row;
    END IF;
  END LOOP;

  -- A full binder takes nothing in, held or not.
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_full, id FROM public.pack_catalog WHERE id NOT IN ('1', '8') ORDER BY id LIMIT 36;
  FOREACH v_id IN ARRAY ARRAY['1', '8'] LOOP
    PERFORM pg_temp.deal_only(v_id);
    v_row := pg_temp.open_pack(v_full, 'repeat-full-' || v_id);
    IF v_row->'kept_ids' <> '[]'::jsonb OR (v_row->>'coins')::int <> 75 THEN
      RAISE EXCEPTION 'a full binder answered % for card %', v_row, v_id;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = v_full;
  IF v_n <> 36 THEN RAISE EXCEPTION 'the full binder grew to %', v_n; END IF;

  UPDATE public.pack_catalog c SET rarity = b.rarity FROM rep_cat_bak b WHERE c.id = b.id;
  UPDATE public.pack_odds o SET weight = b.weight FROM rep_odds_bak b WHERE o.rarity = b.rarity;
  DROP TABLE rep_cat_bak;
  DROP TABLE rep_odds_bak;
  DELETE FROM auth.users WHERE id IN (v_new, v_saved, v_unwal, v_odd, v_full);
  RAISE NOTICE 'pack repeat assertions passed';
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

  -- Statistical, on the real catalog: 41 evergreen commons and 4 xm-
  -- commons. Boosted, xm- is 12/53 = 23% of commons; flat it would be
  -- 4/45 = 8.9%. 5000 draws: mean 1132, sd 30. Accept +-5 sd.
  SELECT count(*) FILTER (WHERE id NOT LIKE 'xm-%'), count(*) FILTER (WHERE id LIKE 'xm-%')
    INTO v_i, v_j FROM public.pack_catalog WHERE rarity = 'common';
  IF v_i <> 41 OR v_j <> 4 THEN
    RAISE EXCEPTION 'common pool changed (% evergreen, % xm); update this test', v_i, v_j;
  END IF;
  v_hits := 0;
  FOR v_i IN 1..5000 LOOP
    v_pick := public.pack_pick_card('common', v_start + interval '10 days');
    IF v_pick LIKE 'xm-%' THEN v_hits := v_hits + 1; END IF;
  END LOOP;
  IF v_hits < 982 OR v_hits > 1282 THEN
    RAISE EXCEPTION 'in season xm- commons came up %/5000, expected ~1132 (3x boost)', v_hits;
  END IF;
  RAISE NOTICE 'in season: xm- commons % of 5000 picks (boosted ~1132, flat ~444)', v_hits;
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
  -- Legendary-only odds: the pool is 9 evergreen legendaries plus
  -- xm-santa. Boosted, xm-santa is 3/12 = 25%; flat it is 1/10 = 10%.
  -- 20 players x 10 legendary packs x 10 cards = 2000 cards: mean 500,
  -- sd 19. Accept +-5 sd. Fresh players each run, 10 opens each, so the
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
  IF v_hits < 404 OR v_hits > 596 THEN
    RAISE EXCEPTION 'in season settle_pack_open rolled xm-santa %/2000, expected ~500 (3x boost)', v_hits;
  END IF;
  RAISE NOTICE 'in season: settle_pack_open rolled xm-santa % of 2000 (boosted ~500, flat ~200)', v_hits;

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

  -- The policies are only worth having if the role they are evaluated as can
  -- run them. Realtime evaluates them as `authenticated`, and Postgres checks
  -- EXECUTE on every function a policy names at that role's privileges.
  -- social_presence_select called public.social_uuid, which authenticated could
  -- not run, so every join to presence:<uid>, a player's own included, failed
  -- with "permission denied for function social_uuid". The scaffold installs a
  -- stand-in for realtime.messages and realtime.topic() (the topic is a
  -- setting), so the migration's DO block really ran. Here A is signed in, C
  -- is A's friend and B is blocked by A.
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'realtime' AND tablename = 'messages'
        AND policyname IN ('social_presence_select', 'social_presence_insert')) <> 2 THEN
    RAISE EXCEPTION 'the scaffold has realtime.messages, so both presence policies must exist';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.social_uuid(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated cannot EXECUTE social_uuid, which the presence policy calls';
  END IF;
  IF has_function_privilege('anon', 'public.social_uuid(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can EXECUTE social_uuid';
  END IF;
  INSERT INTO realtime.messages (topic, extension, payload, event, private)
  VALUES ('presence:seed', 'presence', '{}'::jsonb, 'presence_state', TRUE);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('realtime.topic', 'presence:' || v_a::text, true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 1 THEN RAISE EXCEPTION 'a player could not join their own presence channel (% rows)', v_n; END IF;
  PERFORM set_config('realtime.topic', 'presence:' || v_c::text, true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 1 THEN RAISE EXCEPTION 'a friend could not join a friend''s presence channel (% rows)', v_n; END IF;
  PERFORM set_config('realtime.topic', 'presence:' || v_b::text, true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a blocked player''s presence channel was open (% rows)', v_n; END IF;
  PERFORM set_config('realtime.topic', 'presence:' || gen_random_uuid()::text, true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a stranger''s presence channel was open (% rows)', v_n; END IF;
  PERFORM set_config('realtime.topic', 'presence:not-a-uuid', true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a malformed presence topic opened a channel (% rows)', v_n; END IF;
  PERFORM set_config('realtime.topic', 'room:' || v_a::text, true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a topic outside presence: was readable (% rows)', v_n; END IF;
  EXECUTE 'RESET ROLE';

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  PERFORM public.set_appear_offline(true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('realtime.topic', 'presence:' || v_c::text, true);
  SELECT count(*) INTO v_n FROM realtime.messages;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a friend who chose to appear offline was still joinable (% rows)', v_n; END IF;

  -- Announcing presence is writable on one's own slot only.
  PERFORM set_config('realtime.topic', 'presence:' || v_a::text, true);
  INSERT INTO realtime.messages (topic, extension, payload, event, private)
  VALUES ('presence:' || v_a::text, 'presence', '{}'::jsonb, 'presence_diff', TRUE);
  PERFORM set_config('realtime.topic', 'presence:' || v_c::text, true);
  v_denied := FALSE;
  BEGIN
    INSERT INTO realtime.messages (topic, extension, payload, event, private)
    VALUES ('presence:' || v_c::text, 'presence', '{}'::jsonb, 'presence_diff', TRUE);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN RAISE EXCEPTION 'a player announced presence on another player''s slot'; END IF;
  EXECUTE 'RESET ROLE';

  RAISE NOTICE 'social links assertions passed';
END $$;
SQL

echo "==> Asserting unpublish_ghost: own row only, the dare dies, a fight already begun still settles"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b0a0000-0000-4000-8000-000000000aa1';
  v_b UUID := '5b0b0000-0000-4000-8000-000000000bb2';
  v_c UUID := '5b0c0000-0000-4000-8000-000000000cc3';
  v_json JSONB;
  v_code_a TEXT;
  v_code_b TEXT;
  v_match UUID;
  v_denied BOOLEAN;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c);
  INSERT INTO public.players (user_id, username) VALUES (v_a, 'Aldo'), (v_b, 'Brie'), (v_c, 'Cato')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  v_code_a := v_json->>'code';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  v_code_b := v_json->>'code';
  IF v_code_a IS NULL OR v_code_b IS NULL THEN
    RAISE EXCEPTION 'setup: both decks should be on the bar (% / %)', v_code_a, v_code_b;
  END IF;

  -- Not callable by anon, and not by a caller with no session.
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.unpublish_ghost();
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'anon could call unpublish_ghost'; END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  v_denied := FALSE;
  BEGIN
    PERFORM public.unpublish_ghost();
  EXCEPTION WHEN OTHERS THEN
    v_denied := SQLSTATE = 'PT401';
  END;
  IF NOT v_denied THEN RAISE EXCEPTION 'unpublish_ghost answered a caller with no session'; END IF;

  -- A stranger opens a fight against A's deck before A takes it down.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  v_json := public.open_challenge(v_code_a);
  v_match := (v_json->>'match_id')::uuid;
  IF v_match IS NULL THEN RAISE EXCEPTION 'setup: the challenge did not open: %', v_json; END IF;
  UPDATE public.ladder_matches SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_match;

  -- A caller with nothing on the bar changes nothing, and nobody else's deck.
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.unpublish_ghost();
  EXECUTE 'RESET ROLE';
  IF v_json->>'ok' <> 'true' OR v_json->>'removed' <> 'false' THEN
    RAISE EXCEPTION 'unpublish with nothing on the bar answered %', v_json;
  END IF;
  IF (SELECT count(*) FROM public.ghost_decks WHERE user_id IN (v_a, v_b)) <> 2 THEN
    RAISE EXCEPTION 'a caller with no deck on the bar removed somebody else''s';
  END IF;

  -- A takes the deck down: that row, only that row.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.unpublish_ghost();
  EXECUTE 'RESET ROLE';
  IF v_json->>'ok' <> 'true' OR v_json->>'removed' <> 'true' THEN
    RAISE EXCEPTION 'unpublish did not report the deck gone: %', v_json;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ghost_decks WHERE user_id = v_a) THEN
    RAISE EXCEPTION 'the deck is still on the bar after unpublish_ghost';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ghost_decks WHERE user_id = v_b AND code = v_code_b) THEN
    RAISE EXCEPTION 'unpublish_ghost touched another player''s deck';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ladder_players WHERE user_id = v_a) THEN
    RAISE EXCEPTION 'unpublish_ghost removed the ladder row, which is the record of fights already played';
  END IF;

  -- Safe to repeat, so a retry after a dropped connection is not a failure.
  v_json := public.unpublish_ghost();
  IF v_json->>'ok' <> 'true' OR v_json->>'removed' <> 'false' THEN
    RAISE EXCEPTION 'a repeated unpublish answered %', v_json;
  END IF;

  -- The dare is dead: no preview, no new fight, no card on the player's own page.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM public.challenge_preview(v_code_a)) THEN
    RAISE EXCEPTION 'the preview still answered for a dare that was taken down';
  END IF;
  v_json := public.open_challenge(v_code_a);
  IF v_json->>'ok' <> 'false' OR v_json->>'match_id' IS NOT NULL THEN
    RAISE EXCEPTION 'a new fight opened against a deck that is off the bar: %', v_json;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.my_social();
  IF v_json->>'code' IS NOT NULL THEN
    RAISE EXCEPTION 'my_social still shows a dare after the deck came down: %', v_json;
  END IF;

  -- The fight already begun keeps its own copy of the deck and settles as before.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  v_json := public.report_ladder_result(v_match, true, false);
  IF v_json->>'ok' <> 'true' THEN
    RAISE EXCEPTION 'a fight begun before the deck came down did not settle: %', v_json;
  END IF;

  -- Publishing again is a new deck with a new dare; the old link stays dead.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck');
  IF v_json->>'ok' <> 'true' OR v_json->>'code' = v_code_a THEN
    RAISE EXCEPTION 'a republished deck came back under the dead dare: %', v_json;
  END IF;
  IF EXISTS (SELECT 1 FROM public.challenge_preview(v_code_a)) THEN
    RAISE EXCEPTION 'a dead dare answered again after a new publish';
  END IF;

  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_c);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c);
  RAISE NOTICE 'unpublish_ghost assertions passed';
END $$;
SQL

echo "==> Asserting unpublish_ghost takes the follows made through the dare with it, and leaves a pal's"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b100000-0000-4000-8000-0000000000a1';  -- takes the deck down
  v_b UUID := '5b100000-0000-4000-8000-0000000000a2';  -- a stranger who follows A by A's dare
  v_c UUID := '5b100000-0000-4000-8000-0000000000a3';  -- A's pal
  v_d UUID := '5b100000-0000-4000-8000-0000000000a4';  -- someone A follows by D's dare
  v_json JSONB;
  v_code_a TEXT;
  v_code_a2 TEXT;
  v_code_d TEXT;
  v_row RECORD;
  v_seen BOOLEAN;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c), (v_d);
  INSERT INTO public.players (user_id, username)
  VALUES (v_a, 'Alma'), (v_b, 'Bruno'), (v_c, 'Cleo'), (v_d, 'Dax')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_code_a := (public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck'))->>'code';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_d::text, 'role', 'authenticated')::text, true);
  v_code_d := (public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck'))->>'code';
  IF v_code_a IS NULL OR v_code_d IS NULL THEN
    RAISE EXCEPTION 'setup: both decks should be on the bar (% / %)', v_code_a, v_code_d;
  END IF;

  -- B follows A by the dare; C is A's pal (a follow each way, as befriending writes them);
  -- A follows D by D's dare.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.follow_player(v_code_a);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'setup: B could not follow A by the dare: %', v_json; END IF;
  PERFORM public.social_befriend(v_a, v_c);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.follow_player(v_code_d);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'setup: A could not follow D by the dare: %', v_json; END IF;

  -- While the deck is up B's row carries the code B drops it with.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_seen := FALSE;
  FOR v_row IN SELECT * FROM public.list_follows() LOOP
    IF v_row.username = 'Alma' AND v_row.code = v_code_a THEN v_seen := TRUE; END IF;
  END LOOP;
  IF NOT v_seen THEN RAISE EXCEPTION 'setup: B''s follow of A did not list A with the dare'; END IF;

  -- A takes the deck down.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.unpublish_ghost();
  IF v_json->>'removed' <> 'true' THEN RAISE EXCEPTION 'setup: the deck did not come down: %', v_json; END IF;

  -- The stranger's follow went with the dare: no row, nothing listed that can no longer be
  -- dropped, and the slot under the cap of 40 is free again.
  IF EXISTS (SELECT 1 FROM public.follows WHERE follower = v_b AND followee = v_a) THEN
    RAISE EXCEPTION 'a stranger''s follow outlived the dare it was made through, with no code left to drop it by';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM public.list_follows() WHERE username = 'Alma') THEN
    RAISE EXCEPTION 'list_follows still lists a deck that came down';
  END IF;
  IF (SELECT count(*) FROM public.follows WHERE follower = v_b) <> 0 THEN
    RAISE EXCEPTION 'a follow nobody can drop is still counted against the follower';
  END IF;

  -- The pal keeps both directions of the friendship's follows; A's own follow of D is A's.
  IF NOT EXISTS (SELECT 1 FROM public.follows WHERE follower = v_c AND followee = v_a)
     OR NOT EXISTS (SELECT 1 FROM public.follows WHERE follower = v_a AND followee = v_c) THEN
    RAISE EXCEPTION 'unpublish_ghost cut a pal''s follows, which belong to the friendship and not to the dare';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.follows WHERE follower = v_a AND followee = v_d) THEN
    RAISE EXCEPTION 'unpublish_ghost removed a follow the caller made themselves';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ghost_decks WHERE user_id = v_d AND code = v_code_d) THEN
    RAISE EXCEPTION 'unpublish_ghost touched another player''s deck';
  END IF;

  -- A second call finds nothing on the bar and changes nothing, the pal's follows included.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.unpublish_ghost();
  IF v_json->>'removed' <> 'false' THEN RAISE EXCEPTION 'a repeated unpublish answered %', v_json; END IF;
  IF (SELECT count(*) FROM public.follows WHERE followee = v_a) <> 1
     OR (SELECT count(*) FROM public.follows WHERE follower = v_a) <> 2 THEN
    RAISE EXCEPTION 'a repeated unpublish changed follows';
  END IF;

  -- A new deck is a new dare. B can follow it, sees its code, and Drop works.
  v_code_a2 := (public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,10]::integer[], 'Saved deck'))->>'code';
  IF v_code_a2 IS NULL OR v_code_a2 = v_code_a THEN
    RAISE EXCEPTION 'a republished deck came back under the dead dare: %', v_code_a2;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.follow_player(v_code_a);
  IF v_json->>'ok' <> 'false' THEN RAISE EXCEPTION 'the dead dare took a follow: %', v_json; END IF;
  v_json := public.follow_player(v_code_a2);
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'B could not follow the new dare: %', v_json; END IF;
  v_seen := FALSE;
  FOR v_row IN SELECT * FROM public.list_follows() LOOP
    IF v_row.username = 'Alma' AND v_row.code = v_code_a2 THEN v_seen := TRUE; END IF;
  END LOOP;
  IF NOT v_seen THEN RAISE EXCEPTION 'B''s follow of the new dare did not list its code'; END IF;
  v_json := public.unfollow_player(v_code_a2);
  IF v_json->>'ok' <> 'true'
     OR EXISTS (SELECT 1 FROM public.follows WHERE follower = v_b AND followee = v_a) THEN
    RAISE EXCEPTION 'B could not drop a follow of the new dare: %', v_json;
  END IF;

  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_c, v_d);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c, v_d);
  RAISE NOTICE 'unpublish_ghost follow assertions passed';
END $$;
SQL

echo "==> Asserting names: invisible characters never reach another player, and the house's own names are spoken for"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b0d0000-0000-4000-8000-0000000000d1';
  v_b UUID := '5b0d0000-0000-4000-8000-0000000000d2';
  v_c UUID := '5b0d0000-0000-4000-8000-0000000000d3';
  v_d UUID := '5b0d0000-0000-4000-8000-0000000000d4';
  v_utf8 BOOLEAN := current_setting('server_encoding') = 'UTF8';
  v_name TEXT;
  v_ok BOOLEAN;
  v_lo INTEGER;
  v_hi INTEGER;
  v_cp INTEGER;
  n TEXT;
BEGIN
  -- What a login brings in. The ASCII rules are the ones that were always there.
  IF public.social_clean_name('Bea Bear') <> 'Bea Bear' THEN RAISE EXCEPTION 'an ordinary name was altered'; END IF;
  IF public.social_clean_name('  <b>Bea</b>  ') <> 'bBea/b' THEN RAISE EXCEPTION 'brackets or padding survived'; END IF;
  IF public.social_clean_name(NULL) <> 'Linked' OR public.social_clean_name('') <> 'Linked'
     OR public.social_clean_name('   ') <> 'Linked' OR public.social_clean_name(chr(7)) <> 'Linked' THEN
    RAISE EXCEPTION 'an empty name did not fall back to Linked';
  END IF;
  IF pg_catalog.length(public.social_clean_name(repeat('x', 40))) <> 32 THEN RAISE EXCEPTION 'a long name was not cut to 32'; END IF;

  IF v_utf8 THEN
    -- Right-to-left override, zero-width space, byte order mark, soft hyphen,
    -- line and paragraph separators, an isolate: none reach the reader.
    IF public.social_clean_name('Ali' || chr(8238) || 'ce') <> 'Alice' THEN RAISE EXCEPTION 'U+202E survived'; END IF;
    IF public.social_clean_name('a' || chr(8203) || 'b' || chr(65279) || 'c') <> 'abc' THEN RAISE EXCEPTION 'U+200B or U+FEFF survived'; END IF;
    IF public.social_clean_name('a' || chr(173) || 'b' || chr(8232) || 'c' || chr(8233) || 'd' || chr(8294) || 'e') <> 'abcde' THEN
      RAISE EXCEPTION 'a soft hyphen, separator or isolate survived';
    END IF;
    IF public.social_clean_name(chr(8238) || chr(8203) || chr(65279)) <> 'Linked' THEN
      RAISE EXCEPTION 'a name of nothing but format characters did not become Linked';
    END IF;
    -- Invisible on their own, so refused when they are all there is...
    IF public.social_clean_name(chr(160)) <> 'Linked' OR public.social_clean_name(chr(12288) || chr(160)) <> 'Linked'
       OR public.social_clean_name(chr(10240)) <> 'Linked' OR public.social_clean_name(chr(12644)) <> 'Linked'
       OR public.social_clean_name(chr(65039)) <> 'Linked' OR public.social_clean_name(chr(8203) || chr(160)) <> 'Linked' THEN
      RAISE EXCEPTION 'a name of nothing visible did not become Linked';
    END IF;
    -- ...and kept inside real names: accents, emoji (with a variation selector), a no-break space.
    FOREACH n IN ARRAY ARRAY[
      'Zo' || chr(235) || ' Bear',
      'Bear ' || chr(128059),
      chr(10084) || chr(65039) || ' Teddy',
      'Sam' || chr(160) || 'the Bear'
    ] LOOP
      IF public.social_clean_name(n) <> n THEN RAISE EXCEPTION 'a real name was damaged: %', n; END IF;
    END LOOP;
    -- The cut to 32 counts what is left, not what was sent.
    IF public.social_clean_name(repeat(chr(8203), 3) || repeat('x', 40)) <> repeat('x', 32) THEN
      RAISE EXCEPTION 'format characters ate into the 32 characters of a name';
    END IF;

    -- The whole set, one code point at a time. The function writes every
    -- character as a \u escape, so a mistyped bound would change what it
    -- strips without anything looking wrong: these ranges are the migration's
    -- own list (its head comment), and the code point on each side of a range
    -- must come through.
    FOR v_lo, v_hi IN SELECT * FROM (VALUES
      (173, 173), (1564, 1564), (6158, 6158), (8203, 8207), (8232, 8238),
      (8288, 8303), (65279, 65279), (65529, 65531)
    ) AS r(lo, hi) LOOP
      FOR v_cp IN v_lo .. v_hi LOOP
        IF public.social_clean_name('a' || chr(v_cp) || 'b') <> 'ab' THEN
          RAISE EXCEPTION 'U+% was not stripped from a name', upper(to_hex(v_cp));
        END IF;
      END LOOP;
      IF public.social_clean_name('a' || chr(v_lo - 1) || 'b') <> 'a' || chr(v_lo - 1) || 'b'
         OR public.social_clean_name('a' || chr(v_hi + 1) || 'b') <> 'a' || chr(v_hi + 1) || 'b' THEN
        RAISE EXCEPTION 'the code points beside U+%-U+% were stripped with them', upper(to_hex(v_lo)), upper(to_hex(v_hi));
      END IF;
    END LOOP;
    -- Invisible alone, so a name of only these is Linked, and kept inside a name.
    FOR v_lo, v_hi IN SELECT * FROM (VALUES
      (160, 160), (847, 847), (4447, 4448), (5760, 5760), (8192, 8202), (8239, 8239),
      (8287, 8287), (10240, 10240), (12288, 12288), (12644, 12644), (65440, 65440),
      (65024, 65039), (917504, 917631)
    ) AS r(lo, hi) LOOP
      FOR v_cp IN v_lo .. v_hi LOOP
        IF public.social_clean_name(chr(v_cp)) <> 'Linked' THEN
          RAISE EXCEPTION 'a name of only U+% was not refused', upper(to_hex(v_cp));
        END IF;
        IF public.social_clean_name('a' || chr(v_cp) || 'b') <> 'a' || chr(v_cp) || 'b' THEN
          RAISE EXCEPTION 'U+% was stripped from the inside of a name', upper(to_hex(v_cp));
        END IF;
      END LOOP;
    END LOOP;
    -- Visible characters that sit beside those ranges are names in their own right.
    FOREACH v_cp IN ARRAY ARRAY[161, 4449, 10241, 12289, 12645, 65441, 65040] LOOP
      IF public.social_clean_name(chr(v_cp)) <> chr(v_cp) THEN
        RAISE EXCEPTION 'U+% was taken for an invisible character', upper(to_hex(v_cp));
      END IF;
    END LOOP;
  ELSE
    RAISE NOTICE 'server_encoding is %, so the Unicode cases of social_clean_name were not run (CI is UTF8)', current_setting('server_encoding');
  END IF;

  -- Reserved names. A reserved name is refused as it is typed and in its
  -- look-alike spellings, with or without "the", whatever the case or spacing.
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c), (v_d);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  FOREACH n IN ARRAY ARRAY[
    'House', 'house', 'HOUSE', 'The House', 'TheHouse', 'H0use', 'Ho.use', 'H o u s e', 'House!',
    'Chuck', 'Ch.uck', 'CHUCK!', 'Ch0ck', 'Management', 'Support', 'Supp0rt', 'Support5',
    'Admin', 'Admin2', '4dmin', 'Administrator', 'Staff', 'St4ff', 'Moderator', 'Bouncer', 'Bouncer Bruno'
  ] LOOP
    v_ok := FALSE;
    BEGIN
      PERFORM public.set_player_username(n);
    EXCEPTION WHEN OTHERS THEN
      v_ok := SQLERRM = 'That name is spoken for';
    END;
    -- 'Ch0ck' is not a look-alike of anything reserved (an o is not a u): it is allowed.
    IF n = 'Ch0ck' THEN
      IF v_ok THEN RAISE EXCEPTION 'Ch0ck is not Chuck and was refused'; END IF;
    ELSIF NOT v_ok THEN
      RAISE EXCEPTION 'the reserved name % was accepted', n;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.players WHERE user_id = v_a AND username IN ('House', 'The House', 'Chuck', 'Admin')) THEN
    RAISE EXCEPTION 'a refused name was stored anyway';
  END IF;

  -- Ordinary names, including the one every new account starts as and names
  -- that merely contain a reserved word, still go through; and two players
  -- may share a name, because "Fresh Meat" is everyone's first.
  FOREACH n IN ARRAY ARRAY[
    'Fresh Meat', 'Grizzly Pete', 'Bruno', 'Houseguest', 'House of Pain', 'Chucky', 'Mod', 'Terrible Teddies', 'Alice'
  ] LOOP
    v_name := public.set_player_username(n);
    IF v_name <> n THEN RAISE EXCEPTION 'an ordinary name came back as %, not %', v_name, n; END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.set_player_username('Fresh Meat');
  PERFORM public.set_player_username('Fresh Meat');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  PERFORM public.set_player_username('Fresh Meat');
  IF (SELECT count(*) FROM public.players WHERE user_id IN (v_a, v_b) AND username = 'Fresh Meat') <> 2 THEN
    RAISE EXCEPTION 'two players could not both be Fresh Meat';
  END IF;

  -- A name stored before the rule is not evicted: it keeps showing, and the
  -- profile call (which never overwrites a stored name) leaves it alone.
  UPDATE public.players SET username = 'House' WHERE user_id = v_b;
  IF public.ladder_display_name(v_b) <> 'House' THEN RAISE EXCEPTION 'an existing name stopped showing'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_player_profile('Grizzly Pete');
  IF (SELECT username FROM public.players WHERE user_id = v_b) <> 'House' THEN
    RAISE EXCEPTION 'upsert_player_profile rewrote a name that was already stored';
  END IF;

  -- upsert_player_profile repairs, as it always has: a reserved name becomes
  -- the generated one and anything else is kept.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_player_profile('The House');
  IF (SELECT username FROM public.players WHERE user_id = v_c) <> 'Player_' || pg_catalog.left(v_c::text, 8) THEN
    RAISE EXCEPTION 'a reserved name was stored by upsert_player_profile: %', (SELECT username FROM public.players WHERE user_id = v_c);
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_d::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_player_profile('Grizzly Pete');
  IF (SELECT username FROM public.players WHERE user_id = v_d) <> 'Grizzly Pete' THEN
    RAISE EXCEPTION 'upsert_player_profile damaged an ordinary name';
  END IF;

  -- The helper is the server's own: no client role may run it.
  v_ok := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.social_name_reserved('House');
  EXCEPTION WHEN insufficient_privilege THEN
    v_ok := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_ok THEN RAISE EXCEPTION 'authenticated could call social_name_reserved'; END IF;

  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_c, v_d);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c, v_d);
  RAISE NOTICE 'name assertions passed';
END $$;
SQL

echo "==> Asserting the reserved names reach gang names and ghost labels, and the migration changes nothing stored"
# create_gang and publish_ghost took a name from a player and printed it to
# everyone else without asking whether it passed for the house: a gang called
# 'The House' sat on the board every signed-in player reads, and a deck
# labelled 'Admin' met its rivals. 20261212170000 puts the question the game
# name already meets in front of both. A gang name is refused, as a game name
# is, with the same sentence and with the SQLSTATE (22023) of create_gang's own
# name and tag guards, not the default one a game name's refusal carries; a
# ghost label is repaired to 'Saved deck', as a label the server cannot print
# always was, so no publish that worked yesterday fails today. A gang or a
# label from before the rule is not evicted.
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a     UUID := '5b0d1000-0000-4000-8000-0000000000a1';
  v_b     UUID := '5b0d1000-0000-4000-8000-0000000000a2';
  v_c     UUID := '5b0d1000-0000-4000-8000-0000000000a3';
  v_deck  INTEGER[] := ARRAY[1,2,3,4,5,6,7,8,9,10];
  v_json  JSONB;
  v_state TEXT;
  v_msg   TEXT;
  n       TEXT;
  t       TEXT;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c);
  -- A gang and a deck from before the rule, written as the owner because the
  -- functions refuse them now. The second block, after the migration has been
  -- run again, checks they are as they were.
  INSERT INTO public.gangs (name, tag, founder) VALUES ('Support', 'OLDS', v_b);
  INSERT INTO public.gang_members (user_id, gang_id) SELECT v_b, id FROM public.gangs WHERE tag = 'OLDS';
  INSERT INTO public.ghost_decks (user_id, code, deck, label) VALUES (v_b, 'rsvdold001', v_deck, 'Admin');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);

  -- (1) A reserved gang name is refused, spelled as it is or by its look-alikes,
  --     with or without "the", with the sentence a game name gets and the
  --     SQLSTATE (22023) of the name and tag guards beside it, which is what
  --     the client shows the player as the server wrote it.
  FOR n, t IN SELECT * FROM (VALUES
    ('Support', 'SUPP'), ('The House', 'HOUS'), ('House', 'HOUA'), ('Chuck', 'CHUK'), ('CHUCK!', 'CHUL'),
    ('Admin', 'ADMN'), ('Supp0rt', 'SUPQ'), ('H.o.u.s.e', 'HOUB'), ('Staff', 'STAF'), ('Moderator', 'MODS'),
    ('Management', 'MGMT'), ('Bouncer Bruno', 'BRUN')
  ) AS r(name, tag) LOOP
    v_state := NULL;
    v_msg := NULL;
    BEGIN
      PERFORM public.create_gang(n, t);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    END;
    IF v_state IS DISTINCT FROM '22023' OR v_msg IS DISTINCT FROM 'That name is spoken for' THEN
      RAISE EXCEPTION 'the reserved gang name % was not refused as spoken for (SQLSTATE %, message %)', n, v_state, v_msg;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.gangs WHERE founder = v_a) OR EXISTS (SELECT 1 FROM public.gang_members WHERE user_id = v_a) THEN
    RAISE EXCEPTION 'a refused gang name was stored anyway';
  END IF;

  -- (2) The character check is still first: a name it refuses is refused in
  --     its own words, reserved or not.
  v_msg := NULL;
  BEGIN
    PERFORM public.create_gang('Support<>', 'SUPA');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  END;
  IF v_msg IS DISTINCT FROM 'Gang name must be 3 to 20 ordinary characters' THEN
    RAISE EXCEPTION 'a gang name the character check refuses was answered with: %', v_msg;
  END IF;

  -- (3) A name that merely holds a reserved word is a gang like any other.
  FOR n, t IN SELECT * FROM (VALUES
    ('Support Crew', 'SUPC'), ('House of Pain', 'HOPA'), ('Chucky', 'CHKY')
  ) AS r(name, tag) LOOP
    v_json := public.create_gang(n, t);
    IF v_json->>'ok' <> 'true' OR v_json->>'name' <> n OR v_json->>'tag' <> t
       OR NOT EXISTS (SELECT 1 FROM public.gangs WHERE name = n AND tag = t AND founder = v_a) THEN
      RAISE EXCEPTION 'an ordinary gang name % was not founded: %', n, v_json;
    END IF;
    v_json := public.leave_gang();
    IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'the founder of % could not leave it: %', n, v_json; END IF;
  END LOOP;

  -- (4) A reserved ghost label is repaired, as stored and as answered, and the
  --     deck still goes on the bar. An ordinary label, one that merely holds a
  --     reserved word included, is kept as it was typed.
  FOREACH n IN ARRAY ARRAY['The House', 'Admin', 'Supp0rt'] LOOP
    v_json := public.publish_ghost(v_deck, n);
    IF v_json->>'ok' <> 'true' OR v_json->>'label' <> 'Saved deck'
       OR (SELECT label FROM public.ghost_decks WHERE user_id = v_a) IS DISTINCT FROM 'Saved deck' THEN
      RAISE EXCEPTION 'the reserved label % went on the bar as it stood: %', n, v_json;
    END IF;
  END LOOP;
  FOREACH n IN ARRAY ARRAY['Ranked Ten', 'House Rules'] LOOP
    v_json := public.publish_ghost(v_deck, n);
    IF v_json->>'ok' <> 'true' OR v_json->>'label' <> n
       OR (SELECT label FROM public.ghost_decks WHERE user_id = v_a) IS DISTINCT FROM n THEN
      RAISE EXCEPTION 'the ordinary label % did not survive: %', n, v_json;
    END IF;
  END LOOP;

  -- (5) The repairs that were already there are still there: too short, too
  --     long, and characters the server will not print.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c::text, 'role', 'authenticated')::text, true);
  FOREACH n IN ARRAY ARRAY['x', pg_catalog.repeat('L', 25), 'Bad<label>'] LOOP
    v_json := public.publish_ghost(v_deck, n);
    IF v_json->>'ok' <> 'true' OR v_json->>'label' <> 'Saved deck' THEN
      RAISE EXCEPTION 'a label the server cannot print was not repaired (%): %', n, v_json;
    END IF;
  END LOOP;

  RAISE NOTICE 'reserved gang name and ghost label assertions passed';
END $$;
SQL

# The migration run again, as it would be on a database that has it: nothing
# about the two functions changes, whether they are still there or have to be
# made afresh. Made afresh, a function is born with the direct EXECUTE grant to
# anon that the scaffold (and Supabase's default privileges) give every new
# one, so this is also what shows the migration's own REVOKE and GRANT lines
# put the grants back where the final definitions of both had them.
reserved_catalog() {
  "${PSQL[@]}" -tA <<'SQL'
SELECT pg_catalog.string_agg(
  p.oid::regprocedure::text
    || ' md5=' || pg_catalog.md5(p.prosrc)
    || ' acl=' || COALESCE((SELECT pg_catalog.string_agg(a::text, ',' ORDER BY a::text) FROM pg_catalog.unnest(p.proacl) AS a), '')
    || ' cfg=' || COALESCE(p.proconfig::text, '')
    || ' definer=' || p.prosecdef::text
    || ' volatility=' || p.provolatile::text
    || ' returns=' || pg_catalog.pg_get_function_result(p.oid),
  E'\n' ORDER BY p.oid::regprocedure::text)
FROM pg_catalog.pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('create_gang', 'publish_ghost');
SQL
}
# publish_ghost's deck limit is raised afterwards, by 20261222140000, inside
# whatever body it finds. So each rerun is followed by that file, which is what
# DEPLOYMENT.md says to do; twice, because it must leave its own work alone.
rerun_reserved() {
  psql "$DB" -v ON_ERROR_STOP=1 -q --single-transaction -f supabase/migrations/20261212170000_reserved_names_gangs_and_decks.sql
}
raise_deck_ids() {
  psql "$DB" -v ON_ERROR_STOP=1 -q --single-transaction -f supabase/migrations/20261222140000_deck_ids_to_225.sql
}
RESERVED_BEFORE=$(reserved_catalog)
rerun_reserved
rerun_reserved
raise_deck_ids
raise_deck_ids
RESERVED_TWICE=$(reserved_catalog)
"${PSQL[@]}" -c "DROP FUNCTION public.create_gang(TEXT, TEXT); DROP FUNCTION public.publish_ghost(INTEGER[], TEXT);"
rerun_reserved
raise_deck_ids
RESERVED_FRESH=$(reserved_catalog)
if [ "$(printf '%s\n' "$RESERVED_BEFORE" | wc -l | tr -d ' ')" != "2" ] \
   || [ "$RESERVED_TWICE" != "$RESERVED_BEFORE" ] || [ "$RESERVED_FRESH" != "$RESERVED_BEFORE" ]; then
  echo "    FAIL the reserved-names migration is not idempotent, or does not restore the grants of the functions it makes afresh:" >&2
  printf '%s\n' "--- before" "$RESERVED_BEFORE" "--- run twice" "$RESERVED_TWICE" "--- made afresh" "$RESERVED_FRESH" | sed 's/^/         /' >&2
  exit 1
fi

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b0d1000-0000-4000-8000-0000000000a1';
  v_b UUID := '5b0d1000-0000-4000-8000-0000000000a2';
  v_c UUID := '5b0d1000-0000-4000-8000-0000000000a3';
  v_fn TEXT;
BEGIN
  -- Nothing stored was touched, however often the migration ran.
  IF (SELECT name FROM public.gangs WHERE tag = 'OLDS') IS DISTINCT FROM 'Support'
     OR (SELECT count(*) FROM public.gang_members m JOIN public.gangs g ON g.id = m.gang_id
         WHERE g.tag = 'OLDS' AND m.user_id = v_b) <> 1 THEN
    RAISE EXCEPTION 'a gang called Support from before the rule did not keep its name';
  END IF;
  IF (SELECT label FROM public.ghost_decks WHERE user_id = v_b) IS DISTINCT FROM 'Admin' THEN
    RAISE EXCEPTION 'a deck labelled Admin from before the rule did not keep its label';
  END IF;

  -- The grants: a signed-in player and nobody else.
  FOREACH v_fn IN ARRAY ARRAY['public.create_gang(text, text)', 'public.publish_ghost(integer[], text)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% lost its grants: anon=%, authenticated=%', v_fn,
        has_function_privilege('anon', v_fn, 'EXECUTE'), has_function_privilege('authenticated', v_fn, 'EXECUTE');
    END IF;
  END LOOP;

  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_c);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c);
  RAISE NOTICE 'reserved-names migration assertions passed';
END $$;
SQL
echo "    ok   reserved gang names are refused, reserved labels repaired, stored ones kept, and a rerun of the migration changes nothing"

echo "==> Asserting decks take card ids up to 225, over either body of publish_ghost"
# 20261222140000 edits the function the database holds instead of bringing one.
# A project can hold either of publish_ghost's two bodies when it runs, so both
# are tried: the current one, and the one from before the reserved names, put
# back inside a transaction that is rolled back. The same file must raise the
# limit in each, keep what each body does with a label, and refuse a body it
# does not recognise rather than leave the limit where it was.
deck_ids_hold() {
  # $1: what this body makes of the label 'Admin'
  cat <<SQL
DO \$\$
DECLARE
  v_a    UUID := '5b0d2000-0000-4000-8000-0000000000a1';
  v_json JSONB;
  v_no   BOOLEAN := FALSE;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_json := public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,201,225]::integer[], 'Admin');
  IF v_json->>'ok' <> 'true' OR v_json->>'label' IS DISTINCT FROM '$1' THEN
    RAISE EXCEPTION 'a deck holding 201 and 225 was not published as expected: %', v_json;
  END IF;
  BEGIN
    PERFORM public.publish_ghost(ARRAY[1,2,3,4,5,6,7,8,9,226]::integer[], 'Nope');
  EXCEPTION WHEN SQLSTATE '22023' THEN v_no := TRUE;
  END;
  IF NOT v_no THEN RAISE EXCEPTION 'a deck holding 226 was published'; END IF;
  IF NOT public.pvp_deck_ok(ARRAY[1,2,3,4,5,6,7,8,201,225]::integer[])
     OR public.pvp_deck_ok(ARRAY[1,2,3,4,5,6,7,8,9,226]::integer[]) THEN
    RAISE EXCEPTION 'pvp_deck_ok does not take ids up to 225 and no further';
  END IF;
  IF has_function_privilege('anon', 'public.publish_ghost(integer[], text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.publish_ghost(integer[], text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.pvp_deck_ok(integer[])', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.pvp_deck_ok(integer[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'raising the deck limit changed who may call the functions';
  END IF;
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  DELETE FROM auth.users WHERE id = v_a;
END \$\$;
SQL
}
# The body of a function as one migration writes it, to the line that closes it.
function_text() {
  awk -v start="CREATE OR REPLACE FUNCTION public.$2(" 'index($0, start) == 1 { on = 1 } on { print } on && /^\$\$;/ { exit }' "supabase/migrations/$1"
}
DECK_IDS=supabase/migrations/20261222140000_deck_ids_to_225.sql
deck_ids_hold 'Saved deck' | "${PSQL[@]}"
{
  echo 'BEGIN;'
  function_text 20261107130000_social_ladder.sql publish_ghost
  function_text 20261110130000_pvp_matches.sql pvp_deck_ok
  cat "$DECK_IDS"
  deck_ids_hold 'Admin'
  echo 'ROLLBACK;'
} | "${PSQL[@]}"
if {
  echo 'BEGIN;'
  function_text 20261107130000_social_ladder.sql publish_ghost | sed 's/card_id > 200/card_id >= 201/'
  cat "$DECK_IDS"
  echo 'ROLLBACK;'
} | "${PSQL[@]}" >/dev/null 2>&1; then
  echo "    FAIL raising the deck limit passed over a body it does not recognise" >&2
  exit 1
fi
deck_ids_hold 'Saved deck' | "${PSQL[@]}"
echo "    ok   201-225 are taken and 226 is not, over both bodies, with the grants and the label rule kept"

echo "==> Asserting a login's stored name is cleaned by the migration, and sync_links stores it clean"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b0e0000-0000-4000-8000-0000000000e1';
  v_b UUID := '5b0e0000-0000-4000-8000-0000000000e2';
  v_c UUID := '5b0e0000-0000-4000-8000-0000000000e3';
  v_utf8 BOOLEAN := current_setting('server_encoding') = 'UTF8';
  v_dirty TEXT := 'Dirty<b>' || chr(7) || 'Name';
  v_json JSONB;
  v_stored TEXT;
BEGIN
  CREATE TABLE IF NOT EXISTS auth.identities (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_id TEXT,
    identity_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
  );
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c);
  INSERT INTO public.players (user_id, username) VALUES (v_a, 'Eve'), (v_b, 'Finn'), (v_c, 'Gus')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  -- Rows a login stored under the old rule, written as superuser so no
  -- function cleans them on the way in.
  IF v_utf8 THEN v_dirty := v_dirty || chr(8238) || chr(8203); END IF;
  INSERT INTO public.linked_identities (user_id, provider, provider_user_id, display_name) VALUES
    (v_a, 'discord', '5b-dirty-discord', v_dirty),
    (v_a, 'x', '5b-dirty-x', CASE WHEN v_utf8 THEN chr(8238) || chr(8203) || chr(65279) ELSE '<>' END),
    (v_c, 'discord', '5b-clean-discord', 'gus.goat');

  -- And a login's own sync stores what it is told clean.
  INSERT INTO auth.identities (user_id, provider, provider_id, identity_data) VALUES
    (v_b, 'twitter', '5b-sync-x', jsonb_build_object('user_name', v_dirty));
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.sync_links();
  SELECT display_name INTO v_stored FROM public.linked_identities WHERE user_id = v_b AND provider = 'x';
  IF v_stored IS DISTINCT FROM 'DirtybName' THEN
    RAISE EXCEPTION 'sync_links stored a handle unclean: % (%)', v_stored, v_json;
  END IF;
  RAISE NOTICE 'dirty rows seeded';
END $$;
SQL
# The data step of the name migration, run on its own over rows stored before
# the rule changed (the whole file is not run again: a later migration may
# have redefined its functions since).
CLEAN_NAMES_STEP="$(awk '/^UPDATE public.linked_identities/ { on = 1 } on { print } on && /;$/ { exit }' supabase/migrations/20261212150100_clean_names.sql)"
test -n "$CLEAN_NAMES_STEP" || { echo "the name migration lost its data step" >&2; exit 1; }
"${PSQL[@]}" -c "$CLEAN_NAMES_STEP"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b0e0000-0000-4000-8000-0000000000e1';
  v_b UUID := '5b0e0000-0000-4000-8000-0000000000e2';
  v_c UUID := '5b0e0000-0000-4000-8000-0000000000e3';
  v_stored TEXT;
BEGIN
  -- The control character, the brackets and any format characters go; the
  -- visible text stays.
  SELECT display_name INTO v_stored FROM public.linked_identities WHERE user_id = v_a AND provider = 'discord';
  IF v_stored IS DISTINCT FROM 'DirtybName' THEN
    RAISE EXCEPTION 'a stored handle was not cleaned: %', v_stored;
  END IF;
  SELECT display_name INTO v_stored FROM public.linked_identities WHERE user_id = v_a AND provider = 'x';
  IF v_stored IS DISTINCT FROM 'Linked' THEN
    RAISE EXCEPTION 'a stored handle of nothing visible did not become Linked: %', v_stored;
  END IF;
  SELECT display_name INTO v_stored FROM public.linked_identities WHERE user_id = v_c AND provider = 'discord';
  IF v_stored IS DISTINCT FROM 'gus.goat' THEN
    RAISE EXCEPTION 'the cleanup rewrote a clean handle: %', v_stored;
  END IF;
  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_c);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c);
  RAISE NOTICE 'stored name cleanup assertions passed';
END $$;
SQL

echo "==> Asserting handles: a pal sees both, a stranger sees a Discord handle only by typing all of it"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := '5b0f0000-0000-4000-8000-0000000000f1';
  v_b UUID := '5b0f0000-0000-4000-8000-0000000000f2';
  v_d UUID := '5b0f0000-0000-4000-8000-0000000000f4';
  v_hash TEXT := pg_catalog.repeat('5b', 32);
  v_json JSONB;
  v_row JSONB;
  v_text TEXT;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_d);
  INSERT INTO public.players (user_id, username) VALUES (v_a, 'Seeker'), (v_b, 'Beatrix'), (v_d, 'Dilys')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;
  INSERT INTO public.linked_identities (user_id, provider, provider_user_id, display_name) VALUES
    (v_b, 'discord', '5b-handles-b', 'bea.rix.bear'),
    (v_b, 'x', '5b-handles-bx', 'beatrix_x'),
    (v_d, 'discord', '5b-handles-d', 'dilys.dog'),
    (v_d, 'x', '5b-handles-dx', 'dilys_x');
  -- Seeker and Dilys are pals; Seeker and Beatrix share a Discord server and
  -- have a request open between them.
  INSERT INTO public.friendships (user_low, user_high) VALUES (LEAST(v_a, v_d), GREATEST(v_a, v_d));
  INSERT INTO public.discord_guilds (user_id, guild_hash) VALUES (v_a, v_hash), (v_b, v_hash);
  INSERT INTO public.friend_requests (from_user, to_user, status) VALUES (v_a, v_b, 'pending');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);

  -- A stranger found by game name, whole or in part, gets the player and no handle.
  v_json := public.find_players('Beatrix');
  v_row := v_json->'rows'->0;
  IF v_row->>'username' <> 'Beatrix' OR jsonb_typeof(v_row->'discord_name') <> 'null' OR jsonb_typeof(v_row->'x_name') <> 'null' THEN
    RAISE EXCEPTION 'a name search showed a stranger''s handles: %', v_json;
  END IF;
  v_json := public.find_players('eatr');
  v_row := v_json->'rows'->0;
  IF v_row->>'username' <> 'Beatrix' OR jsonb_typeof(v_row->'discord_name') <> 'null' OR jsonb_typeof(v_row->'x_name') <> 'null' THEN
    RAISE EXCEPTION 'a partial name search showed a stranger''s handles: %', v_json;
  END IF;

  -- By the whole handle, case folded, the Discord handle comes back (and
  -- only that: the X handle is for pals).
  FOREACH v_text IN ARRAY ARRAY['bea.rix.bear', 'BEA.RIX.BEAR', '  Bea.Rix.Bear '] LOOP
    v_json := public.find_players(v_text);
    v_row := v_json->'rows'->0;
    IF jsonb_array_length(v_json->'rows') <> 1 OR v_row->>'username' <> 'Beatrix'
       OR v_row->>'discord_name' <> 'bea.rix.bear' OR jsonb_typeof(v_row->'x_name') <> 'null' THEN
      RAISE EXCEPTION 'the whole handle % did not find Beatrix with her Discord handle only: %', v_text, v_json;
    END IF;
    IF (v_row->>'rank')::int <> 2 THEN RAISE EXCEPTION 'an exact handle ranked %, not 2', v_row->>'rank'; END IF;
  END LOOP;

  -- Part of a handle finds nobody: a prefix or a substring would let the
  -- order of the answers spell the handle out.
  FOREACH v_text IN ARRAY ARRAY['bea.rix', 'rix.bear', 'bea.rix.bea', 'a.rix.bear'] LOOP
    v_json := public.find_players(v_text);
    IF jsonb_array_length(v_json->'rows') <> 0 THEN
      RAISE EXCEPTION 'part of a handle (%) found a player: %', v_text, v_json;
    END IF;
  END LOOP;

  -- The longest handle Discord allows (32) can be typed whole, and one
  -- character more than the search takes finds nobody.
  UPDATE public.linked_identities SET display_name = pg_catalog.repeat('b', 32)
   WHERE user_id = v_b AND provider = 'discord';
  v_json := public.find_players(pg_catalog.repeat('b', 32));
  IF jsonb_array_length(v_json->'rows') <> 1 OR v_json->'rows'->0->>'username' <> 'Beatrix'
     OR v_json->'rows'->0->>'discord_name' <> pg_catalog.repeat('b', 32) THEN
    RAISE EXCEPTION 'a 32-character handle could not be found by typing all of it: %', v_json;
  END IF;
  v_json := public.find_players(pg_catalog.repeat('b', 33));
  IF v_json->>'reason' <> 'missing' OR jsonb_array_length(v_json->'rows') <> 0 THEN
    RAISE EXCEPTION 'a 33-character search was not refused: %', v_json;
  END IF;
  UPDATE public.linked_identities SET display_name = 'bea.rix.bear'
   WHERE user_id = v_b AND provider = 'discord';

  -- A pal carries both handles on every search that finds them.
  v_json := public.find_players('Dilys');
  v_row := v_json->'rows'->0;
  IF v_row->>'relation' <> 'friend' OR v_row->>'discord_name' <> 'dilys.dog' OR v_row->>'x_name' <> 'dilys_x' THEN
    RAISE EXCEPTION 'a pal''s handles were hidden from the pal: %', v_json;
  END IF;
  v_json := public.find_players('lys');
  v_row := v_json->'rows'->0;
  IF v_row->>'discord_name' <> 'dilys.dog' OR v_row->>'x_name' <> 'dilys_x' THEN
    RAISE EXCEPTION 'a pal''s handles were hidden on a partial name: %', v_json;
  END IF;
  -- ...and the friends list still names them.
  IF NOT EXISTS (
    SELECT 1 FROM public.list_friends() f WHERE f.username = 'Dilys' AND f.discord_name = 'dilys.dog' AND f.x_name = 'dilys_x'
  ) THEN
    RAISE EXCEPTION 'list_friends lost a pal''s handles';
  END IF;

  -- The other two lists that used to carry a Discord handle no longer do.
  v_json := public.suggest_friends();
  IF jsonb_array_length(v_json->'rows') <> 1 OR v_json->'rows'->0->>'username' <> 'Beatrix' THEN
    RAISE EXCEPTION 'the shared-server suggestion changed: %', v_json;
  END IF;
  IF (v_json->'rows'->0) ? 'discord_name' OR v_json::text LIKE '%bea.rix.bear%' THEN
    RAISE EXCEPTION 'a suggestion carried a stranger''s Discord handle: %', v_json;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.list_friend_requests() r WHERE r.direction = 'out' AND r.username = 'Beatrix') THEN
    RAISE EXCEPTION 'list_friend_requests lost the pending request';
  END IF;
  IF EXISTS (SELECT 1 FROM public.list_friend_requests() r WHERE (pg_catalog.to_jsonb(r)) ? 'discord_name')
     OR (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r)) FROM public.list_friend_requests() r)::text LIKE '%bea.rix.bear%' THEN
    RAISE EXCEPTION 'a pending request carried the other side''s Discord handle';
  END IF;

  -- Still a signed-in call, and still not an anon one.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN
    PERFORM public.find_players('Beatrix');
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'anon could call find_players';
  EXCEPTION WHEN insufficient_privilege THEN
    EXECUTE 'RESET ROLE';
  END;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.list_friend_requests();
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'anon could call list_friend_requests';
  EXCEPTION WHEN insufficient_privilege THEN
    EXECUTE 'RESET ROLE';
  END;

  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b, v_d);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_d);
  RAISE NOTICE 'handle visibility assertions passed';
END $$;
SQL

echo "==> Asserting the handles_for_pals capability flag: seeded on with the rule, readable by clients, written by none"
# The client prints its sentences about linked handles only when this row says
# the server keeps the rule, because the client deploys at once and the
# migration that changes find_players may be applied days later. So the row has
# to arrive with the rule, be readable by the two roles a client signs in as,
# and be writable by neither: a client able to set it could print a promise the
# server does not keep.
HANDLES_FLAG_STEP="$(awk '/^INSERT INTO public.feature_flags/ { on = 1 } on { print } on && /;$/ { exit }' supabase/migrations/20261212150200_handles_for_pals.sql)"
test -n "$HANDLES_FLAG_STEP" || { echo "the handles migration lost its capability flag" >&2; exit 1; }
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_on     BOOLEAN;
  v_desc   TEXT;
  v_seen   BOOLEAN;
  v_role   TEXT;
  v_stmt   TEXT;
  v_denied BOOLEAN;
BEGIN
  -- (1) Seeded on, and the description says which file it vouches for.
  SELECT enabled, description INTO v_on, v_desc FROM public.feature_flags WHERE key = 'handles_for_pals';
  IF NOT FOUND THEN RAISE EXCEPTION 'the handles_for_pals flag was not seeded'; END IF;
  IF v_on IS NOT TRUE THEN RAISE EXCEPTION 'the handles_for_pals flag was seeded off'; END IF;
  IF v_desc NOT LIKE '%20261212150200%' THEN
    RAISE EXCEPTION 'the handles_for_pals flag does not name the migration it vouches for (%)', v_desc;
  END IF;

  -- (2) The anon key and a signed-in player both read it, as the client does.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', v_role);
    SELECT enabled INTO v_seen FROM public.feature_flags WHERE key = 'handles_for_pals';
    RESET ROLE;
    IF v_seen IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION '% could not read the handles_for_pals flag (saw %)', v_role, v_seen;
    END IF;
  END LOOP;

  -- (3) Neither writes it: not to switch it off, not to remove it, not to
  --     forge it over the top of the real one.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_stmt IN ARRAY ARRAY[
      $s$UPDATE public.feature_flags SET enabled = FALSE WHERE key = 'handles_for_pals'$s$,
      $s$DELETE FROM public.feature_flags WHERE key = 'handles_for_pals'$s$,
      $s$INSERT INTO public.feature_flags (key, enabled) VALUES ('handles_for_pals', FALSE) ON CONFLICT (key) DO UPDATE SET enabled = FALSE$s$
    ] LOOP
      v_denied := FALSE;
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', v_role);
        EXECUTE v_stmt;
      EXCEPTION WHEN insufficient_privilege THEN
        v_denied := TRUE;
      END;
      RESET ROLE;
      IF NOT v_denied THEN RAISE EXCEPTION '% could write the handles_for_pals flag: %', v_role, v_stmt; END IF;
    END LOOP;
  END LOOP;
  IF (SELECT enabled FROM public.feature_flags WHERE key = 'handles_for_pals') IS NOT TRUE THEN
    RAISE EXCEPTION 'a refused write still changed the handles_for_pals flag';
  END IF;

  RAISE NOTICE 'handles_for_pals flag assertions passed';
END $$;
SQL
# The seed is the migration's own statement, replayed: it puts a missing row
# back on, and leaves a flag the owner switched off exactly as they left it.
"${PSQL[@]}" -c "UPDATE public.feature_flags SET enabled = FALSE WHERE key = 'handles_for_pals';"
"${PSQL[@]}" -c "$HANDLES_FLAG_STEP"
HANDLES_FLAG_KEPT=$("${PSQL[@]}" -tA -c "SELECT enabled FROM public.feature_flags WHERE key = 'handles_for_pals';")
"${PSQL[@]}" -c "DELETE FROM public.feature_flags WHERE key = 'handles_for_pals';"
"${PSQL[@]}" -c "$HANDLES_FLAG_STEP"
HANDLES_FLAG_BACK=$("${PSQL[@]}" -tA -c "SELECT enabled FROM public.feature_flags WHERE key = 'handles_for_pals';")
"${PSQL[@]}" -c "$HANDLES_FLAG_STEP"
HANDLES_FLAG_ONCE=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM public.feature_flags WHERE key = 'handles_for_pals';")
if [ "$HANDLES_FLAG_KEPT" != "f" ] || [ "$HANDLES_FLAG_BACK" != "t" ] || [ "$HANDLES_FLAG_ONCE" != "1" ]; then
  echo "    FAIL replaying the capability flag's seed: after the owner switched it off enabled=$HANDLES_FLAG_KEPT (expected f), after its row was lost enabled=$HANDLES_FLAG_BACK (expected t), rows after a third run=$HANDLES_FLAG_ONCE (expected 1)" >&2
  exit 1
fi
echo "    ok   the flag is seeded on, read by both client roles, written by neither, and its seed respects a flag switched off"

echo "==> Asserting export_my_data: what the account holds, other people by name only, no secrets"
"${PSQL[@]}" <<'SQL'
CREATE FUNCTION pg_temp.expect(p_ok BOOLEAN, p_what TEXT) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'export_my_data: %', p_what; END IF;
END
$f$;

DO $$
DECLARE
  v_ids UUID[] := ARRAY(
    SELECT ('5b100000-0000-4000-8000-0000000000' || pg_catalog.lpad(g::text, 2, '0'))::uuid
    FROM pg_catalog.generate_series(1, 19) g ORDER BY g
  );
  v_names TEXT[] := ARRAY[
    'Exporter', 'Friendly', 'Rita', 'Dana', 'Quin', 'Toby', 'Uma', 'Wren', 'Zed', 'Kit',
    'Yara', 'Sage', 'Vic', 'Moss', 'Nia', 'Orla', 'Pike', 'Cato', 'Empty'
  ];
  v_e UUID := v_ids[1];  v_f UUID := v_ids[2];  v_r UUID := v_ids[3];  v_d UUID := v_ids[4];
  v_q UUID := v_ids[5];  v_t UUID := v_ids[6];  v_u UUID := v_ids[7];  v_w UUID := v_ids[8];
  v_z UUID := v_ids[9];  v_k UUID := v_ids[10]; v_y UUID := v_ids[11]; v_s UUID := v_ids[12];
  v_v UUID := v_ids[13]; v_m UUID := v_ids[14]; v_n UUID := v_ids[15]; v_o UUID := v_ids[16];
  v_p UUID := v_ids[17]; v_c UUID := v_ids[18]; v_g UUID := v_ids[19];
  v_gang UUID;
  v_match UUID;
  v_ticket UUID;
  v_x JSONB;
  v_text TEXT;
  v_marker TEXT;
  v_denied BOOLEAN;
  v_keys TEXT[];
BEGIN
  INSERT INTO auth.users (id, email)
  SELECT i, CASE WHEN i = v_e THEN 'exporter-5b@example.com' END FROM unnest(v_ids) i;
  INSERT INTO public.players (user_id, username)
  SELECT v_ids[g], v_names[g] FROM pg_catalog.generate_series(1, 19) g
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;
  UPDATE public.players SET coins = 777, wins = 11, losses = 4, level = 9, xp = 4321 WHERE user_id = v_e;

  -- The exporter has a row in every table the export is meant to cover, and
  -- the other players have the rows that point at the exporter.
  INSERT INTO public.user_gems (user_id, gems, total_purchased) VALUES (v_e, 321, 100)
  ON CONFLICT (user_id) DO UPDATE SET gems = 321, total_purchased = 100;
  INSERT INTO public.player_saves (user_id, save, rev) VALUES (v_e, '{"marker": "save-5b"}', 7);
  INSERT INTO public.purchases (user_id, bundle_id, gems_granted, stripe_session_id, amount_paid, payment_intent)
  VALUES (v_e, 'gems_small', 100, 'cs_secretsession_5b', 499, 'pi_secretintent_5b');
  INSERT INTO public.player_activity (user_id) VALUES (v_e);
  INSERT INTO public.admins (user_id) VALUES (v_e);
  INSERT INTO public.checkout_holds (user_id, bundle_id, stripe_session_id, checkout_url, expires_at)
  VALUES (v_e, 'gems_starter', 'cs_hold_secret_5b', 'https://checkout.example.test/pay/secret-5b', pg_catalog.now() + INTERVAL '20 minutes');

  INSERT INTO public.friendships (user_low, user_high) VALUES (LEAST(v_e, v_f), GREATEST(v_e, v_f));
  INSERT INTO public.friend_requests (from_user, to_user, status) VALUES
    (v_e, v_r, 'pending'), (v_e, v_d, 'declined'), (v_q, v_e, 'pending');
  INSERT INTO public.follows (follower, followee) VALUES (v_e, v_w), (v_z, v_e);
  INSERT INTO public.player_blocks (blocker, blocked) VALUES (v_e, v_t), (v_u, v_e);
  INSERT INTO public.player_reports (reporter, target, reason, day_key) VALUES
    (v_e, v_k, 'spam', CURRENT_DATE), (v_y, v_e, 'name', CURRENT_DATE);
  INSERT INTO public.linked_identities (user_id, provider, provider_user_id, display_name) VALUES
    (v_e, 'discord', 'provider-secret-id-5b', 'dev.bear'), (v_e, 'x', 'x-secret-id-5b', 'dev_x');
  INSERT INTO public.discord_guilds (user_id, guild_hash) VALUES (v_e, 'guildhash-5b-1'), (v_e, 'guildhash-5b-2');
  INSERT INTO public.friend_invites (code, inviter, uses) VALUES ('5b5b5b5b5b01', v_e, 3), ('5b5b5b5b5b02', v_v, 1);
  INSERT INTO public.friend_invite_redemptions (code, redeemer) VALUES ('5b5b5b5b5b01', v_s), ('5b5b5b5b5b02', v_e);
  INSERT INTO public.friend_challenges (challenger_id, friend_id, mode) VALUES (v_e, v_m, 'ghost');
  INSERT INTO public.gangs (name, tag, founder) VALUES ('Brass Ten', 'B5B', v_e) RETURNING id INTO v_gang;
  INSERT INTO public.gang_members (user_id, gang_id) VALUES (v_e, v_gang);
  INSERT INTO public.referrals (referee, referrer, season_id) VALUES (v_e, v_n, '2026-W50'), (v_o, v_e, '2026-W50');

  INSERT INTO public.ladder_players (user_id, season_id, day_key, rating, peak_rating, wins, losses, referral_code, rival_id)
  VALUES (v_e, '2026-W50', CURRENT_DATE, 1111, 1234, 5, 2, 'refcode5b', v_p);
  INSERT INTO public.ghost_decks (user_id, code, deck, label) VALUES (v_e, 'ghostcode5b', ARRAY[1,2,3,4,5,6,7,8,9,10], 'Saved deck');
  INSERT INTO public.ladder_matches (
    challenger_id, ghost_id, kind, deck, rival_name, label, challenger_rating, ghost_rating, season_id, status, won, delta, reported_at
  ) VALUES
    (v_e, v_p, 'queue', ARRAY[5551234,5551235,5551236,5551237,5551238,5551239,5551240,5551241], 'Pike', 'Pike deck', 1000, 1010, '2026-W50', 'reported', true, 12, pg_catalog.now()),
    (v_c, v_e, 'challenge', ARRAY[1,2,3,4,5,6,7,8], 'Exporter', 'Saved deck', 1005, 1111, '2026-W50', 'reported', true, 12, pg_catalog.now());
  INSERT INTO public.cup_entries (season_id, user_id) VALUES ('2026-W50', v_e);

  INSERT INTO public.pvp_matches (kind, seed, state, setup, rules, state_hash, status, winner_seat, finish_reason, finished_at)
  VALUES ('friend', 5, '{"marker": "state-secret-5b"}', '{}', '{}', 'hash5b', 'finished', 'a', 'concede', pg_catalog.now())
  RETURNING id INTO v_match;
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_match, v_e, 'a', 1500, 'Exporter'), (v_match, v_p, 'b', 1480, 'Pike');
  INSERT INTO public.pvp_queue (user_id, deck, rating, display_name, claim_token)
  VALUES (v_e, ARRAY[1,2,3], 1500, 'Exporter', '5b5b5b5b-5b5b-4b5b-8b5b-5b5b5b5b5b5b');
  INSERT INTO public.pvp_invites (code, host_id, deck, rating, display_name, kind, rules)
  VALUES ('pvpinv5b', v_e, ARRAY[1,2,3], 1500, 'Exporter', 'friend', '{}');
  INSERT INTO public.match_replays (match_id, owner_id, opponent_id, kind, privacy, share_code, log)
  VALUES (v_match, v_e, v_p, 'pvp', 'friends', 'share5bcode', '{"marker": "logline5b"}');
  INSERT INTO public.pvp_views (match_id, user_id, version, payload) VALUES (v_match, v_e, 1, '{"marker": "view-secret-5b"}');

  INSERT INTO public.notification_prefs (user_id) VALUES (v_e);
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
  VALUES (v_e, 'https://push.example.test/send/secret-path-5b', 'p256dh-secret-5b', 'auth-secret-5b');
  INSERT INTO public.push_inbox (user_id, kind, title, body, url)
  VALUES (v_e, 'challenge', 'Inbox title 5b', 'Inbox body 5b', '/?secret=url-5b');
  INSERT INTO public.push_outbox (user_id, kind, title, body, url, sent_at)
  VALUES (v_e, 'friend', 'Outbox title 5b', 'Outbox body 5b', '/?secret=outurl-5b', pg_catalog.now());
  INSERT INTO public.presence_prefs (user_id, appear_offline) VALUES (v_e, true);
  INSERT INTO public.player_presence (user_id, status) VALUES (v_e, 'bar');
  INSERT INTO public.player_focus (user_id, focused) VALUES (v_e, true);
  INSERT INTO public.push_debounce (user_id, kind, actor) VALUES (v_e, 'friends_online', v_p);
  INSERT INTO public.push_hourly (user_id, window_start, sent) VALUES (v_e, pg_catalog.now(), 1);

  INSERT INTO public.pack_owned (user_id, card_id) VALUES (v_e, '1'), (v_e, '10');
  INSERT INTO public.pack_wallet (user_id, pity, opens) VALUES (v_e, 4, 12);
  INSERT INTO public.pack_receipts (user_id, nonce, coins) VALUES (v_e, 'nonce-secret-5b', 55);
  INSERT INTO public.convenience_unlocks (user_id, instant_open) VALUES (v_e, true);
  INSERT INTO public.convenience_uses (user_id, day, sku, used) VALUES (v_e, CURRENT_DATE, 'instant_open', 2);
  INSERT INTO public.reward_tickets (user_id, kind) VALUES (v_e, 'house') RETURNING id INTO v_ticket;
  INSERT INTO public.retention_marks (user_id, mark) VALUES (v_e, 'mark-5b');
  INSERT INTO public.party_doors (user_id, season_id, door_date, coins) VALUES (v_e, 'naughty-list', CURRENT_DATE, 40);
  INSERT INTO public.coin_grant_state (user_id, daily_streak, daily_shields, last_daily_on) VALUES (v_e, 6, 1, CURRENT_DATE);
  -- A night grant: the trigger on this table credits players.coins only for a
  -- daily or a morning row (deferred, to the commit, past this account's
  -- deletion below), and this player's coins are asserted as they are.
  INSERT INTO public.timed_coin_grants (user_id, kind, period, coins) VALUES (v_e, 'night', '2026-12-12', 55);
  INSERT INTO public.coin_doubler_spans (user_id, nonce, starts_at, ends_at)
  VALUES (v_e, 'doubler-nonce-secret-5b', pg_catalog.now(), pg_catalog.now() + INTERVAL '1 hour');
  INSERT INTO public.economy_wallet (user_id, accepted, mac) VALUES (v_e, '{"coins": 777}'::jsonb, 'mac-secret-5b');
  INSERT INTO public.save_tamper_log (user_id, reason, detail) VALUES (v_e, 'economy', '{"marker": "tamper-detail-5b"}'::jsonb);

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_e::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_x := public.export_my_data();
  EXECUTE 'RESET ROLE';
  v_text := v_x::text;

  SELECT pg_catalog.array_agg(k ORDER BY k) INTO v_keys FROM pg_catalog.jsonb_object_keys(v_x) k;
  PERFORM pg_temp.expect(v_keys = ARRAY[
    'account', 'email', 'exported_at', 'gems', 'ladder', 'left_out', 'notifications', 'packs',
    'player', 'purchases', 'pvp', 'replays', 'rewards', 'save', 'social'
  ], 'the file has the wrong sections: ' || v_keys::text);

  -- What the screen has always shown.
  PERFORM pg_temp.expect(v_x->>'email' = 'exporter-5b@example.com', 'email');
  PERFORM pg_temp.expect(v_x #>> '{player,username}' = 'Exporter' AND (v_x #>> '{player,coins}')::int = 777
    AND (v_x #>> '{player,level}')::int = 9 AND v_x->'player' ? 'created_at' AND v_x->'player' ? 'house_title'
    AND NOT (v_x->'player' ? 'user_id'), 'player');
  PERFORM pg_temp.expect(v_x #>> '{save,marker}' = 'save-5b', 'save');
  PERFORM pg_temp.expect((v_x #>> '{gems,gems}')::int = 321 AND (v_x #>> '{gems,total_purchased}')::int = 100
    AND NOT (v_x->'gems' ? 'user_id'), 'gems');
  PERFORM pg_temp.expect(jsonb_array_length(v_x->'purchases') = 1
    AND (SELECT pg_catalog.array_agg(k ORDER BY k) FROM pg_catalog.jsonb_object_keys(v_x #> '{purchases,0}') k)
        = ARRAY['amount_paid', 'bundle_id', 'created_at', 'gems_granted', 'status'], 'purchases');

  -- The account.
  PERFORM pg_temp.expect(v_x #>> '{account,last_seen}' IS NOT NULL AND v_x #>> '{account,staff_since}' IS NOT NULL
    AND (v_x #>> '{account,cloud_save,rev}')::int = 7, 'account');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{account,open_checkouts}') = 1
    AND v_x #>> '{account,open_checkouts,0,bundle_id}' = 'gems_starter', 'open checkouts');

  -- Social: names, never ids; what the player did, not what was done to them.
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,friends}') = 1 AND v_x #>> '{social,friends,0,name}' = 'Friendly', 'friends');
  PERFORM pg_temp.expect((SELECT pg_catalog.array_agg(r->>'name' || ':' || (r->>'direction') || ':' || (r->>'status') ORDER BY r->>'name')
      FROM jsonb_array_elements(v_x #> '{social,friend_requests}') r)
    = ARRAY['Quin:received:pending', 'Rita:sent:pending'], 'friend requests: ' || (v_x #>> '{social,friend_requests}'));
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,following}') = 1 AND v_x #>> '{social,following,0,name}' = 'Wren'
    AND (v_x #>> '{social,followers}')::int = 1, 'follows');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,blocked}') = 1 AND v_x #>> '{social,blocked,0,name}' = 'Toby', 'blocks I made');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,reports_filed}') = 1 AND v_x #>> '{social,reports_filed,0,name}' = 'Kit'
    AND v_x #>> '{social,reports_filed,0,reason}' = 'spam', 'reports I filed');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,linked_logins}') = 2
    AND (SELECT pg_catalog.array_agg(l->>'provider' || ':' || (l->>'display_name') ORDER BY l->>'provider')
        FROM jsonb_array_elements(v_x #> '{social,linked_logins}') l) = ARRAY['discord:dev.bear', 'x:dev_x'], 'linked logins');
  PERFORM pg_temp.expect((v_x #>> '{social,discord_servers}')::int = 2, 'discord servers are a count');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,invites_made}') = 1 AND (v_x #>> '{social,invites_made,0,times_used}')::int = 3, 'invites made');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,invites_taken}') = 1 AND v_x #>> '{social,invites_taken,0,from}' = 'Vic', 'invites taken');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,challenges}') = 1 AND v_x #>> '{social,challenges,0,direction}' = 'sent'
    AND v_x #>> '{social,challenges,0,name}' = 'Moss', 'challenges');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{social,gangs}') = 1 AND v_x #>> '{social,gangs,0,name}' = 'Brass Ten'
    AND (v_x #>> '{social,gangs,0,founded_by_you}')::boolean AND v_x #>> '{social,gangs,0,joined_at}' IS NOT NULL, 'gang');
  PERFORM pg_temp.expect(v_x #>> '{social,referred_by,name}' = 'Nia' AND (v_x #>> '{social,referrals_made}')::int = 1, 'referrals');

  -- The ladder.
  PERFORM pg_temp.expect((v_x #>> '{ladder,rating,rating}')::int = 1111 AND (v_x #>> '{ladder,rating,peak_rating}')::int = 1234
    AND v_x #>> '{ladder,rating,rival}' = 'Pike' AND NOT (v_x #> '{ladder,rating}' ? 'rival_id')
    AND NOT (v_x #> '{ladder,rating}' ? 'user_id') AND NOT (v_x #> '{ladder,rating}' ? 'referral_code'), 'ladder rating');
  PERFORM pg_temp.expect(v_x #>> '{ladder,deck_on_the_bar,label}' = 'Saved deck' AND jsonb_array_length(v_x #> '{ladder,deck_on_the_bar,deck}') = 10
    AND NOT (v_x #> '{ladder,deck_on_the_bar}' ? 'code'), 'deck on the bar');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{ladder,fights}') = 1 AND v_x #>> '{ladder,fights,0,against}' = 'Pike'
    AND (v_x #>> '{ladder,fights,0,won}')::boolean AND (v_x #>> '{ladder,fights,0,delta}')::int = 12
    AND NOT (v_x #> '{ladder,fights,0}' ? 'deck'), 'fights I started');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{ladder,fights_against_your_deck}') = 1
    AND NOT (v_x #>> '{ladder,fights_against_your_deck,0,you_won}')::boolean, 'fights against my deck');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{ladder,cup_entries}') = 1, 'cup entries');

  -- Live matches and replays.
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{pvp,matches}') = 1 AND v_x #>> '{pvp,matches,0,against}' = 'Pike'
    AND v_x #>> '{pvp,matches,0,result}' = 'won' AND v_x #>> '{pvp,matches,0,seat}' = 'a'
    AND v_x #>> '{pvp,matches,0,finish_reason}' = 'concede', 'live matches');
  PERFORM pg_temp.expect((v_x #>> '{pvp,queue,rating}')::int = 1500 AND NOT (v_x #> '{pvp,queue}' ? 'claim_token'), 'queue entry');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{pvp,invites_hosted}') = 1 AND NOT (v_x #> '{pvp,invites_hosted,0}' ? 'code'), 'invites hosted');
  PERFORM pg_temp.expect(jsonb_array_length(v_x->'replays') = 1 AND v_x #>> '{replays,0,against}' = 'Pike'
    AND (v_x #>> '{replays,0,shared}')::boolean AND v_x #>> '{replays,0,privacy}' = 'friends'
    AND NOT (v_x #> '{replays,0}' ? 'log') AND NOT (v_x #> '{replays,0}' ? 'share_code'), 'replays');

  -- Alerts, presence, packs, rewards.
  PERFORM pg_temp.expect((v_x #>> '{notifications,preferences,enabled}') IS NOT NULL AND NOT (v_x #> '{notifications,preferences}' ? 'user_id'), 'notification preferences');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{notifications,devices}') = 1
    AND v_x #>> '{notifications,devices,0,service}' = 'push.example.test', 'push devices are a host');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{notifications,inbox}') = 1 AND v_x #>> '{notifications,inbox,0,title}' = 'Inbox title 5b'
    AND jsonb_array_length(v_x #> '{notifications,sent}') = 1 AND v_x #>> '{notifications,sent,0,body}' = 'Outbox body 5b', 'inbox and sent');
  PERFORM pg_temp.expect((v_x #>> '{notifications,presence,appear_offline}')::boolean AND v_x #>> '{notifications,presence,status}' = 'bar'
    AND (v_x #>> '{notifications,presence,tab_in_view}')::boolean, 'presence');
  PERFORM pg_temp.expect(v_x #> '{packs,owned}' = '["1", "10"]'::jsonb AND (v_x #>> '{packs,wallet,pity}')::int = 4
    AND NOT (v_x #> '{packs,wallet}' ? 'user_id'), 'pack ledger');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{packs,receipts}') = 1 AND (v_x #>> '{packs,receipts,0,coins}')::int = 55
    AND NOT (v_x #> '{packs,receipts,0}' ? 'nonce') AND NOT (v_x #> '{packs,receipts,0}' ? 'user_id'), 'pack receipts');
  PERFORM pg_temp.expect((v_x #>> '{packs,conveniences,unlocked,instant_open}')::boolean
    AND jsonb_array_length(v_x #> '{packs,conveniences,used}') = 1 AND (v_x #>> '{packs,conveniences,used,0,used}')::int = 2, 'conveniences');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{rewards,tickets}') = 1 AND NOT (v_x #> '{rewards,tickets,0}' ? 'id')
    AND v_x #>> '{rewards,tickets,0,kind}' = 'house', 'reward tickets');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{rewards,retention_marks}') = 1 AND v_x #>> '{rewards,retention_marks,0,mark}' = 'mark-5b'
    AND jsonb_array_length(v_x #> '{rewards,party_doors}') = 1 AND (v_x #>> '{rewards,party_doors,0,coins}')::int = 40, 'marks and party doors');
  -- The server's own books: the coins it paid, the streak, the doubler windows
  -- (their two times, not the nonce) and its copy of the amounts (not its mark).
  PERFORM pg_temp.expect((v_x #>> '{rewards,coin_grants,state,daily_streak}')::int = 6
    AND (v_x #>> '{rewards,coin_grants,state,daily_shields}')::int = 1
    AND NOT (v_x #> '{rewards,coin_grants,state}' ? 'user_id'), 'the coin grant state');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{rewards,coin_grants,grants}') = 1
    AND v_x #>> '{rewards,coin_grants,grants,0,kind}' = 'night' AND (v_x #>> '{rewards,coin_grants,grants,0,coins}')::int = 55
    AND NOT (v_x #> '{rewards,coin_grants,grants,0}' ? 'user_id'), 'the coin grants');
  PERFORM pg_temp.expect(jsonb_array_length(v_x #> '{rewards,coin_grants,doubler}') = 1
    AND (v_x #> '{rewards,coin_grants,doubler,0}') ?& ARRAY['starts_at', 'ends_at']
    AND NOT (v_x #> '{rewards,coin_grants,doubler,0}' ? 'nonce'), 'the doubler windows are their two times');
  PERFORM pg_temp.expect((v_x #>> '{rewards,server_economy,accepted,coins}')::int = 777
    AND v_x #> '{rewards,server_economy}' ? 'anchored_at'
    AND NOT (v_x #> '{rewards,server_economy}' ? 'mac') AND NOT (v_x #> '{rewards,server_economy}' ? 'players_coins_mark'), 'the accepted amounts, without the house''s marks');

  -- No secret, no capability, nobody else's identity or deck, whichever
  -- section it might have slipped into.
  FOREACH v_marker IN ARRAY ARRAY[
    'cs_secretsession_5b', 'pi_secretintent_5b', 'cs_hold_secret_5b', 'checkout.example.test',
    'provider-secret-id-5b', 'x-secret-id-5b', 'guildhash-5b',
    '5b5b5b5b5b01', '5b5b5b5b5b02', 'refcode5b', 'ghostcode5b', '5551234', 'pvpinv5b',
    '5b5b5b5b-5b5b-4b5b-8b5b-5b5b5b5b5b5b', 'share5bcode', 'logline5b', 'state-secret-5b', 'view-secret-5b',
    'secret-path-5b', 'p256dh-secret-5b', 'auth-secret-5b', 'url-5b', 'nonce-secret-5b', v_ticket::text,
    '5b100000-0000-4000-8000', 'doubler-nonce-secret-5b', 'mac-secret-5b', 'tamper-detail-5b'
  ] LOOP
    IF pg_catalog.strpos(v_text, v_marker) > 0 THEN
      RAISE EXCEPTION 'export_my_data carried %', v_marker;
    END IF;
  END LOOP;
  -- Who blocked, reported, followed or fought the player, and who the player
  -- sent a request that was turned down, is theirs, not the player's.
  FOREACH v_marker IN ARRAY ARRAY['Uma', 'Yara', 'Zed', 'Sage', 'Orla', 'Dana', 'Cato'] LOOP
    IF pg_catalog.strpos(v_text, v_marker) > 0 THEN
      RAISE EXCEPTION 'export_my_data named % (somebody who did something to the player, not the other way round)', v_marker;
    END IF;
  END LOOP;

  -- A new account with nothing yet: every section is there, empty.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_g::text, 'role', 'authenticated')::text, true);
  v_x := public.export_my_data();
  PERFORM pg_temp.expect(v_x #>> '{player,username}' = 'Empty' AND v_x->'save' = 'null'::jsonb
    AND v_x->'purchases' = '[]'::jsonb AND v_x->'replays' = '[]'::jsonb AND v_x #> '{social,friends}' = '[]'::jsonb
    AND v_x #> '{ladder,fights}' = '[]'::jsonb AND v_x #> '{pvp,matches}' = '[]'::jsonb AND v_x #> '{packs,owned}' = '[]'::jsonb
    AND v_x #> '{notifications,devices}' = '[]'::jsonb AND v_x #> '{rewards,tickets}' = '[]'::jsonb
    AND v_x #> '{rewards,coin_grants,grants}' = '[]'::jsonb AND v_x #> '{rewards,coin_grants,doubler}' = '[]'::jsonb
    AND v_x #> '{rewards,coin_grants,state}' = 'null'::jsonb AND v_x #> '{rewards,server_economy}' = 'null'::jsonb
    AND v_x #> '{ladder,rating}' = 'null'::jsonb AND (v_x #>> '{social,followers}')::int = 0, 'an empty account exported oddly: ' || v_x::text);

  -- Still three an hour, still not anon, still not without a session.
  PERFORM public.export_my_data();
  PERFORM public.export_my_data();
  v_denied := FALSE;
  BEGIN
    PERFORM public.export_my_data();
  EXCEPTION WHEN OTHERS THEN
    v_denied := SQLSTATE = 'PT429';
  END;
  PERFORM pg_temp.expect(v_denied, 'a fourth export in the hour was not slowed down');
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM public.export_my_data();
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.expect(v_denied, 'anon could call export_my_data');
  PERFORM set_config('request.jwt.claims', '', true);
  v_denied := FALSE;
  BEGIN
    PERFORM public.export_my_data();
  EXCEPTION WHEN OTHERS THEN
    v_denied := SQLSTATE = 'PT401';
  END;
  PERFORM pg_temp.expect(v_denied, 'export_my_data answered a caller with no session');

  -- A sale outlives its account (user_id goes to NULL), and a match belongs to
  -- no account: both are cleared by hand.
  DELETE FROM public.purchases WHERE stripe_session_id = 'cs_secretsession_5b';
  DELETE FROM public.rate_limits WHERE user_id = ANY (v_ids);
  DELETE FROM auth.users WHERE id = ANY (v_ids);
  DELETE FROM public.pvp_matches WHERE id = v_match;
  RAISE NOTICE 'export content assertions passed';
END $$;
SQL

echo "==> Asserting the export has a place for every table keyed to an account, or a reason why not"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  -- Tables with a foreign key to auth.users that export_my_data leaves out on
  -- purpose. Adding a name here is a decision about someone's data, with a
  -- reason, not a way to make this check pass:
  --   push_debounce  throttle bookkeeping, keyed on the other players' ids
  --   push_hourly    a per-hour send counter
  --   pvp_views      a cache of the live match as the player sees it, rebuilt
  --                  from the match (whose record is exported under pvp)
  --   save_tamper_log  the house's own record of the uploads it corrected and
  --                  why; a log of what was noticed is a guide to the next
  --                  attempt (the amounts it corrected are exported under
  --                  rewards.server_economy)
  --   reward_claims  the server's pay-once keys for quests, the pass, sets
  --                  and the rest; the same claims already sit on the save
  --                  the export includes, and the coins they paid are on
  --                  the player row
  --   reward_progress  the level-up bonus cursor; the level itself is on
  --                  the player row and the save
  v_skipped TEXT[] := ARRAY['push_debounce', 'push_hourly', 'pvp_views', 'save_tamper_log', 'reward_claims', 'reward_progress'];
  -- Tables keyed to a user by a plain user_id column and no foreign key, which
  -- nothing cascades and no foreign-key check can see. Also left out on purpose:
  --   pvp_actions    the idempotency log of moves submitted in a match (the
  --                  match itself is exported); delete_my_account removes the
  --                  leaver's own rows, the opponent's moves live with the match
  --   rate_limits    request bookkeeping; delete_my_account clears it itself
  v_unkeyed TEXT[] := ARRAY['pvp_actions', 'rate_limits'];
  v_def TEXT;
  v_fk TEXT[];
  v_nofk TEXT[];
  t TEXT;
  v_missing TEXT := '';
  v_lying TEXT := '';
  v_stale TEXT := '';
BEGIN
  -- The function as stored, less its comments, so a table named only in a
  -- comment does not count as exported.
  v_def := pg_catalog.regexp_replace(
    pg_catalog.pg_get_functiondef('public.export_my_data()'::regprocedure), '--[^' || chr(10) || ']*', '', 'g'
  );

  SELECT pg_catalog.array_agg(DISTINCT c.relname::text) INTO v_fk
  FROM pg_catalog.pg_constraint k
  JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
  WHERE k.contype = 'f' AND k.confrelid = 'auth.users'::regclass AND k.connamespace = 'public'::regnamespace;

  SELECT pg_catalog.array_agg(DISTINCT c.relname::text) INTO v_nofk
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  WHERE a.attname = 'user_id' AND a.atttypid = 'uuid'::regtype AND a.attnum > 0 AND NOT a.attisdropped
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint k
      WHERE k.contype = 'f' AND k.conrelid = c.oid AND k.confrelid = 'auth.users'::regclass AND a.attnum = ANY (k.conkey)
    );

  FOREACH t IN ARRAY v_fk LOOP
    IF v_def ~ ('public\.' || t || '\y') THEN
      IF t = ANY (v_skipped) THEN v_lying := v_lying || '  ' || t || chr(10); END IF;
    ELSIF NOT (t = ANY (v_skipped)) THEN
      v_missing := v_missing || '  ' || t || chr(10);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY v_skipped LOOP
    IF NOT (t = ANY (v_fk)) THEN v_stale := v_stale || '  ' || t || chr(10); END IF;
  END LOOP;
  IF v_missing <> '' THEN
    RAISE EXCEPTION E'export_my_data does not read these tables, which have a foreign key to auth.users, so the account file leaves their rows out while delete_my_account removes them:\n%Add the caller''s own rows to the export (other players by display name only, no secrets or capabilities), or name the table in the skipped list of this check with the reason.', v_missing;
  END IF;
  IF v_lying <> '' THEN
    RAISE EXCEPTION E'these tables are named as deliberately not exported but export_my_data reads them; update the list:\n%', v_lying;
  END IF;
  IF v_stale <> '' THEN
    RAISE EXCEPTION E'these tables are named as deliberately not exported but no longer have a foreign key to auth.users; drop them from the list:\n%', v_stale;
  END IF;

  FOREACH t IN ARRAY v_nofk LOOP
    IF NOT (t = ANY (v_unkeyed)) THEN
      RAISE EXCEPTION 'public.% has a user_id column and no foreign key to auth.users, so neither delete_my_account nor this check can see it: give it the foreign key, or export it and say so here', t;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY v_unkeyed LOOP
    IF NOT (t = ANY (v_nofk)) THEN
      RAISE EXCEPTION 'public.% is named as a keyed table with no foreign key, but it is gone or has one now; update the list', t;
    END IF;
  END LOOP;

  RAISE NOTICE 'export coverage assertions passed (% tables keyed to auth.users, % left out on purpose)', pg_catalog.cardinality(v_fk), pg_catalog.cardinality(v_skipped);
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
  -- (These two used to be https://push.example/...; save_push_subscription now
  -- refuses a host that is not a push service, so they use a real one.)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.save_push_subscription('https://fcm.googleapis.com/fcm/send/bea', 'abcdefghij', 'klmnopqrst');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'could not save a subscription: %', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  PERFORM public.save_push_subscription('https://fcm.googleapis.com/fcm/send/ada', 'abcdefghij', 'klmnopqrst');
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
    PERFORM public.drop_push_endpoint('https://fcm.googleapis.com/fcm/send/bea');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'a player could prune someone else''s subscription'; END IF;

  RAISE NOTICE 'push notification assertions passed';
END $$;
SQL

echo "==> Asserting push endpoints: only the push services, five to a player, nothing refused left behind"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_host   UUID := 'd3a10000-0000-4000-8000-00000000a111';
  v_cap    UUID := 'd3b10000-0000-4000-8000-00000000b222';
  v_other  UUID := 'd3c10000-0000-4000-8000-00000000c333';
  v_over   UUID := 'd3d10000-0000-4000-8000-00000000d444';
  v_json   JSONB;
  v_e      TEXT;
  v_n      INTEGER;
  v_id     UUID;
  v_at     TIMESTAMPTZ;
  v_kept   TEXT;
  i        INTEGER;
  -- What each browser family registers.
  v_ok TEXT[] := ARRAY[
    'https://fcm.googleapis.com/fcm/send/dQw4w9WgXcQ:APA91bGexampleexampleexample',
    'https://fcm.googleapis.com/wp/ExampleToken_-1',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABexample',
    'https://web.push.apple.com/QExample_token-1',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2fexample%3d',
    'https://db5p.notify.windows.com/w/?token=BQYAAAB'
  ];
  -- What the old check (^https://) let through, and ways to dress a bad host
  -- as a good one. The last eleven are a good host with one dot spoiled: the
  -- pattern spells twelve literal dots and an unescaped one matches any
  -- character, so each name is what one dropped backslash would let in
  -- (evil-push.apple.com, above, is the twelfth, the Apple label dot's).
  v_bad TEXT[] := ARRAY[
    'https://127.0.0.1:9/x',
    'https://169.254.169.254/latest/meta-data/?a=1',
    'https://kong:8000/rest/v1/',
    'https://localhost/x',
    'https://[::1]/x',
    'https://2130706433/x',
    'https://example.com/push',
    'http://fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com@evil.example/x',
    'https://evil.example\@fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilfcm.googleapis.com/x',
    'https://sub.fcm.googleapis.com/x',
    'https://evil.example/fcm.googleapis.com/',
    'https://evil.example/?u=https://fcm.googleapis.com/',
    'https://push.apple.com/x',
    'https://evil-push.apple.com/x',
    'https://web.push.apple.com.evil.example/x',
    'https://push.services.mozilla.com/x',
    'https://notify.windows.com/x',
    'https://fcm.googleapis.com:443/x',
    'https://fcm.googleapis.com:8443/x',
    'https://FCM.googleapis.com/x',
    'https://fcm.googleapis.com',
    'https://fcm-googleapis.com/x',
    'https://fcm.googleapis-com/x',
    'https://evil-push.services.mozilla.com/x',
    'https://x.push-services.mozilla.com/x',
    'https://x.push.services-mozilla.com/x',
    'https://x.push.services.mozilla-com/x',
    'https://x.push-apple.com/x',
    'https://x.push.apple-com/x',
    'https://evil-notify.windows.com/x',
    'https://x.notify-windows.com/x',
    'https://x.notify.windows-com/x',
    ''
  ];
BEGIN
  INSERT INTO auth.users (id) VALUES (v_host), (v_cap), (v_other), (v_over) ON CONFLICT DO NOTHING;

  -- The host check is the definers' own helper, not a client RPC; the save
  -- function keeps its grants and its pinned search_path.
  IF has_function_privilege('anon', 'public.push_endpoint_allowed(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.push_endpoint_allowed(text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.push_endpoint_allowed(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a client role can EXECUTE the push host check';
  END IF;
  IF has_function_privilege('anon', 'public.save_push_subscription(text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.save_push_subscription(text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'save_push_subscription lost its grants';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = 'public.save_push_subscription(text,text,text)'::regprocedure
      AND prosecdef AND proconfig @> ARRAY['search_path=""']
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = 'public.push_endpoint_allowed(text)'::regprocedure
      AND proconfig @> ARRAY['search_path=""']
  ) THEN
    RAISE EXCEPTION 'the push endpoint functions do not pin their search_path';
  END IF;

  FOREACH v_e IN ARRAY v_ok LOOP
    IF NOT public.push_endpoint_allowed(v_e) THEN
      RAISE EXCEPTION 'a real push endpoint was refused: %', v_e;
    END IF;
  END LOOP;
  FOREACH v_e IN ARRAY v_bad LOOP
    IF public.push_endpoint_allowed(v_e) THEN
      RAISE EXCEPTION 'an endpoint that is not a push service was allowed: %', v_e;
    END IF;
  END LOOP;
  IF public.push_endpoint_allowed(NULL) THEN RAISE EXCEPTION 'NULL was allowed as an endpoint'; END IF;

  -- Through the function, as a signed-in player: a refused host is refused and
  -- writes nothing, and the older checks still answer first for what they
  -- always caught.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  FOREACH v_e IN ARRAY ARRAY['https://127.0.0.1:9/x', 'https://169.254.169.254/latest/meta-data/?a=1', 'https://fcm.googleapis.com@evil.example/x'] LOOP
    v_json := public.save_push_subscription(v_e, 'abcdefghij', 'klmnopqrst');
    IF v_json IS DISTINCT FROM '{"ok": false, "reason": "unsupported"}'::jsonb THEN
      RAISE EXCEPTION 'a refused host was not refused (%): %', v_e, v_json;
    END IF;
  END LOOP;
  v_json := public.save_push_subscription('http://fcm.googleapis.com/fcm/send/plain', 'abcdefghij', 'klmnopqrst');
  IF v_json IS DISTINCT FROM '{"ok": false, "reason": "missing"}'::jsonb THEN
    RAISE EXCEPTION 'plain http was not refused as before: %', v_json;
  END IF;
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n FROM public.push_subscriptions WHERE user_id = v_host;
  IF v_n <> 0 THEN RAISE EXCEPTION 'a refused endpoint was stored (% rows)', v_n; END IF;

  -- Five to a player, the five newest. A sixth endpoint is not refused: it
  -- takes the oldest row's place, and only the player's own rows are ever
  -- cleared (v_other's one row has to be there at the end).
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.save_push_subscription('https://web.push.apple.com/other-1', 'abcdefghij', 'klmnopqrst');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'a first endpoint was refused: %', v_json; END IF;
  EXECUTE 'RESET ROLE';

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cap::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  FOR i IN 1..5 LOOP
    v_json := public.save_push_subscription('https://fcm.googleapis.com/fcm/send/cap-' || i, 'abcdefghij', 'klmnopqrst');
    IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'endpoint % of 5 was refused: %', i, v_json; END IF;
  END LOOP;
  EXECUTE 'RESET ROLE';
  SELECT count(*) INTO v_n FROM public.push_subscriptions WHERE user_id = v_cap;
  IF v_n <> 5 THEN RAISE EXCEPTION 'five saves, with room for all of them, left a player with % rows', v_n; END IF;
  -- Dated by hand: every row a DO block writes gets the same now(), and
  -- "oldest" has to mean something. cap-1 is nine days old, cap-5 five.
  UPDATE public.push_subscriptions
  SET created_at = pg_catalog.now() - pg_catalog.make_interval(days => 10 - pg_catalog.right(endpoint, 1)::INTEGER)
  WHERE user_id = v_cap;
  SELECT id, created_at INTO v_id, v_at FROM public.push_subscriptions WHERE user_id = v_cap AND endpoint LIKE '%cap-2';

  -- The sixth is accepted, and the oldest (cap-1) is the one that goes.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cap::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.save_push_subscription('https://updates.push.services.mozilla.com/wpush/v2/cap-6', 'abcdefghij', 'klmnopqrst');
  IF v_json IS DISTINCT FROM '{"ok": true}'::jsonb THEN
    RAISE EXCEPTION 'a sixth endpoint was not accepted: %', v_json;
  END IF;
  EXECUTE 'RESET ROLE';
  SELECT pg_catalog.string_agg(pg_catalog.right(endpoint, 5), ',' ORDER BY pg_catalog.right(endpoint, 5)) INTO v_kept
  FROM public.push_subscriptions WHERE user_id = v_cap;
  IF v_kept IS DISTINCT FROM 'cap-2,cap-3,cap-4,cap-5,cap-6' THEN
    RAISE EXCEPTION 'a sixth endpoint did not take the oldest one''s place: kept %', v_kept;
  END IF;

  -- Saving one the player already holds is a refresh in place, at the cap and
  -- for the oldest of the five too (cap-2 now): new keys, the same row at the
  -- same age, and nothing cleared to make room for it.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cap::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.save_push_subscription('https://fcm.googleapis.com/fcm/send/cap-2', 'ZZZZZZZZZZ', 'klmnopqrst');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'a known endpoint was refused at the cap: %', v_json; END IF;
  EXECUTE 'RESET ROLE';
  SELECT pg_catalog.string_agg(pg_catalog.right(endpoint, 5), ',' ORDER BY pg_catalog.right(endpoint, 5)) INTO v_kept
  FROM public.push_subscriptions WHERE user_id = v_cap;
  IF v_kept IS DISTINCT FROM 'cap-2,cap-3,cap-4,cap-5,cap-6' THEN
    RAISE EXCEPTION 'a refresh at the cap cleared a row: kept %', v_kept;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.push_subscriptions
    WHERE id = v_id AND p256dh = 'ZZZZZZZZZZ' AND created_at = v_at
  ) THEN
    RAISE EXCEPTION 'a refreshed endpoint did not keep its row and its place in the order, or did not take the new keys';
  END IF;

  -- With a free place nothing is cleared: delete one, save one, and the
  -- oldest (cap-2) is still there.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cap::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.delete_push_subscription('https://fcm.googleapis.com/fcm/send/cap-3');
  v_json := public.save_push_subscription('https://updates.push.services.mozilla.com/wpush/v2/cap-7', 'abcdefghij', 'klmnopqrst');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'a freed place was not usable: %', v_json; END IF;
  EXECUTE 'RESET ROLE';
  SELECT pg_catalog.string_agg(pg_catalog.right(endpoint, 5), ',' ORDER BY pg_catalog.right(endpoint, 5)) INTO v_kept
  FROM public.push_subscriptions WHERE user_id = v_cap;
  IF v_kept IS DISTINCT FROM 'cap-2,cap-4,cap-5,cap-6,cap-7' THEN
    RAISE EXCEPTION 'a save with a free place cleared a row, or did not land: kept %', v_kept;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.push_subscriptions
    WHERE user_id = v_other AND endpoint = 'https://web.push.apple.com/other-1'
  ) OR (SELECT count(*) FROM public.push_subscriptions WHERE user_id = v_other) <> 1 THEN
    RAISE EXCEPTION 'one player''s new endpoint cleared another player''s row';
  END IF;

  -- A player already over the cap (a row from before it, or put there by
  -- another role) comes back to it with the next new endpoint: the newest
  -- four stay, the new one is the fifth, and the three oldest go.
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
  SELECT v_over, 'https://fcm.googleapis.com/fcm/send/over-' || d, 'abcdefghij', 'klmnopqrst',
         pg_catalog.now() - pg_catalog.make_interval(days => d)
  FROM generate_series(1, 7) AS d;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_over::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.save_push_subscription('https://web.push.apple.com/over-new', 'abcdefghij', 'klmnopqrst');
  IF v_json->>'ok' <> 'true' THEN RAISE EXCEPTION 'a player over the cap could not save: %', v_json; END IF;
  EXECUTE 'RESET ROLE';
  SELECT pg_catalog.string_agg(pg_catalog.substring(endpoint, '[^/]+$'), ',' ORDER BY created_at DESC, id DESC) INTO v_kept
  FROM public.push_subscriptions WHERE user_id = v_over;
  IF v_kept IS DISTINCT FROM 'over-new,over-1,over-2,over-3,over-4' THEN
    RAISE EXCEPTION 'a player over the cap was not brought back to the newest five: kept %', v_kept;
  END IF;

  RAISE NOTICE 'push endpoint assertions passed';
END $$;
SQL

# The places are counted and cleared under a lock of the push function's own,
# not only the rate limiter's: hold that exact key and a save has to wait for it.
PUSH_LOCK_USER='d3c10000-0000-4000-8000-00000000c333'
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'push-sub-holder';
BEGIN;
SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtext('push-sub'),
  pg_catalog.hashtext('$PUSH_LOCK_USER')
);
SELECT pg_sleep(3);
COMMIT;
SQL
PUSH_HOLDER=$!
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  locked=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'push-sub-holder' AND query LIKE '%pg_sleep%';")
  if [ "$locked" = "1" ]; then break; fi
  sleep 0.1
done
if [ "$locked" != "1" ]; then
  echo "    FAIL the push subscription lock holder never reached its sleep" >&2
  wait "$PUSH_HOLDER" || true
  exit 1
fi
PUSH_MS=$(python3 - <<PY
import subprocess, time
sql = """
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub','$PUSH_LOCK_USER','role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.save_push_subscription('https://fcm.googleapis.com/fcm/send/lock-1', 'abcdefghij', 'klmnopqrst');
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
elapsed = float("$PUSH_MS")
if elapsed < 1.5:
    raise SystemExit(f"a push subscription save did not wait on the player's lock ({elapsed:.3f}s)")
PY
wait "$PUSH_HOLDER"
echo "    ok   a save waited for the player's lock, then went through"

# The migration's own clean-up, against rows it has to deal with. Two the list
# refuses sit on top of seven good ones, newest first, so counting the places
# before throwing the refused rows out would delete a good row. Applied a
# second time it must find nothing more.
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_old UUID := 'd3e10000-0000-4000-8000-00000000e555';
  v_one UUID := 'd3f10000-0000-4000-8000-00000000f666';
BEGIN
  INSERT INTO auth.users (id) VALUES (v_old), (v_one) ON CONFLICT DO NOTHING;
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
  SELECT v_old, 'https://fcm.googleapis.com/fcm/send/old-' || d, 'abcdefghij', 'klmnopqrst',
         pg_catalog.now() - pg_catalog.make_interval(days => d)
  FROM generate_series(1, 7) AS d;
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES
    (v_old, 'https://push.example/stale', 'abcdefghij', 'klmnopqrst'),
    (v_old, 'https://169.254.169.254/latest/meta-data/', 'abcdefghij', 'klmnopqrst'),
    (v_one, 'https://web.push.apple.com/one', 'abcdefghij', 'klmnopqrst'),
    (v_one, 'https://evil.example/fcm.googleapis.com/', 'abcdefghij', 'klmnopqrst');
END $$;
SQL
psql "$DB" -v ON_ERROR_STOP=1 -q --single-transaction -f supabase/migrations/20261212160000_push_endpoint_allowlist.sql
PUSH_ROWS_ONCE=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM public.push_subscriptions;")
psql "$DB" -v ON_ERROR_STOP=1 -q --single-transaction -f supabase/migrations/20261212160000_push_endpoint_allowlist.sql
"${PSQL[@]}" <<SQL
DO \$\$
DECLARE
  v_old UUID := 'd3e10000-0000-4000-8000-00000000e555';
  v_one UUID := 'd3f10000-0000-4000-8000-00000000f666';
  v_kept TEXT;
BEGIN
  SELECT pg_catalog.string_agg(pg_catalog.right(endpoint, 5), ',' ORDER BY endpoint) INTO v_kept
  FROM public.push_subscriptions WHERE user_id = v_old;
  IF v_kept IS DISTINCT FROM 'old-1,old-2,old-3,old-4,old-5' THEN
    RAISE EXCEPTION 'the clean-up kept the wrong rows for a player over the cap: %', v_kept;
  END IF;
  IF (SELECT endpoint FROM public.push_subscriptions WHERE user_id = v_one) IS DISTINCT FROM 'https://web.push.apple.com/one'
     OR (SELECT count(*) FROM public.push_subscriptions WHERE user_id = v_one) <> 1 THEN
    RAISE EXCEPTION 'the clean-up did not keep exactly the good row';
  END IF;
  IF EXISTS (SELECT 1 FROM public.push_subscriptions WHERE NOT public.push_endpoint_allowed(endpoint)) THEN
    RAISE EXCEPTION 'a refused endpoint survived the clean-up';
  END IF;
  IF (SELECT count(*) FROM public.push_subscriptions) <> $PUSH_ROWS_ONCE THEN
    RAISE EXCEPTION 'a second run of the migration changed the table';
  END IF;
  DELETE FROM public.push_subscriptions WHERE user_id IN (v_old, v_one);
  RAISE NOTICE 'push endpoint clean-up assertions passed';
END \$\$;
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
  -- Whose night it is: only its owner can star or share it, so the page draws
  -- those controls by this and nothing else.
  IF v_out->'mine' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'the owner was not told the night is theirs (%)', v_out;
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
  IF v_out->'mine' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'the second seat was told the night is theirs (%)', v_out;
  END IF;
  -- The list says it row by row: the star and the share on this one are the
  -- first seat's.
  SELECT public.replay_mine() INTO v_out;
  IF jsonb_array_length(v_out->'rows') <> 1 OR v_out->'rows'->0->'mine' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'the second seat''s list says the night is theirs, or lacks it (%)', v_out;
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
  IF v_out->'mine' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'a follower was told the night is theirs (%)', v_out;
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
  SELECT public.replay_mine() INTO v_out;
  IF jsonb_array_length(v_out->'rows') <> 2
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_out->'rows') AS r(v) WHERE r.v->'mine' IS DISTINCT FROM 'true'::jsonb) THEN
    RAISE EXCEPTION 'the owner''s list does not say their nights are theirs (%)', v_out;
  END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);

  EXECUTE 'SET LOCAL ROLE anon';
  SELECT public.replay_open(NULL, v_code) INTO v_out;
  IF v_out->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'a public link did not open (%)', v_out;
  END IF;
  IF v_out->'mine' IS DISTINCT FROM 'false'::jsonb OR v_out->'share_code' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'a signed-out viewer was told the night is theirs, or its link (%)', v_out;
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

echo "==> Asserting list_blocked_players: a player reads the blocks they made, newest first, and nobody else's"
# What the Friends panel's Blocked list stands on (20261212180000). player_blocks
# stays closed to the client roles, so this function is the only way to read it:
# the caller's own rows, never the rows where the caller is the one blocked
# (which would tell a player who blocked them), named as list_friends names
# them, newest first, no more than 200, refused to anon and to a call with no
# session, and answered from a range of the primary key. One transaction,
# rolled back: the second block seeds 205 accounts, and the first one's pals
# and blocks are nobody else's business.
"${PSQL[@]}" <<'SQL'
BEGIN;
DO $$
DECLARE
  v_a      UUID := 'b10c1100-0000-4000-8000-0000000000a1';
  v_b      UUID := 'b10c1100-0000-4000-8000-0000000000b2';
  v_c      UUID := 'b10c1100-0000-4000-8000-0000000000c3';
  v_d      UUID := 'b10c1100-0000-4000-8000-0000000000d4';
  v_e      UUID := 'b10c1100-0000-4000-8000-0000000000e5';
  v_f      UUID := 'b10c1100-0000-4000-8000-0000000000f6';
  v_who    UUID;
  v_json   JSONB;
  v_pal    TEXT;
  v_ids    UUID[];
  v_names  TEXT[];
  v_times  TIMESTAMPTZ[];
  v_at_c   TIMESTAMPTZ;
  v_denied BOOLEAN;
  v_n      INTEGER;
BEGIN
  -- Who is who. A blocks B (a pal, with both logins linked), then F (an
  -- account with no name yet), then C. E blocks A. D has nothing to do with
  -- anyone. The ids sort b < c < f, so neither id order, up nor down, is the
  -- order the list is asked to come in.
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c), (v_d), (v_e), (v_f);
  INSERT INTO public.players (user_id, username)
  VALUES (v_a, 'Ada'), (v_b, 'Bea'), (v_c, 'Cid'), (v_d, 'Dot'), (v_e, 'Eli')
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;
  DELETE FROM public.players WHERE user_id = v_f;
  INSERT INTO public.linked_identities (user_id, provider, provider_user_id, display_name) VALUES
    (v_b, 'discord', 'b10c-listed-b', 'bea.discord'),
    (v_b, 'x', 'b10c-listed-bx', 'bea_on_x');

  -- The shape the client reads, and who may run it: the signed-in role and
  -- nobody else (anon holds PUBLIC's grant too, so this covers both). It is a
  -- definer function with a pinned search_path.
  IF pg_catalog.pg_get_function_result('public.list_blocked_players()'::regprocedure)
       IS DISTINCT FROM 'TABLE(user_id uuid, username text, blocked_at timestamp with time zone)' THEN
    RAISE EXCEPTION 'list_blocked_players changed its columns: %',
      pg_catalog.pg_get_function_result('public.list_blocked_players()'::regprocedure);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = 'public.list_blocked_players()'::regprocedure
      AND prosecdef AND proconfig @> ARRAY['search_path=""']
  ) THEN
    RAISE EXCEPTION 'list_blocked_players is not SECURITY DEFINER with an empty search_path';
  END IF;
  IF has_function_privilege('anon', 'public.list_blocked_players()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can EXECUTE list_blocked_players';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.list_blocked_players()', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated cannot EXECUTE list_blocked_players';
  END IF;
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE anon';
    SELECT count(*) INTO v_n FROM public.list_blocked_players();
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'anon could call list_blocked_players'; END IF;
  -- The signed-in role with no session behind it is refused, as every
  -- sibling refuses it.
  PERFORM set_config('request.jwt.claims', '', true);
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_n FROM public.list_blocked_players();
  EXCEPTION WHEN OTHERS THEN
    v_denied := SQLSTATE = 'PT401';
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'list_blocked_players answered a caller with no session'; END IF;

  -- A and B sit together, and A reads B's name the way a pal does.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.request_friend(v_b);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_json := public.request_friend(v_a);
  IF v_json->>'status' <> 'accepted' THEN RAISE EXCEPTION 'setup: A and B did not sit together: %', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  SELECT f.username INTO v_pal FROM public.list_friends() f WHERE f.user_id = v_b;
  IF v_pal IS DISTINCT FROM 'Bea' THEN RAISE EXCEPTION 'setup: list_friends named B %', v_pal; END IF;

  -- Nothing to read before there is a block.
  SELECT count(*) INTO v_n FROM public.list_blocked_players();
  IF v_n <> 0 THEN RAISE EXCEPTION 'a player who blocked nobody read % rows', v_n; END IF;

  v_json := public.block_player(v_b);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not block B: %', v_json; END IF;
  v_json := public.block_player(v_f);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not block F: %', v_json; END IF;
  v_json := public.block_player(v_c);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not block C: %', v_json; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_e::text, 'role', 'authenticated')::text, true);
  v_json := public.block_player(v_a);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'E could not block A: %', v_json; END IF;

  -- Blocks made in one transaction share a clock; give them real days. E's is
  -- the newest block of all, so a list that took it would put it first.
  EXECUTE 'RESET ROLE';
  UPDATE public.player_blocks SET created_at = pg_catalog.now() - INTERVAL '3 days' WHERE blocker = v_a AND blocked = v_b;
  UPDATE public.player_blocks SET created_at = pg_catalog.now() - INTERVAL '2 days' WHERE blocker = v_a AND blocked = v_f;
  UPDATE public.player_blocks SET created_at = pg_catalog.now() - INTERVAL '1 day'  WHERE blocker = v_a AND blocked = v_c;
  SELECT created_at INTO v_at_c FROM public.player_blocks WHERE blocker = v_a AND blocked = v_c;

  -- The table itself stays shut to a signed-in player: the function is the
  -- only way to read it, not a grant.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_denied := FALSE;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_n FROM public.player_blocks;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_denied THEN RAISE EXCEPTION 'a signed-in player could read player_blocks directly'; END IF;

  -- A reads exactly the three players they blocked, newest first, under the
  -- names the rest of the bar gives them: B's is the one list_friends gave
  -- while they sat together, F has no name yet, and none of it is B's Discord
  -- or X handle.
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT array_agg(l.user_id ORDER BY l.n), array_agg(l.username ORDER BY l.n), array_agg(l.blocked_at ORDER BY l.n)
    INTO v_ids, v_names, v_times
  FROM public.list_blocked_players() WITH ORDINALITY AS l(user_id, username, blocked_at, n);
  EXECUTE 'RESET ROLE';
  IF v_ids IS DISTINCT FROM ARRAY[v_c, v_f, v_b] THEN
    RAISE EXCEPTION 'A read the wrong blocks, or not newest first: %', v_ids;
  END IF;
  IF v_names IS DISTINCT FROM ARRAY['Cid', 'Player_' || pg_catalog.left(v_f::text, 8), v_pal] THEN
    RAISE EXCEPTION 'the blocked list named them differently from the bar: %', v_names;
  END IF;
  IF v_names[2] IS DISTINCT FROM public.ladder_display_name(v_f) THEN
    RAISE EXCEPTION 'the blocked list is not named by ladder_display_name: %', v_names[2];
  END IF;
  IF position('bea.discord' IN array_to_string(v_names, '|')) > 0
     OR position('bea_on_x' IN array_to_string(v_names, '|')) > 0 THEN
    RAISE EXCEPTION 'the blocked list showed a linked handle: %', v_names;
  END IF;
  IF v_times[1] IS DISTINCT FROM v_at_c THEN
    RAISE EXCEPTION 'blocked_at is not the time of the block: % against %', v_times[1], v_at_c;
  END IF;
  IF NOT (v_times[1] > v_times[2] AND v_times[2] > v_times[3]) THEN
    RAISE EXCEPTION 'blocked_at does not fall from the first row to the last: %', v_times;
  END IF;
  -- The list is not what keeps the stool gone: B was a pal, and is not now.
  IF public.social_friends(v_a, v_b) THEN RAISE EXCEPTION 'a block left the friendship'; END IF;

  -- Whoever was blocked reads nothing of it: not that they were, not by
  -- whom. Bystanders read nothing. E blocked A, so E reads A and A does not
  -- read E.
  FOREACH v_who IN ARRAY ARRAY[v_b, v_c, v_d, v_f] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_who::text, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_n FROM public.list_blocked_players();
    EXECUTE 'RESET ROLE';
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'player % (blocked, or a bystander) read % rows of other people''s blocks', v_who, v_n;
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_e::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT array_agg(l.user_id), array_agg(l.username) INTO v_ids, v_names FROM public.list_blocked_players() l;
  EXECUTE 'RESET ROLE';
  IF v_ids IS DISTINCT FROM ARRAY[v_a] OR v_names IS DISTINCT FROM ARRAY['Ada'] THEN
    RAISE EXCEPTION 'E did not read exactly the one player they blocked: % %', v_ids, v_names;
  END IF;

  -- Lifting a block takes that row off the list and only that row, and what
  -- the block ended does not come back. Lifting it twice, or lifting a block
  -- that was never made, changes nothing.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.unblock_player(v_b);
  IF v_json->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A could not unblock B: %', v_json; END IF;
  SELECT array_agg(l.user_id ORDER BY l.n) INTO v_ids
  FROM public.list_blocked_players() WITH ORDINALITY AS l(user_id, username, blocked_at, n);
  IF v_ids IS DISTINCT FROM ARRAY[v_c, v_f] THEN
    RAISE EXCEPTION 'unblocking B did not leave exactly C and F on the list: %', v_ids;
  END IF;
  v_json := public.unblock_player(v_b);
  v_json := public.unblock_player(v_d);
  SELECT array_agg(l.user_id ORDER BY l.n) INTO v_ids
  FROM public.list_blocked_players() WITH ORDINALITY AS l(user_id, username, blocked_at, n);
  EXECUTE 'RESET ROLE';
  IF v_ids IS DISTINCT FROM ARRAY[v_c, v_f] THEN
    RAISE EXCEPTION 'a second unblock, or one of a stranger, changed the list: %', v_ids;
  END IF;
  IF public.social_friends(v_a, v_b) THEN RAISE EXCEPTION 'unblocking brought the stool back'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.follows
    WHERE (follower = v_a AND followee = v_b) OR (follower = v_b AND followee = v_a)
  ) THEN
    RAISE EXCEPTION 'unblocking brought a follow back';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.player_blocks WHERE blocker = v_e AND blocked = v_a) THEN
    RAISE EXCEPTION 'A lifted a block that E had made';
  END IF;

  RAISE NOTICE 'list_blocked_players assertions passed';
END $$;

-- The cap, and the plan. A player with 205 blocks (made here as the table's
-- owner: block_player is paced at ten a day, and the pace is not what is under
-- test) reads the newest 200, in order, and the five oldest wait until newer
-- ones are lifted.
DO $$
DECLARE
  v_big    UUID := 'b10c1102-0000-4000-8000-000000000000';
  v_first  UUID := 'b10c1101-0000-4000-8000-000000000001';
  v_200th  UUID := 'b10c1101-0000-4000-8000-000000000200';
  v_201st  UUID := 'b10c1101-0000-4000-8000-000000000201';
  v_ids    UUID[];
  v_times  TIMESTAMPTZ[];
  v_json   JSONB;
  v_def    TEXT;
  v_sql    TEXT;
  v_plan   TEXT;
BEGIN
  INSERT INTO auth.users (id)
  SELECT v_big
  UNION ALL
  SELECT ('b10c1101-0000-4000-8000-' || pg_catalog.lpad(i::text, 12, '0'))::uuid
  FROM generate_series(1, 205) AS i;
  -- Block number 1 is the newest, 205 the oldest.
  INSERT INTO public.player_blocks (blocker, blocked, created_at)
  SELECT v_big,
         ('b10c1101-0000-4000-8000-' || pg_catalog.lpad(i::text, 12, '0'))::uuid,
         pg_catalog.now() - (i * INTERVAL '1 minute')
  FROM generate_series(1, 205) AS i;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_big::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT array_agg(l.user_id ORDER BY l.n), array_agg(l.blocked_at ORDER BY l.n)
    INTO v_ids, v_times
  FROM public.list_blocked_players() WITH ORDINALITY AS l(user_id, username, blocked_at, n);
  EXECUTE 'RESET ROLE';
  IF cardinality(v_ids) <> 200 THEN
    RAISE EXCEPTION 'a player with 205 blocks read % rows, not 200', cardinality(v_ids);
  END IF;
  IF v_ids[1] IS DISTINCT FROM v_first OR v_ids[200] IS DISTINCT FROM v_200th THEN
    RAISE EXCEPTION 'the 200 are not the newest 200 (first %, last %)', v_ids[1], v_ids[200];
  END IF;
  IF v_201st = ANY (v_ids) THEN RAISE EXCEPTION 'a block past the 200th was on the list'; END IF;
  IF EXISTS (
    SELECT 1 FROM generate_series(2, 200) AS i WHERE v_times[i - 1] <= v_times[i]
  ) THEN
    RAISE EXCEPTION 'the 200 are not newest first';
  END IF;

  -- Lift the newest: the oldest block the list had left out takes the last place.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_big::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_json := public.unblock_player(v_first);
  SELECT array_agg(l.user_id ORDER BY l.n) INTO v_ids
  FROM public.list_blocked_players() WITH ORDINALITY AS l(user_id, username, blocked_at, n);
  EXECUTE 'RESET ROLE';
  IF cardinality(v_ids) <> 200 OR v_ids[200] IS DISTINCT FROM v_201st OR v_first = ANY (v_ids) THEN
    RAISE EXCEPTION 'lifting the newest block did not bring the 201st onto the list (% rows, last %)',
      cardinality(v_ids), v_ids[200];
  END IF;

  -- The read is a range of the primary key, not a scan of the table. A table
  -- this small is cheapest read whole, so sequential scans are priced out
  -- first, as the trophy board's check does: a predicate the key cannot serve
  -- (a cast, a function round blocker) still scans, and this sees it. The
  -- statement is the function's own, with this player for its variable.
  v_def := pg_catalog.pg_get_functiondef('public.list_blocked_players()'::regprocedure);
  v_sql := (regexp_match(replace(v_def, chr(10), ' '), 'RETURN QUERY\s+(SELECT [^;]*);'))[1];
  IF v_sql IS NULL OR position('v_uid' IN v_sql) = 0 THEN
    RAISE EXCEPTION 'the check could not read the function''s query out of its definition';
  END IF;
  v_sql := replace(v_sql, 'v_uid', quote_literal(v_big::text) || '::uuid');
  PERFORM set_config('enable_seqscan', 'off', true);
  EXECUTE 'EXPLAIN (FORMAT JSON) ' || v_sql INTO v_plan;
  PERFORM set_config('enable_seqscan', 'on', true);
  IF v_plan !~ '"Index Cond": "\((b\.)?blocker = ' OR v_plan ~ '"Node Type": "Seq Scan"' THEN
    RAISE EXCEPTION 'list_blocked_players does not read a range of the primary key of player_blocks: %', v_plan;
  END IF;

  RAISE NOTICE 'list_blocked_players cap and plan assertions passed';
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

echo "==> Asserting orphaned brawls: a deleted account never locks the survivor out"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_state   CONSTANT JSONB := '{"phase":"main","turn":"a","winner":null,"reason":null}'::jsonb;
  -- Two matches that lose a seat (once from each side), one that stays whole
  -- and one that never had anybody.
  v_gone1   UUID := pg_catalog.gen_random_uuid();
  v_stay1   UUID := pg_catalog.gen_random_uuid();
  v_stay2   UUID := pg_catalog.gen_random_uuid();
  v_gone2   UUID := pg_catalog.gen_random_uuid();
  v_whole_a UUID := pg_catalog.gen_random_uuid();
  v_whole_b UUID := pg_catalog.gen_random_uuid();
  v_m1      UUID;
  v_m2      UUID;
  v_whole   UUID;
  v_empty   UUID;
  v_row     public.pvp_matches%ROWTYPE;
  v_n       INTEGER;
  v_role    TEXT;
  v_raised  BOOLEAN;
BEGIN
  -- Catalog: the clock's service role may call it, no client may, and it is a
  -- definer that rewrites matches, so its search path is pinned.
  IF NOT has_function_privilege('service_role', 'public.pvp_close_orphans()', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role cannot EXECUTE pvp_close_orphans';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.pvp_close_orphans()', 'EXECUTE') THEN
      RAISE EXCEPTION '% can EXECUTE pvp_close_orphans', v_role;
    END IF;
    v_raised := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.pvp_close_orphans();
    EXCEPTION WHEN insufficient_privilege THEN
      v_raised := TRUE;
    END;
    RESET ROLE;
    IF NOT v_raised THEN
      RAISE EXCEPTION '% could call pvp_close_orphans', v_role;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = 'public.pvp_close_orphans()'::regprocedure
      AND prosecdef AND proconfig @> ARRAY['search_path=""']
  ) THEN
    RAISE EXCEPTION 'pvp_close_orphans must be SECURITY DEFINER with an empty search_path';
  END IF;

  -- Whatever earlier sections left behind closes here, so the count below is
  -- this section's own.
  PERFORM public.pvp_close_orphans();

  INSERT INTO auth.users (id)
  VALUES (v_gone1), (v_stay1), (v_stay2), (v_gone2), (v_whole_a), (v_whole_b);
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash, deadline)
  VALUES ('friend', 'active', 4, 7, v_state, '{}'::jsonb, '{}'::jsonb, 'x', pg_catalog.now() - INTERVAL '2 minutes')
  RETURNING id INTO v_m1;
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash, deadline)
  VALUES ('friend', 'active', 4, 7, v_state, '{}'::jsonb, '{}'::jsonb, 'x', pg_catalog.now() - INTERVAL '2 minutes')
  RETURNING id INTO v_m2;
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash, deadline)
  VALUES ('friend', 'active', 4, 7, v_state, '{}'::jsonb, '{}'::jsonb, 'x', pg_catalog.now() - INTERVAL '2 minutes')
  RETURNING id INTO v_whole;
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash, deadline)
  VALUES ('friend', 'active', 4, 7, v_state, '{}'::jsonb, '{}'::jsonb, 'x', pg_catalog.now() - INTERVAL '2 minutes')
  RETURNING id INTO v_empty;
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_m1, v_gone1, 'a', 1000, 'Gone One'), (v_m1, v_stay1, 'b', 1000, 'Stay One'),
    (v_m2, v_stay2, 'a', 1000, 'Stay Two'), (v_m2, v_gone2, 'b', 1000, 'Gone Two'),
    (v_whole, v_whole_a, 'a', 1000, 'Whole A'), (v_whole, v_whole_b, 'b', 1000, 'Whole B');
  INSERT INTO public.pvp_views (match_id, user_id, version, payload) VALUES
    (v_m1, v_gone1, 4, '{"seat":"a"}'::jsonb), (v_m1, v_stay1, 4, '{"seat":"b"}'::jsonb),
    (v_m2, v_stay2, 4, '{"seat":"a"}'::jsonb), (v_m2, v_gone2, 4, '{"seat":"b"}'::jsonb);

  -- Two accounts go. The foreign keys take their seats and nothing else: the
  -- survivors are left in matches that can never move again.
  DELETE FROM auth.users WHERE id IN (v_gone1, v_gone2);
  IF public.pvp_busy(v_stay1) IS DISTINCT FROM v_m1 OR public.pvp_busy(v_stay2) IS DISTINCT FROM v_m2 THEN
    RAISE EXCEPTION 'the premise failed: a deleted account should leave its match active with the survivor in it';
  END IF;

  v_n := public.pvp_close_orphans();
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'pvp_close_orphans closed % matches, want the two stranded ones and the empty one', v_n;
  END IF;

  -- The survivor wins as a forfeit, in whichever seat they hold.
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_m1;
  IF v_row.status <> 'finished' OR v_row.winner_seat IS DISTINCT FROM 'b'
     OR v_row.finish_reason IS DISTINCT FROM 'forfeit' OR v_row.deadline IS NOT NULL
     OR v_row.finished_at IS NULL OR v_row.result IS NOT NULL
     OR v_row.state->>'phase' IS DISTINCT FROM 'over'
     OR v_row.state->'turn' IS DISTINCT FROM 'null'::jsonb
     OR v_row.state->>'winner' IS DISTINCT FROM 'b'
     OR v_row.state->>'reason' IS DISTINCT FROM 'forfeit' THEN
    RAISE EXCEPTION 'the survivor in seat b did not win by forfeit: %', pg_catalog.to_jsonb(v_row);
  END IF;
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_m2;
  IF v_row.status <> 'finished' OR v_row.winner_seat IS DISTINCT FROM 'a'
     OR v_row.finish_reason IS DISTINCT FROM 'forfeit' OR v_row.deadline IS NOT NULL
     OR v_row.finished_at IS NULL OR v_row.result IS NOT NULL
     OR v_row.state->>'phase' IS DISTINCT FROM 'over'
     OR v_row.state->'turn' IS DISTINCT FROM 'null'::jsonb
     OR v_row.state->>'winner' IS DISTINCT FROM 'a'
     OR v_row.state->>'reason' IS DISTINCT FROM 'forfeit' THEN
    RAISE EXCEPTION 'the survivor in seat a did not win by forfeit: %', pg_catalog.to_jsonb(v_row);
  END IF;

  -- Nobody left: abandoned, state as it was.
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_empty;
  IF v_row.status <> 'finished' OR v_row.winner_seat IS NOT NULL
     OR v_row.finish_reason IS DISTINCT FROM 'abandoned' OR v_row.deadline IS NOT NULL
     OR v_row.state IS DISTINCT FROM v_state THEN
    RAISE EXCEPTION 'a match nobody is in did not close as abandoned: %', pg_catalog.to_jsonb(v_row);
  END IF;

  -- The survivors are free again, and the clock has nothing of theirs to trip over.
  IF public.pvp_busy(v_stay1) IS NOT NULL OR public.pvp_busy(v_stay2) IS NOT NULL THEN
    RAISE EXCEPTION 'a survivor is still locked out of the bar after the sweep';
  END IF;
  IF v_m1 = ANY (public.pvp_due(200)) OR v_m2 = ANY (public.pvp_due(200)) OR v_empty = ANY (public.pvp_due(200)) THEN
    RAISE EXCEPTION 'a closed orphan is still due';
  END IF;

  -- A match with both seats is left alone.
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_whole;
  IF v_row.status <> 'active' OR v_row.winner_seat IS NOT NULL OR v_row.deadline IS NULL
     OR v_row.state IS DISTINCT FROM v_state OR v_row.version <> 4
     OR public.pvp_busy(v_whole_a) IS DISTINCT FROM v_whole THEN
    RAISE EXCEPTION 'the sweep touched a match that still has both players: %', pg_catalog.to_jsonb(v_row);
  END IF;

  -- No rival is left to take rating from, so nothing was settled: no slip, no
  -- result, and the survivors' views are exactly what they were.
  IF EXISTS (SELECT 1 FROM public.pvp_slips WHERE match_id IN (v_m1, v_m2, v_empty)) THEN
    RAISE EXCEPTION 'a slip was written for a match with a seat missing';
  END IF;
  SELECT count(*) INTO v_n FROM public.pvp_views
  WHERE (match_id = v_m1 AND user_id = v_stay1 AND version = 4 AND payload = '{"seat":"b"}'::jsonb)
     OR (match_id = v_m2 AND user_id = v_stay2 AND version = 4 AND payload = '{"seat":"a"}'::jsonb);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'a survivor''s view was rewritten (% of 2 left as they were)', v_n;
  END IF;

  -- A second sweep has nothing to do.
  IF public.pvp_close_orphans() <> 0 THEN
    RAISE EXCEPTION 'a second sweep closed something again';
  END IF;

  DELETE FROM public.pvp_matches WHERE id IN (v_m1, v_m2, v_whole, v_empty);
  DELETE FROM auth.users WHERE id IN (v_stay1, v_stay2, v_whole_a, v_whole_b);
  RAISE NOTICE 'orphaned brawl assertions passed';
END $$;
SQL

echo "==> Asserting account deletion leaves no brawl residue and frees the opponent"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_gone    UUID := pg_catalog.gen_random_uuid();
  v_loser   UUID := pg_catalog.gen_random_uuid();   -- lost to the one who goes
  v_winner  UUID := pg_catalog.gen_random_uuid();   -- beat the one who goes
  v_live    UUID := pg_catalog.gen_random_uuid();   -- mid-match with the one who goes
  v_fan     UUID := pg_catalog.gen_random_uuid();   -- named the one who goes as a rival
  v_m_won   UUID;
  v_m_lost  UUID;
  v_m_live  UUID;
  v_row     public.pvp_matches%ROWTYPE;
  v_n       INTEGER;
  v_t       TEXT;
  v_bad     TEXT := '';
BEGIN
  INSERT INTO auth.users (id) VALUES (v_gone), (v_loser), (v_winner), (v_live), (v_fan);

  -- Won: the one who goes is seat a, the winner, and the slip carries their name first.
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash,
                                  winner_seat, finish_reason, finished_at, result)
  VALUES ('friend', 'finished', 9, 7, '{"phase":"over"}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'x',
          'a', 'ko', pg_catalog.now(),
          pg_catalog.jsonb_build_object('ok', true, 'winner_delta', 12, 'loser_delta', -12,
                                        'winner_id', v_gone, 'loser_id', v_loser))
  RETURNING id INTO v_m_won;
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_m_won, v_gone, 'a', 1000, 'Leaver Lou'), (v_m_won, v_loser, 'b', 1000, 'Loser Larry');
  INSERT INTO public.pvp_slips (match_id, username, rival_name, won, tier, taunt)
  VALUES (v_m_won, 'Leaver Lou', 'Loser Larry', TRUE, 'Regular', 3);

  -- Lost: the one who goes is seat b, and the slip carries their name second.
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash,
                                  winner_seat, finish_reason, finished_at, result)
  VALUES ('friend', 'finished', 9, 7, '{"phase":"over"}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'x',
          'a', 'ko', pg_catalog.now(),
          pg_catalog.jsonb_build_object('ok', true, 'winner_delta', 12, 'loser_delta', -12,
                                        'winner_id', v_winner, 'loser_id', v_gone))
  RETURNING id INTO v_m_lost;
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_m_lost, v_winner, 'a', 1000, 'Winner Wendy'), (v_m_lost, v_gone, 'b', 1000, 'Leaver Lou');
  INSERT INTO public.pvp_slips (match_id, username, rival_name, won, tier, taunt)
  VALUES (v_m_lost, 'Winner Wendy', 'Leaver Lou', TRUE, 'Regular', 5);

  -- Live: still being played when the account goes.
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash, deadline)
  VALUES ('friend', 'active', 4, 7, '{"phase":"main","turn":"a","winner":null,"reason":null}'::jsonb,
          '{}'::jsonb, '{}'::jsonb, 'x', pg_catalog.now() + INTERVAL '90 seconds')
  RETURNING id INTO v_m_live;
  INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name) VALUES
    (v_m_live, v_gone, 'a', 1000, 'Leaver Lou'), (v_m_live, v_live, 'b', 1000, 'Live Lee');
  INSERT INTO public.pvp_views (match_id, user_id, version, payload) VALUES
    (v_m_live, v_gone, 4, '{"seat":"a"}'::jsonb), (v_m_live, v_live, 4, '{"seat":"b"}'::jsonb);

  -- Moves carry the player's id with no foreign key behind it. The opponents'
  -- own moves are the opponents' and stay.
  INSERT INTO public.pvp_actions (match_id, action_id, user_id, turn_number, version, intent) VALUES
    (v_m_won, pg_catalog.gen_random_uuid(), v_gone, 1, 1, '{"type":"end"}'::jsonb),
    (v_m_won, pg_catalog.gen_random_uuid(), v_loser, 2, 2, '{"type":"end"}'::jsonb),
    (v_m_lost, pg_catalog.gen_random_uuid(), v_gone, 1, 1, '{"type":"end"}'::jsonb),
    (v_m_lost, pg_catalog.gen_random_uuid(), v_winner, 2, 2, '{"type":"end"}'::jsonb),
    (v_m_live, pg_catalog.gen_random_uuid(), v_gone, 1, 1, '{"type":"end"}'::jsonb),
    (v_m_live, pg_catalog.gen_random_uuid(), v_live, 2, 2, '{"type":"end"}'::jsonb);

  -- Somebody else's push debounce names the one who goes as the actor, and a
  -- fan's ladder row names them as a rival; neither has a foreign key.
  INSERT INTO public.push_debounce (user_id, kind, actor) VALUES
    (v_fan, 'brawl_invite', v_gone), (v_loser, 'brawl_invite', v_winner);
  INSERT INTO public.ladder_players (user_id, season_id, day_key, rival_id) VALUES
    (v_fan, '2099-W01', CURRENT_DATE, v_gone),
    (v_loser, '2099-W01', CURRENT_DATE, v_winner);

  -- The account deletes itself, as a signed-in client calls it.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_gone::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.delete_my_account();
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);

  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_gone) THEN
    RAISE EXCEPTION 'the account survived its own deletion';
  END IF;

  -- The slip is public by link. The one who left becomes nobody, on whichever
  -- side of it they were; the other name is left alone.
  IF NOT EXISTS (SELECT 1 FROM public.pvp_slips
                 WHERE match_id = v_m_won AND username = 'A former regular' AND rival_name = 'Loser Larry') THEN
    RAISE EXCEPTION 'the slip of a won match kept the leaver''s name: %',
      (SELECT pg_catalog.to_jsonb(s) FROM public.pvp_slips s WHERE s.match_id = v_m_won);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pvp_slips
                 WHERE match_id = v_m_lost AND username = 'Winner Wendy' AND rival_name = 'A former regular') THEN
    RAISE EXCEPTION 'the slip of a lost match kept the leaver''s name: %',
      (SELECT pg_catalog.to_jsonb(s) FROM public.pvp_slips s WHERE s.match_id = v_m_lost);
  END IF;
  IF EXISTS (SELECT 1 FROM public.slip_preview(v_m_won) p WHERE p.username LIKE '%Leaver%' OR p.rival_name LIKE '%Leaver%')
     OR EXISTS (SELECT 1 FROM public.slip_preview(v_m_lost) p WHERE p.username LIKE '%Leaver%' OR p.rival_name LIKE '%Leaver%') THEN
    RAISE EXCEPTION 'the public slip preview still names the leaver';
  END IF;

  -- Their moves are gone and the opponents' stay.
  IF EXISTS (SELECT 1 FROM public.pvp_actions WHERE user_id = v_gone) THEN
    RAISE EXCEPTION 'the leaver''s moves survived';
  END IF;
  SELECT count(*) INTO v_n FROM public.pvp_actions WHERE match_id IN (v_m_won, v_m_lost, v_m_live);
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'the opponents'' moves were touched (% rows left, want 3)', v_n;
  END IF;

  -- The stored result forgets the id on the leaver's side only, and keeps the rest.
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_m_won;
  IF v_row.result->'winner_id' IS DISTINCT FROM 'null'::jsonb
     OR v_row.result->>'loser_id' IS DISTINCT FROM v_loser::text
     OR (v_row.result->>'winner_delta')::integer IS DISTINCT FROM 12
     OR (v_row.result->>'loser_delta')::integer IS DISTINCT FROM -12 THEN
    RAISE EXCEPTION 'the won match''s result was not scrubbed on the leaver''s side only: %', v_row.result;
  END IF;
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_m_lost;
  IF v_row.result->>'winner_id' IS DISTINCT FROM v_winner::text
     OR v_row.result->'loser_id' IS DISTINCT FROM 'null'::jsonb
     OR (v_row.result->>'winner_delta')::integer IS DISTINCT FROM 12 THEN
    RAISE EXCEPTION 'the lost match''s result was not scrubbed on the leaver''s side only: %', v_row.result;
  END IF;

  -- Push and ladder rows that named them forget them; nobody else's change.
  IF EXISTS (SELECT 1 FROM public.push_debounce WHERE actor = v_gone) THEN
    RAISE EXCEPTION 'a push debounce row still names the leaver as the actor';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_debounce WHERE user_id = v_loser AND actor = v_winner) THEN
    RAISE EXCEPTION 'a push debounce row about someone else was removed';
  END IF;
  IF (SELECT rival_id FROM public.ladder_players WHERE user_id = v_fan) IS NOT NULL THEN
    RAISE EXCEPTION 'a ladder row still names the leaver as a rival';
  END IF;
  IF (SELECT rival_id FROM public.ladder_players WHERE user_id = v_loser) IS DISTINCT FROM v_winner THEN
    RAISE EXCEPTION 'a rival that is not the leaver was cleared';
  END IF;

  -- The match they were in finishes with the opponent as the winner, and the
  -- opponent can queue again.
  SELECT * INTO v_row FROM public.pvp_matches WHERE id = v_m_live;
  IF v_row.status <> 'finished' OR v_row.winner_seat IS DISTINCT FROM 'b'
     OR v_row.finish_reason IS DISTINCT FROM 'forfeit' OR v_row.deadline IS NOT NULL
     OR v_row.state->>'phase' IS DISTINCT FROM 'over' THEN
    RAISE EXCEPTION 'the match left behind did not close in the survivor''s favour: %', pg_catalog.to_jsonb(v_row);
  END IF;
  IF public.pvp_busy(v_live) IS NOT NULL THEN
    RAISE EXCEPTION 'the opponent is still locked out of the bar';
  END IF;
  SELECT count(*) INTO v_n FROM public.pvp_views WHERE match_id = v_m_live AND user_id = v_live;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'the opponent lost their own view of the match (% rows)', v_n;
  END IF;

  -- No row of any table names the account by id.
  FOR v_t IN
    SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE pg_catalog.to_jsonb(t)::text LIKE %L',
                   v_t, '%' || v_gone::text || '%') INTO v_n;
    IF v_n > 0 THEN
      v_bad := v_bad || format('  %s: %s rows%s', v_t, v_n, chr(10));
    END IF;
  END LOOP;
  IF v_bad <> '' THEN
    RAISE EXCEPTION 'rows still naming the deleted account:%', chr(10) || v_bad;
  END IF;

  -- One definition of the function, and it carries both what the account
  -- deletion always did and what this adds: a later migration that redefines
  -- it from an older body drops one of them and fails here.
  IF (SELECT count(*) FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND proname = 'delete_my_account') <> 1 THEN
    RAISE EXCEPTION 'delete_my_account must have exactly one definition';
  END IF;
  IF NOT (SELECT prosrc LIKE '%check_rate_limit%' AND prosrc LIKE '%rate_limits%'
                 AND prosrc LIKE '%pvp_slips%' AND prosrc LIKE '%pvp_actions%'
                 AND prosrc LIKE '%push_debounce%' AND prosrc LIKE '%ladder_players%'
                 AND prosrc LIKE '%pvp_close_orphans%'
          FROM pg_proc WHERE oid = 'public.delete_my_account()'::regprocedure) THEN
    RAISE EXCEPTION 'delete_my_account lost a part of what it must clean';
  END IF;
  IF has_function_privilege('anon', 'public.delete_my_account()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.delete_my_account()', 'EXECUTE') THEN
    RAISE EXCEPTION 'delete_my_account grants drifted: it is for signed-in players only';
  END IF;

  DELETE FROM public.pvp_matches WHERE id IN (v_m_won, v_m_lost, v_m_live);
  DELETE FROM auth.users WHERE id IN (v_loser, v_winner, v_live, v_fan);
  RAISE NOTICE 'account deletion brawl residue assertions passed';
END $$;
SQL

echo "==> Asserting a stored move is bounded and an emote has a budget of its own"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a     UUID := pg_catalog.gen_random_uuid();
  v_b     UUID := pg_catalog.gen_random_uuid();
  v_m     UUID;
  v_pad   INTEGER;
  v_fit   JSONB;
  v_over  JSONB;
  v_con   TEXT;
  v_rule  RECORD;
  v_i     INTEGER;
  v_role  TEXT;
  v_raised BOOLEAN;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b);
  INSERT INTO public.pvp_matches (kind, status, version, seed, state, setup, rules, state_hash)
  VALUES ('friend', 'active', 1, 7, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'x')
  RETURNING id INTO v_m;

  -- pvp_actions keeps every move for the replay. An intent is a few ids and
  -- numbers, and the server stores a cut-down copy; the table says so too, so
  -- no caller can store a megabyte of padding. The line sits at 2048 bytes of
  -- the stored text: that fits, one more does not.
  v_pad := 2048 - pg_catalog.octet_length(pg_catalog.jsonb_build_object('type', 'x', 'pad', '')::text);
  v_fit := pg_catalog.jsonb_build_object('type', 'x', 'pad', pg_catalog.repeat('y', v_pad));
  v_over := pg_catalog.jsonb_build_object('type', 'x', 'pad', pg_catalog.repeat('y', v_pad + 1));
  IF pg_catalog.octet_length(v_fit::text) <> 2048 OR pg_catalog.octet_length(v_over::text) <> 2049 THEN
    RAISE EXCEPTION 'the test''s own intents are the wrong size (% and %)',
      pg_catalog.octet_length(v_fit::text), pg_catalog.octet_length(v_over::text);
  END IF;
  INSERT INTO public.pvp_actions (match_id, action_id, user_id, turn_number, version, intent)
  VALUES (v_m, pg_catalog.gen_random_uuid(), v_a, 1, 1, '{"type":"emote","tauntId":3}'::jsonb),
         (v_m, pg_catalog.gen_random_uuid(), v_a, 1, 2, v_fit);
  v_raised := FALSE;
  BEGIN
    INSERT INTO public.pvp_actions (match_id, action_id, user_id, turn_number, version, intent)
    VALUES (v_m, pg_catalog.gen_random_uuid(), v_a, 1, 3, v_over);
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_con = CONSTRAINT_NAME;
    v_raised := v_con = 'pvp_actions_intent_size';
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'an intent of 2049 bytes was stored';
  END IF;
  v_raised := FALSE;
  BEGIN
    INSERT INTO public.pvp_actions (match_id, action_id, user_id, turn_number, version, intent)
    VALUES (v_m, pg_catalog.gen_random_uuid(), v_a, 1, 4,
            pg_catalog.jsonb_build_object('type', 'emote', 'pad', pg_catalog.repeat('z', 100000)));
  EXCEPTION WHEN check_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'a hundred kilobytes of padding was stored';
  END IF;

  -- The emote has its own bucket: six in a window, the seventh refused, one
  -- account's budget never another's, and the window opens again.
  FOR v_i IN 1..6 LOOP
    IF NOT public.pvp_rate(v_a, 'pvp_emote') THEN
      RAISE EXCEPTION 'emote % of 6 was refused', v_i;
    END IF;
  END LOOP;
  IF public.pvp_rate(v_a, 'pvp_emote') THEN
    RAISE EXCEPTION 'a seventh emote in the window was allowed';
  END IF;
  IF NOT public.pvp_rate(v_b, 'pvp_emote') THEN
    RAISE EXCEPTION 'one account spent another account''s emote budget';
  END IF;
  IF NOT public.pvp_rate(v_a, 'pvp_action') THEN
    RAISE EXCEPTION 'spending the emote budget closed the action budget';
  END IF;
  UPDATE public.rate_limits
  SET window_start = pg_catalog.clock_timestamp() - INTERVAL '20 seconds'
  WHERE user_id = v_a AND action_type = 'pvp_emote';
  IF public.pvp_rate(v_a, 'pvp_emote') THEN
    RAISE EXCEPTION 'the emote window reopened after 20 seconds, it is 30';
  END IF;
  UPDATE public.rate_limits
  SET window_start = pg_catalog.clock_timestamp() - INTERVAL '31 seconds'
  WHERE user_id = v_a AND action_type = 'pvp_emote';
  IF NOT public.pvp_rate(v_a, 'pvp_emote') THEN
    RAISE EXCEPTION 'the emote window never reopened';
  END IF;

  -- pvp_rate was redefined to add the bucket, so the others are held to the
  -- numbers they had: the budget, then one more is refused, and an action it
  -- does not know is refused outright.
  FOR v_rule IN
    SELECT * FROM (VALUES ('pvp_queue', 30), ('pvp_action', 600), ('pvp_invite', 20)) AS t(action, budget)
  LOOP
    FOR v_i IN 1..v_rule.budget LOOP
      IF NOT public.pvp_rate(v_b, v_rule.action) THEN
        RAISE EXCEPTION '% call % of % was refused', v_rule.action, v_i, v_rule.budget;
      END IF;
    END LOOP;
    IF public.pvp_rate(v_b, v_rule.action) THEN
      RAISE EXCEPTION '% allowed more than % calls in its window', v_rule.action, v_rule.budget;
    END IF;
  END LOOP;
  IF public.pvp_rate(v_a, 'pvp_emotes') OR public.pvp_rate(NULL, 'pvp_emote') THEN
    RAISE EXCEPTION 'pvp_rate allowed an unknown action or no account';
  END IF;

  -- Still the service role's alone.
  IF NOT has_function_privilege('service_role', 'public.pvp_rate(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role lost EXECUTE on pvp_rate';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.pvp_rate(uuid,text)', 'EXECUTE') THEN
      RAISE EXCEPTION '% can EXECUTE pvp_rate', v_role;
    END IF;
  END LOOP;

  DELETE FROM public.pvp_matches WHERE id = v_m;
  DELETE FROM public.rate_limits WHERE user_id IN (v_a, v_b);
  DELETE FROM auth.users WHERE id IN (v_a, v_b);
  RAISE NOTICE 'stored move and emote budget assertions passed';
END $$;
SQL

echo "==> Asserting brawl openings take turns per player and an invite is spent once"
# The body pvp-invite and pvp-queue hand the opening functions, built here so
# each caller differs only in who sits, which invite it spends and which queue
# claim it holds. A session-local function: it is sent with each psql session
# that needs it.
BRAWL_BODY_FN=$(cat <<'FN'
CREATE FUNCTION pg_temp.brawl_body(p_match UUID, p_a UUID, p_b UUID, p_code TEXT, p_token UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'id', p_match, 'token', p_token, 'kind', 'friend', 'seed', 7,
    'state', jsonb_build_object('version', 1, 'phase', 'main', 'turn', 'a', 'winner', NULL, 'reason', NULL),
    'setup', '{}'::jsonb, 'rules', '{}'::jsonb, 'hash', 'x',
    'deadline', now() + INTERVAL '1 hour', 'invite_code', p_code,
    'players', jsonb_build_array(
      jsonb_build_object('user_id', p_a, 'seat', 'a', 'rating', 1000, 'name', 'Seat A'),
      jsonb_build_object('user_id', p_b, 'seat', 'b', 'rating', 1000, 'name', 'Seat B')),
    'views', jsonb_build_array(
      jsonb_build_object('user_id', p_a, 'payload', jsonb_build_object('seat', 'a')),
      jsonb_build_object('user_id', p_b, 'payload', jsonb_build_object('seat', 'b'))))
$f$;
FN
)
{
  printf '%s\n' "$BRAWL_BODY_FN"
  cat <<'SQL'
DO $$
DECLARE
  v_a UUID := pg_catalog.gen_random_uuid();
  v_b UUID := pg_catalog.gen_random_uuid();
  v_h UUID := pg_catalog.gen_random_uuid();
  v_n INTEGER;
BEGIN
  -- The lock is one per player, taken in the same order whichever way round
  -- the pair is named: the same two keys either way, and a third only for a
  -- new player. That is what lets two openings that share one player wait on
  -- each other, and never in a circle. It has a transaction to itself, since
  -- the locks are held until the transaction ends.
  PERFORM public.pvp_lock_players(v_a, v_b);
  SELECT count(*) INTO v_n FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1 AND pid = pg_backend_pid();
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'pvp_lock_players took % locks for two players', v_n;
  END IF;
  PERFORM public.pvp_lock_players(v_b, v_a);
  SELECT count(*) INTO v_n FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1 AND pid = pg_backend_pid();
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'naming the pair the other way round took other locks (% held)', v_n;
  END IF;
  PERFORM public.pvp_lock_players(v_a, v_h);
  SELECT count(*) INTO v_n FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 1 AND pid = pg_backend_pid();
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'a pair that shares one player took % locks, want 3', v_n;
  END IF;
  RAISE NOTICE 'brawl opening lock assertions passed';
END $$;
DO $$
DECLARE
  v_a      UUID := pg_catalog.gen_random_uuid();
  v_b      UUID := pg_catalog.gen_random_uuid();
  v_c      UUID := pg_catalog.gen_random_uuid();
  v_d      UUID := pg_catalog.gen_random_uuid();
  v_e      UUID := pg_catalog.gen_random_uuid();
  v_f      UUID := pg_catalog.gen_random_uuid();
  v_g      UUID := pg_catalog.gen_random_uuid();
  v_h      UUID := pg_catalog.gen_random_uuid();
  v_token  UUID := pg_catalog.gen_random_uuid();
  v_m      UUID[] := ARRAY[]::UUID[];
  v_i      INTEGER;
  v_out    JSONB;
  v_n      INTEGER;
  v_role   TEXT;
  v_deck   CONSTANT INTEGER[] := ARRAY[1,2,3,4,5,6,7,8,9,10];
BEGIN
  FOR v_i IN 1..7 LOOP
    v_m := v_m || pg_catalog.gen_random_uuid();
  END LOOP;
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c), (v_d), (v_e), (v_f), (v_g), (v_h);
  INSERT INTO public.pvp_invites (code, host_id, deck, rating, display_name, kind, rules, status) VALUES
    ('SEQINV1', v_a, v_deck, 1000, 'Host A', 'friend', '{}'::jsonb, 'open'),
    ('SEQINV2', v_e, v_deck, 1000, 'Host E', 'friend', '{}'::jsonb, 'cancelled'),
    ('SEQINV3', v_f, v_deck, 1000, 'Host F', 'friend', '{}'::jsonb, 'open');

  -- An invite is spent by the opening itself: the match, its seats and the
  -- invite's row change together or not at all.
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[1], v_a, v_b, 'SEQINV1'));
  IF v_out IS DISTINCT FROM pg_catalog.jsonb_build_object('ok', true, 'match_id', v_m[1], 'spent', true) THEN
    RAISE EXCEPTION 'the first accept of an invite answered % (the edge function fills the invite itself when it is not told "spent")', v_out;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pvp_invites
                 WHERE code = 'SEQINV1' AND status = 'filled' AND match_id = v_m[1])
     OR NOT EXISTS (SELECT 1 FROM public.pvp_matches WHERE id = v_m[1] AND invite_code = 'SEQINV1' AND status = 'active')
     OR (SELECT count(*) FROM public.pvp_players WHERE match_id = v_m[1]) <> 2
     OR (SELECT count(*) FROM public.pvp_views WHERE match_id = v_m[1]) <> 2 THEN
    RAISE EXCEPTION 'the first accept did not spend the invite and seat both players';
  END IF;

  -- A second accepter while the host is in the match is turned away as busy,
  -- and nothing of theirs is written.
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[2], v_a, v_c, 'SEQINV1'));
  IF v_out IS DISTINCT FROM '{"ok": false, "error": "busy"}'::jsonb THEN
    RAISE EXCEPTION 'a second accepter of a host in a match answered %', v_out;
  END IF;
  IF EXISTS (SELECT 1 FROM public.pvp_matches WHERE id = v_m[2]) OR public.pvp_busy(v_c) IS NOT NULL THEN
    RAISE EXCEPTION 'a refused accepter was seated';
  END IF;

  -- Once that match is over the host is free, but the invite is spent: it
  -- answers taken and writes nothing.
  UPDATE public.pvp_matches SET status = 'finished' WHERE id = v_m[1];
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[3], v_a, v_c, 'SEQINV1'));
  IF v_out IS DISTINCT FROM '{"ok": false, "error": "taken"}'::jsonb THEN
    RAISE EXCEPTION 'a spent invite answered %', v_out;
  END IF;
  IF EXISTS (SELECT 1 FROM public.pvp_matches WHERE id = v_m[3])
     OR EXISTS (SELECT 1 FROM public.pvp_players WHERE match_id = v_m[3])
     OR EXISTS (SELECT 1 FROM public.pvp_views WHERE match_id = v_m[3])
     OR public.pvp_busy(v_a) IS NOT NULL OR public.pvp_busy(v_c) IS NOT NULL THEN
    RAISE EXCEPTION 'a spent invite still opened a match';
  END IF;

  -- An open invite can only be spent in a match that seats its host, and a
  -- refused attempt leaves it open for the host's friend.
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[4], v_c, v_d, 'SEQINV3'));
  IF v_out IS DISTINCT FROM '{"ok": false, "error": "taken"}'::jsonb OR EXISTS (SELECT 1 FROM public.pvp_matches WHERE id = v_m[4]) THEN
    RAISE EXCEPTION 'an invite was spent by two strangers: %', v_out;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pvp_invites WHERE code = 'SEQINV3' AND status = 'open' AND match_id IS NULL) THEN
    RAISE EXCEPTION 'a refused attempt changed an open invite';
  END IF;
  -- And not once its host has cancelled it.
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[5], v_e, v_f, 'SEQINV2'));
  IF v_out IS DISTINCT FROM '{"ok": false, "error": "taken"}'::jsonb OR EXISTS (SELECT 1 FROM public.pvp_matches WHERE id = v_m[5]) THEN
    RAISE EXCEPTION 'a cancelled invite was spent: %', v_out;
  END IF;

  -- An opening that spends no invite still seats both, and a player cannot
  -- sit across from themselves.
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[6], v_g, v_h, NULL));
  IF v_out IS DISTINCT FROM pg_catalog.jsonb_build_object('ok', true, 'match_id', v_m[6], 'spent', false) THEN
    RAISE EXCEPTION 'an opening with no invite answered %', v_out;
  END IF;
  IF public.pvp_open_direct(pg_temp.brawl_body(v_m[7], v_c, v_c, NULL)) IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb
     OR public.pvp_open_match(pg_temp.brawl_body(v_m[7], v_c, v_c, NULL, v_token)) IS DISTINCT FROM '{"ok": false, "error": "bad"}'::jsonb THEN
    RAISE EXCEPTION 'an opening against oneself was not refused as bad';
  END IF;

  -- The queue's pairing still opens a match for two claimed players, and
  -- marks them matched.
  INSERT INTO public.pvp_queue (user_id, deck, rating, display_name, status, claim_token, claimed_at) VALUES
    (v_c, v_deck, 1000, 'Queue C', 'claimed', v_token, pg_catalog.now()),
    (v_d, v_deck, 1000, 'Queue D', 'claimed', v_token, pg_catalog.now());
  v_out := public.pvp_open_match(pg_temp.brawl_body(v_m[7], v_c, v_d, NULL, v_token));
  IF v_out IS DISTINCT FROM pg_catalog.jsonb_build_object('ok', true, 'match_id', v_m[7]) THEN
    RAISE EXCEPTION 'a claimed pair opened a match and answered %', v_out;
  END IF;
  SELECT count(*) INTO v_n FROM public.pvp_queue
  WHERE user_id IN (v_c, v_d) AND status = 'matched' AND match_id = v_m[7] AND claim_token IS NULL;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'the queue rows of a paired match were not marked matched (% of 2)', v_n;
  END IF;

  -- The lock helper and the openings are for the service role and nobody else.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_role, 'public.pvp_lock_players(uuid,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION '% can EXECUTE pvp_lock_players', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.pvp_open_match(jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.pvp_open_direct(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role lost EXECUTE on an opening function';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.pvp_open_match(jsonb)', 'EXECUTE')
       OR has_function_privilege(v_role, 'public.pvp_open_direct(jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION '% can EXECUTE an opening function', v_role;
    END IF;
  END LOOP;

  DELETE FROM public.pvp_matches WHERE id = ANY (v_m);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c, v_d, v_e, v_f, v_g, v_h);
  RAISE NOTICE 'brawl opening assertions passed';
END $$;
SQL
} | "${PSQL[@]}"

# The same, overlapped. The first opening holds its transaction open with the
# match not yet visible; the second has to wait for it instead of reading
# "free" and seating the same player in another match. Each scenario needs rows
# both sessions can see, so they are committed here and removed below.
BR_A='b7b70000-0000-4000-8000-00000000000a'
BR_B='b7b70000-0000-4000-8000-00000000000b'
BR_C='b7b70000-0000-4000-8000-00000000000c'
BR_D='b7b70000-0000-4000-8000-00000000000d'
BR_E='b7b70000-0000-4000-8000-00000000000e'
BR_F='b7b70000-0000-4000-8000-00000000000f'
BR_G='b7b70000-0000-4000-8000-000000000010'
BR_TOKEN='b7b70000-0000-4000-8000-0000000000a0'
BR_M1='b7b70000-0000-4000-8000-0000000000b1'
BR_M2='b7b70000-0000-4000-8000-0000000000b2'
BR_M3='b7b70000-0000-4000-8000-0000000000b3'
BR_M4='b7b70000-0000-4000-8000-0000000000b4'
BR_M5='b7b70000-0000-4000-8000-0000000000b5'
"${PSQL[@]}" <<SQL
INSERT INTO auth.users (id) VALUES ('$BR_A'), ('$BR_B'), ('$BR_C'), ('$BR_D'), ('$BR_E'), ('$BR_F'), ('$BR_G');
INSERT INTO public.pvp_invites (code, host_id, deck, rating, display_name, kind, rules) VALUES
  ('BRRACE1', '$BR_A', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host A', 'friend', '{}'::jsonb),
  ('BRRACE2', '$BR_E', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host E', 'friend', '{}'::jsonb);
INSERT INTO public.pvp_queue (user_id, deck, rating, display_name, status, claim_token, claimed_at) VALUES
  ('$BR_E', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host E', 'claimed', '$BR_TOKEN', now()),
  ('$BR_G', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Queue G', 'claimed', '$BR_TOKEN', now());
SQL

# Runs the SQL it is given in a session of its own and prints
# "<seconds it took>|<last line of output>".
timed_psql() {
  python3 -c '
import subprocess, sys, time
start = time.monotonic()
run = subprocess.run(["psql", sys.argv[1], "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"],
                     input=sys.argv[2], text=True, capture_output=True)
elapsed = time.monotonic() - start
if run.returncode != 0:
    sys.stderr.write(run.stderr)
    sys.exit(run.returncode)
lines = run.stdout.strip().splitlines()
print("%.3f|%s" % (elapsed, lines[-1] if lines else ""))
' "$DB" "$1"
}

# Waits, up to five seconds, until the named background session is asleep
# inside its open transaction.
wait_for_holder() {
  local held=""
  for _ in $(seq 1 50); do
    held=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = '$1' AND query LIKE '%pg_sleep%';")
    if [ "$held" = "1" ]; then return 0; fi
    sleep 0.1
  done
  echo "    FAIL the $1 session never reached its sleep" >&2
  return 1
}

# Two accepters of one invite. The host is in the first match, uncommitted.
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'brawl-accept-holder';
$BRAWL_BODY_FN
BEGIN;
SELECT public.pvp_open_direct(pg_temp.brawl_body('$BR_M1', '$BR_A', '$BR_B', 'BRRACE1'));
SELECT pg_sleep(4);
COMMIT;
SQL
ACCEPT_HOLDER=$!
wait_for_holder brawl-accept-holder || { wait "$ACCEPT_HOLDER" || true; exit 1; }
ACCEPT_RACE=$(timed_psql "$BRAWL_BODY_FN
SELECT public.pvp_open_direct(pg_temp.brawl_body('$BR_M2', '$BR_A', '$BR_C', 'BRRACE1'))::text;")
wait "$ACCEPT_HOLDER"
ACCEPT_WAIT=${ACCEPT_RACE%%|*}
ACCEPT_ANSWER=${ACCEPT_RACE#*|}
ACCEPT_STATE=$("${PSQL[@]}" -tA <<SQL
SELECT concat_ws('|',
  (SELECT count(*) FROM public.pvp_players pl JOIN public.pvp_matches m ON m.id = pl.match_id
    WHERE pl.user_id = '$BR_A' AND m.status = 'active'),
  (SELECT status || ':' || coalesce(match_id::text, '') FROM public.pvp_invites WHERE code = 'BRRACE1'),
  (SELECT count(*) FROM public.pvp_matches WHERE id = '$BR_M2'),
  coalesce(public.pvp_busy('$BR_C')::text, 'free'));
SQL
)
if [ "$ACCEPT_ANSWER" != '{"ok": false, "error": "busy"}' ] \
   || [ "$ACCEPT_STATE" != "1|filled:$BR_M1|0|free" ] \
   || ! awk -v t="$ACCEPT_WAIT" 'BEGIN { exit !(t >= 1.5) }'; then
  echo "    FAIL two accepters of one invite: answer=$ACCEPT_ANSWER waited=${ACCEPT_WAIT}s state=$ACCEPT_STATE" >&2
  exit 1
fi
echo "    ok   the second accepter waited, was turned away, and the host sits in one match"

# An invite accepted while its host is being paired from the queue.
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'brawl-cross-holder';
$BRAWL_BODY_FN
BEGIN;
SELECT public.pvp_open_direct(pg_temp.brawl_body('$BR_M3', '$BR_E', '$BR_F', 'BRRACE2'));
SELECT pg_sleep(4);
COMMIT;
SQL
CROSS_HOLDER=$!
wait_for_holder brawl-cross-holder || { wait "$CROSS_HOLDER" || true; exit 1; }
CROSS_RACE=$(timed_psql "$BRAWL_BODY_FN
SELECT public.pvp_open_match(pg_temp.brawl_body('$BR_M4', '$BR_E', '$BR_G', NULL, '$BR_TOKEN'))::text;")
wait "$CROSS_HOLDER"
CROSS_WAIT=${CROSS_RACE%%|*}
CROSS_ANSWER=${CROSS_RACE#*|}
CROSS_STATE=$("${PSQL[@]}" -tA <<SQL
SELECT concat_ws('|',
  (SELECT count(*) FROM public.pvp_players pl JOIN public.pvp_matches m ON m.id = pl.match_id
    WHERE pl.user_id = '$BR_E' AND m.status = 'active'),
  (SELECT count(*) FROM public.pvp_matches WHERE id = '$BR_M4'),
  (SELECT string_agg(status || ':' || coalesce(claim_token::text, '-'), ',' ORDER BY user_id)
    FROM public.pvp_queue WHERE user_id IN ('$BR_E', '$BR_G')),
  coalesce(public.pvp_busy('$BR_G')::text, 'free'));
SQL
)
if [ "$CROSS_ANSWER" != '{"ok": false, "error": "busy"}' ] \
   || [ "$CROSS_STATE" != "1|0|left:-,waiting:-|free" ] \
   || ! awk -v t="$CROSS_WAIT" 'BEGIN { exit !(t >= 1.5) }'; then
  echo "    FAIL an invite and a queue pairing sharing a player: answer=$CROSS_ANSWER waited=${CROSS_WAIT}s state=$CROSS_STATE" >&2
  exit 1
fi
echo "    ok   a pairing that shared the host waited and was refused; the rival waits again, the host has stood up"

# The sweep for matches with a seat missing never waits on a match somebody
# else is writing: it takes what is free and leaves the rest for the next
# minute. A lock timeout turns a wait into a failure rather than a slow pass.
"${PSQL[@]}" <<SQL
INSERT INTO public.pvp_matches (id, kind, status, version, seed, state, setup, rules, state_hash, deadline)
VALUES ('$BR_M5', 'friend', 'active', 2, 7, '{"phase":"main","turn":"a","winner":null,"reason":null}'::jsonb,
        '{}'::jsonb, '{}'::jsonb, 'x', now() - INTERVAL '1 minute');
INSERT INTO public.pvp_players (match_id, user_id, seat, rating, display_name)
VALUES ('$BR_M5', '$BR_D', 'a', 1000, 'Left behind');
SQL
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'brawl-sweep-holder';
BEGIN;
SELECT id FROM public.pvp_matches WHERE id = '$BR_M5' FOR UPDATE;
SELECT pg_sleep(4);
COMMIT;
SQL
SWEEP_HOLDER=$!
wait_for_holder brawl-sweep-holder || { wait "$SWEEP_HOLDER" || true; exit 1; }
SWEEP_SKIP=$("${PSQL[@]}" -tA <<SQL 2>&1 | paste -sd: - || true
SET lock_timeout = '1500ms';
SELECT public.pvp_close_orphans() >= 0;
SELECT status FROM public.pvp_matches WHERE id = '$BR_M5';
SQL
)
wait "$SWEEP_HOLDER"
SWEEP_AFTER=$("${PSQL[@]}" -tA <<SQL | paste -sd: -
SELECT public.pvp_close_orphans() >= 1;
SELECT status || ':' || winner_seat || ':' || finish_reason FROM public.pvp_matches WHERE id = '$BR_M5';
SQL
)
if [ "$SWEEP_SKIP" != "t:active" ] || [ "$SWEEP_AFTER" != "t:finished:a:forfeit" ]; then
  echo "    FAIL the orphan sweep and a locked match: during=$SWEEP_SKIP after=$SWEEP_AFTER" >&2
  exit 1
fi
echo "    ok   the orphan sweep skipped a locked match without waiting and closed it once free"

"${PSQL[@]}" <<SQL
DELETE FROM public.pvp_matches WHERE id IN ('$BR_M1', '$BR_M2', '$BR_M3', '$BR_M4', '$BR_M5');
DELETE FROM auth.users WHERE id IN ('$BR_A', '$BR_B', '$BR_C', '$BR_D', '$BR_E', '$BR_F', '$BR_G');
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

echo "==> Asserting a payment reference can be credited only once (purchases_payment_intent_key)"
"${PSQL[@]}" <<'SQL'
-- The CCBill digest authenticates one field, the subscription id, and the
-- webhook builds payment_intent from it. A forged post that pairs a real
-- subscription id with a fresh transaction id has a fresh session id, so the
-- session-id dedup alone (ON CONFLICT (stripe_session_id)) credits it again,
-- once per transaction id, at any bundle and price the forger names. One
-- payment reference now holds one purchase row, whatever the session id says.
-- Stripe is untouched: a payment intent is unique per session there, and a
-- redelivery of the same session still answers 'duplicate' before the index
-- is ever consulted.
DO $$
DECLARE
  v_buyer  UUID := 'f1100000-0000-4000-8000-000000000001';
  v_other  UUID := 'f1100000-0000-4000-8000-000000000002';
  v_out    TEXT;
  v_gems   INTEGER;
  v_rows   INTEGER;
  v_def    TEXT;
  v_error  TEXT;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_buyer), (v_other) ON CONFLICT DO NOTHING;

  -- (1) The index is there, unique, and partial: a purchase with no reference
  --     at all (every row from before payment_intent was recorded) stays legal.
  SELECT pg_get_indexdef(i.indexrelid) INTO v_def
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  WHERE i.indrelid = 'public.purchases'::regclass
    AND c.relname = 'purchases_payment_intent_key';
  IF v_def IS NULL
     OR v_def NOT LIKE 'CREATE UNIQUE INDEX%'
     OR v_def NOT LIKE '%(payment_intent)%'
     OR v_def NOT LIKE '%WHERE (payment_intent IS NOT NULL)%' THEN
    RAISE EXCEPTION 'purchases has no partial unique index on payment_intent (found: %)', v_def;
  END IF;

  -- (2) A sale credits once; its redelivery is a duplicate and nothing more.
  SELECT fulfill_gem_purchase(v_buyer, 'gems_small', 50, 'cs_ref_first', 99, 'pi_ref_one') INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'the first sale was not credited (%)', v_out; END IF;
  SELECT fulfill_gem_purchase(v_buyer, 'gems_small', 50, 'cs_ref_first', 99, 'pi_ref_one') INTO v_out;
  IF v_out <> 'duplicate' THEN RAISE EXCEPTION 'a redelivery of the same session was not a duplicate (%)', v_out; END IF;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_buyer;
  IF v_gems <> 50 THEN RAISE EXCEPTION 'a redelivery changed the balance (gems=%)', v_gems; END IF;

  -- (3) The same reference under a fresh session id is refused, at a bigger
  --     bundle and price than the real sale, and refused by the index.
  v_error := NULL;
  BEGIN
    PERFORM fulfill_gem_purchase(v_buyer, 'gems_mega', 3750, 'cs_ref_forged', 4999, 'pi_ref_one');
  EXCEPTION WHEN unique_violation THEN
    v_error := SQLERRM;
  END;
  IF v_error IS NULL THEN
    RAISE EXCEPTION 'a payment reference already credited was credited again under a fresh session id';
  END IF;
  IF v_error NOT LIKE '%purchases_payment_intent_key%' THEN
    RAISE EXCEPTION 'the second credit was refused, but not by the payment-reference index (%)', v_error;
  END IF;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_buyer;
  IF v_gems <> 50 THEN RAISE EXCEPTION 'the refused credit still moved the balance (gems=%)', v_gems; END IF;
  IF EXISTS (SELECT 1 FROM purchases WHERE stripe_session_id = 'cs_ref_forged') THEN
    RAISE EXCEPTION 'the refused credit left a purchases row behind';
  END IF;

  -- (4) Naming another account does not get round it: the reference belongs to
  --     the payment, not to whoever the post says the buyer is.
  v_error := NULL;
  BEGIN
    PERFORM fulfill_gem_purchase(v_other, 'gems_mega', 3750, 'cs_ref_forged_other', 4999, 'pi_ref_one');
  EXCEPTION WHEN unique_violation THEN
    v_error := SQLERRM;
  END;
  IF v_error IS NULL THEN
    RAISE EXCEPTION 'a payment reference was credited to a second account';
  END IF;
  SELECT count(*) INTO v_rows FROM user_gems WHERE user_id = v_other;
  IF v_rows <> 0 THEN RAISE EXCEPTION 'the refused credit still opened a balance for the second account'; END IF;

  -- (5) A purchase with no reference is not constrained: rows from before the
  --     column was filled, and any sale whose provider sent none, stay legal.
  SELECT fulfill_gem_purchase(v_other, 'gems_small', 50, 'cs_ref_null_1', 99, NULL) INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'a sale with no reference was refused (%)', v_out; END IF;
  SELECT fulfill_gem_purchase(v_other, 'gems_small', 50, 'cs_ref_null_2', 99, NULL) INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'a second sale with no reference was refused (%)', v_out; END IF;

  -- (6) The reversal path is untouched: it finds the one row by its reference.
  SELECT reverse_gem_purchase('pi_ref_one', 'refunded') INTO v_out;
  IF v_out <> 'reversed' THEN RAISE EXCEPTION 'the one row for a reference was not reversible (%)', v_out; END IF;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_buyer;
  IF v_gems <> 0 THEN RAISE EXCEPTION 'the reversal did not take the sale back (gems=%)', v_gems; END IF;

  RAISE NOTICE 'one-credit-per-payment-reference assertions passed';
END $$;
SQL

echo "==> Asserting two overlapping credits for one payment reference cannot both land"
# The forger does not post once: a burst of posts, each with a fresh
# transaction id and the same subscription id, is in flight together, which is
# what a read-then-insert check cannot stop and a unique index can. A credits
# and holds its transaction open; B starts meanwhile with a fresh session id
# and a bigger bundle. Without the index B credits too (verified: 3800 gems,
# two rows); with it B waits for A and is refused.
REF_USER='f1100000-0000-4000-8000-00000000000a'
"${PSQL[@]}" -c "INSERT INTO auth.users(id) VALUES ('$REF_USER') ON CONFLICT DO NOTHING;"
"${PSQL[@]}" -c "BEGIN; SELECT fulfill_gem_purchase('$REF_USER', 'gems_small', 50, 'cs_refrace_a', 99, 'pi_refrace'); SELECT pg_sleep(3); COMMIT;" >/dev/null &
REF_A=$!
sleep 1
REF_B_OUT=$(psql "$DB" -q -t -A -c "SELECT fulfill_gem_purchase('$REF_USER', 'gems_mega', 3750, 'cs_refrace_b', 4999, 'pi_refrace');" 2>&1 || true)
wait "$REF_A"
REF_GEMS=$(psql "$DB" -q -t -A -c "SELECT gems FROM user_gems WHERE user_id = '$REF_USER';")
if [ "$REF_GEMS" != "50" ] || ! grep -q purchases_payment_intent_key <<<"$REF_B_OUT"; then
  echo "    FAIL overlapping credits for one payment reference: gems=$REF_GEMS, second said: $REF_B_OUT"
  exit 1
fi
echo "    ok   the second waited for the first and was refused by the index"

echo "==> Asserting the unique-index migration refuses to build over duplicates, names them, and changes nothing"
# Replayed on a database that already holds two rows for one reference (the
# index dropped inside the transaction to stand in for the database as it was
# before the migration). It must stop with a message that names the reference,
# not with Postgres's bare 'could not create unique index', and the whole
# transaction must roll back: the index is still there afterwards and neither
# fixture row survives.
DUPREF_OUT=$(psql "$DB" -v ON_ERROR_STOP=1 -q --single-transaction 2>&1 <<'SQL' || true
DROP INDEX public.purchases_payment_intent_key;
INSERT INTO auth.users(id) VALUES ('f1100000-0000-4000-8000-000000000008') ON CONFLICT DO NOTHING;
INSERT INTO public.purchases (user_id, bundle_id, gems_granted, stripe_session_id, amount_paid, payment_intent)
VALUES ('f1100000-0000-4000-8000-000000000008', 'gems_small', 50, 'cs_dupref_a', 99, 'pi_dupref_twice'),
       ('f1100000-0000-4000-8000-000000000008', 'gems_small', 50, 'cs_dupref_b', 99, 'pi_dupref_twice');
\i supabase/migrations/20261212110000_one_purchase_per_payment_reference.sql
SQL
)
DUPREF_INDEX=$(psql "$DB" -q -t -A -c "SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'purchases_payment_intent_key';")
DUPREF_ROWS=$(psql "$DB" -q -t -A -c "SELECT count(*) FROM public.purchases WHERE stripe_session_id LIKE 'cs_dupref_%';")
if ! grep -q 'pi_dupref_twice' <<<"$DUPREF_OUT" || ! grep -q 'payment reference' <<<"$DUPREF_OUT" \
   || [ "$DUPREF_INDEX" != "1" ] || [ "$DUPREF_ROWS" != "0" ]; then
  echo "    FAIL duplicate pre-check: index=$DUPREF_INDEX fixture rows=$DUPREF_ROWS, migration said:"
  printf '%s\n' "$DUPREF_OUT" | sed 's/^/         /'
  exit 1
fi
echo "    ok   the migration named pi_dupref_twice and rolled everything back"

echo "==> Asserting a won dispute gives back what the reversal took, not the whole bundle"
"${PSQL[@]}" <<'SQL'
-- reverse_gem_purchase clamps at the buyer's balance, so gems already spent on
-- server-recorded shortcuts are not there to take. restore_gem_purchase used
-- to add the whole bundle back regardless: 160 bought, 140 spent, 20 taken,
-- 160 returned. The reversal now writes down what it took
-- (purchases.gems_reversed) and the restore returns exactly that.
DO $$
DECLARE
  v_spender UUID := 'f1100000-0000-4000-8000-000000000003';
  v_plain   UUID := 'f1100000-0000-4000-8000-000000000004';
  v_legacy  UUID := 'f1100000-0000-4000-8000-000000000005';
  v_broke   UUID := 'f1100000-0000-4000-8000-000000000009';
  v_out     TEXT;
  v_gems    INTEGER;
  v_taken   INTEGER;
  v_status  TEXT;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_spender), (v_plain), (v_legacy), (v_broke) ON CONFLICT DO NOTHING;

  -- (1) Buy 160, spend 140 on two server-recorded shortcuts.
  SELECT fulfill_gem_purchase(v_spender, 'gems_medium', 160, 'cs_clamp_spender', 799, 'pi_clamp_spender') INTO v_out;
  IF v_out <> 'credited' THEN RAISE EXCEPTION 'the 160-gem sale was not credited (%)', v_out; END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_spender::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.buy_convenience('clamp-instant-open', 'instant_open');
  PERFORM public.buy_convenience('clamp-storage', 'storage');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_spender;
  IF v_gems <> 20 THEN RAISE EXCEPTION 'setup: 160 less 80 and 60 should leave 20 (gems=%)', v_gems; END IF;

  SELECT reverse_gem_purchase('pi_clamp_spender', 'disputed') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_spender;
  SELECT gems_reversed INTO v_taken FROM purchases WHERE stripe_session_id = 'cs_clamp_spender';
  IF v_out <> 'reversed' OR v_gems <> 0 OR v_taken IS DISTINCT FROM 20 THEN
    RAISE EXCEPTION 'the reversal did not record the 20 it took (out=%, gems=%, gems_reversed=%)', v_out, v_gems, v_taken;
  END IF;

  SELECT restore_gem_purchase('pi_clamp_spender') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_spender;
  SELECT status, gems_reversed INTO v_status, v_taken FROM purchases WHERE stripe_session_id = 'cs_clamp_spender';
  IF v_out <> 'restored' OR v_gems <> 20 THEN
    RAISE EXCEPTION 'a won dispute did not return exactly what was taken (out=%, gems=%, expected 20 not 160)', v_out, v_gems;
  END IF;
  IF v_status <> 'completed' OR v_taken IS NOT NULL THEN
    RAISE EXCEPTION 'the restored purchase was not reset (status=%, gems_reversed=%)', v_status, v_taken;
  END IF;
  SELECT restore_gem_purchase('pi_clamp_spender') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_spender;
  IF v_out <> 'not_reversed' OR v_gems <> 20 THEN
    RAISE EXCEPTION 'a replayed restore credited again (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- (2) Nothing spent: the whole bundle goes and the whole bundle comes back.
  SELECT fulfill_gem_purchase(v_plain, 'gems_medium', 160, 'cs_clamp_plain', 799, 'pi_clamp_plain') INTO v_out;
  SELECT reverse_gem_purchase('pi_clamp_plain', 'disputed') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_plain;
  SELECT gems_reversed INTO v_taken FROM purchases WHERE stripe_session_id = 'cs_clamp_plain';
  IF v_gems <> 0 OR v_taken IS DISTINCT FROM 160 THEN
    RAISE EXCEPTION 'an unspent bundle was not taken whole (gems=%, gems_reversed=%)', v_gems, v_taken;
  END IF;
  SELECT restore_gem_purchase('pi_clamp_plain') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_plain;
  IF v_out <> 'restored' OR v_gems <> 160 THEN
    RAISE EXCEPTION 'the ordinary round trip changed (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- (3) A reversal made before the column existed has no figure. It is
  --     restored whole, as it always was: nothing in the row says otherwise.
  SELECT fulfill_gem_purchase(v_legacy, 'gems_medium', 160, 'cs_clamp_legacy', 799, 'pi_clamp_legacy') INTO v_out;
  UPDATE user_gems SET gems = 0 WHERE user_id = v_legacy;
  UPDATE purchases SET status = 'disputed', gems_reversed = NULL WHERE stripe_session_id = 'cs_clamp_legacy';
  SELECT restore_gem_purchase('pi_clamp_legacy') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_legacy;
  IF v_out <> 'restored' OR v_gems <> 160 THEN
    RAISE EXCEPTION 'a reversal with no recorded figure was not restored whole (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- (4) Every gem already spent: the reversal takes nothing, and a won
  --     dispute restores nothing rather than the bundle.
  SELECT fulfill_gem_purchase(v_broke, 'gems_medium', 160, 'cs_clamp_broke', 799, 'pi_clamp_broke') INTO v_out;
  UPDATE user_gems SET gems = 0 WHERE user_id = v_broke;
  SELECT reverse_gem_purchase('pi_clamp_broke', 'disputed') INTO v_out;
  SELECT gems_reversed INTO v_taken FROM purchases WHERE stripe_session_id = 'cs_clamp_broke';
  IF v_out <> 'reversed' OR v_taken IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'a reversal against an empty balance recorded % (out=%)', v_taken, v_out;
  END IF;
  SELECT restore_gem_purchase('pi_clamp_broke') INTO v_out;
  SELECT gems INTO v_gems FROM user_gems WHERE user_id = v_broke;
  IF v_out <> 'restored' OR v_gems <> 0 THEN
    RAISE EXCEPTION 'a won dispute over spent gems minted some (out=%, gems=%)', v_out, v_gems;
  END IF;

  -- (5) A refund is still never restorable, and still takes what is there.
  SELECT fulfill_gem_purchase(v_spender, 'gems_medium', 160, 'cs_clamp_refund', 799, 'pi_clamp_refund') INTO v_out;
  SELECT reverse_gem_purchase('pi_clamp_refund', 'refunded') INTO v_out;
  SELECT restore_gem_purchase('pi_clamp_refund') INTO v_out;
  IF v_out <> 'not_reversed' THEN RAISE EXCEPTION 'a refunded purchase was restorable (%)', v_out; END IF;

  RAISE NOTICE 'reversal-clamp assertions passed';
END $$;
SQL

echo "==> Asserting overlapping reversals, restores and spends agree on one answer (the row locks)"
# reverse_gem_purchase locks the purchase row and then the buyer's balance row,
# restore_gem_purchase locks the purchase row, and those three FOR UPDATEs are
# all that make two webhook deliveries, or a delivery and a shortcut bought in
# the same instant, agree. Every test above runs one session at a time, so none
# of them would notice a lock gone. These are three real overlaps: each holder
# sits asleep inside its open transaction while a second session runs, and each
# case asserts the OUTCOME the lock buys. That the second session waited proves
# nothing: without the lock it still waits, on the UPDATE's own row lock.
#   (a) A shortcut is bought (160 -> 20) while the dispute's reversal runs.
#       Without the balance lock the reversal read 160, tried to take 160, and
#       the balance refused it with 23514; with it the reversal waits, reads 20
#       and takes 20.
#   (b) dispute.closed and dispute.funds_reinstated both restore one purchase.
#       Without the purchase lock both read 'disputed' and the balance is
#       credited twice (320 for a 160-gem sale).
#   (c) A refund and a dispute both reverse one purchase. Without the purchase
#       lock both read 'completed', the balance is taken from twice (320 to 0),
#       and the second reason overwrites the first.
# Every fixture id carries a per-run suffix, so a rerun against the same
# database cannot meet the last run's rows.
LK_RUN=$(printf '%04x' "$RANDOM")
LK_SPEND="f1100000-0000-4000-8000-000000a1$LK_RUN"
LK_RESTORE="f1100000-0000-4000-8000-000000a2$LK_RUN"
LK_TWICE="f1100000-0000-4000-8000-000000a3$LK_RUN"
"${PSQL[@]}" >/dev/null <<SQL
INSERT INTO auth.users(id) VALUES ('$LK_SPEND'), ('$LK_RESTORE'), ('$LK_TWICE');
SELECT public.fulfill_gem_purchase('$LK_SPEND', 'gems_medium', 160, 'cs_lk_spend_$LK_RUN', 799, 'pi_lk_spend_$LK_RUN');
SELECT public.fulfill_gem_purchase('$LK_RESTORE', 'gems_medium', 160, 'cs_lk_restore_$LK_RUN', 799, 'pi_lk_restore_$LK_RUN');
SELECT public.reverse_gem_purchase('pi_lk_restore_$LK_RUN', 'disputed');
SELECT public.fulfill_gem_purchase('$LK_TWICE', 'gems_medium', 160, 'cs_lk_twice_a_$LK_RUN', 799, 'pi_lk_twice_a_$LK_RUN');
SELECT public.fulfill_gem_purchase('$LK_TWICE', 'gems_medium', 160, 'cs_lk_twice_b_$LK_RUN', 799, 'pi_lk_twice_b_$LK_RUN');
SQL

"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'lock-spend-holder';
BEGIN;
UPDATE public.user_gems SET gems = gems - 140, updated_at = now() WHERE user_id = '$LK_SPEND';
SELECT pg_sleep(4);
COMMIT;
SQL
LK_HOLD_SPEND=$!
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'lock-restore-holder';
BEGIN;
SELECT public.restore_gem_purchase('pi_lk_restore_$LK_RUN');
SELECT pg_sleep(4);
COMMIT;
SQL
LK_HOLD_RESTORE=$!
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'lock-reverse-holder';
BEGIN;
SELECT public.reverse_gem_purchase('pi_lk_twice_a_$LK_RUN', 'refunded');
SELECT pg_sleep(4);
COMMIT;
SQL
LK_HOLD_REVERSE=$!
for LK_NAME in lock-spend-holder lock-restore-holder lock-reverse-holder; do
  wait_for_holder "$LK_NAME" || { wait "$LK_HOLD_SPEND" "$LK_HOLD_RESTORE" "$LK_HOLD_REVERSE" || true; exit 1; }
done

# All three second sessions start together, each in a session of its own;
# the sqlstate verbosity makes an error print as its bare code (23514).
LK_TMP=$(mktemp -d)
( psql "$DB" -q -t -A -v VERBOSITY=sqlstate -c "SELECT public.reverse_gem_purchase('pi_lk_spend_$LK_RUN', 'disputed');" >"$LK_TMP/spend" 2>&1 || true ) &
LK_SECOND_SPEND=$!
( psql "$DB" -q -t -A -v VERBOSITY=sqlstate -c "SELECT public.restore_gem_purchase('pi_lk_restore_$LK_RUN');" >"$LK_TMP/restore" 2>&1 || true ) &
LK_SECOND_RESTORE=$!
( psql "$DB" -q -t -A -v VERBOSITY=sqlstate -c "SELECT public.reverse_gem_purchase('pi_lk_twice_a_$LK_RUN', 'disputed');" >"$LK_TMP/reverse" 2>&1 || true ) &
LK_SECOND_REVERSE=$!
wait "$LK_SECOND_SPEND" "$LK_SECOND_RESTORE" "$LK_SECOND_REVERSE"
for LK_PID in "$LK_HOLD_SPEND" "$LK_HOLD_RESTORE" "$LK_HOLD_REVERSE"; do
  wait "$LK_PID" || { echo "    FAIL a lock holder did not finish its transaction" >&2; exit 1; }
done

LK_SPEND_SAID=$(tail -n 1 "$LK_TMP/spend")
LK_RESTORE_SAID=$(tail -n 1 "$LK_TMP/restore")
LK_REVERSE_SAID=$(tail -n 1 "$LK_TMP/reverse")
rm -rf "$LK_TMP"
LK_SPEND_NOW=$("${PSQL[@]}" -tA -c "SELECT g.gems || '/' || coalesce(p.gems_reversed::text, 'null') FROM public.user_gems g JOIN public.purchases p ON p.user_id = g.user_id AND p.stripe_session_id = 'cs_lk_spend_$LK_RUN' WHERE g.user_id = '$LK_SPEND';")
LK_RESTORE_NOW=$("${PSQL[@]}" -tA -c "SELECT gems FROM public.user_gems WHERE user_id = '$LK_RESTORE';")
LK_REVERSE_NOW=$("${PSQL[@]}" -tA -c "SELECT g.gems || '/' || p.status FROM public.user_gems g JOIN public.purchases p ON p.user_id = g.user_id AND p.stripe_session_id = 'cs_lk_twice_a_$LK_RUN' WHERE g.user_id = '$LK_TWICE';")
"${PSQL[@]}" >/dev/null <<SQL
DELETE FROM public.purchases WHERE user_id IN ('$LK_SPEND', '$LK_RESTORE', '$LK_TWICE');
DELETE FROM auth.users WHERE id IN ('$LK_SPEND', '$LK_RESTORE', '$LK_TWICE');
SQL

LK_FAILED=0
if [ "$LK_SPEND_SAID" != "reversed" ] || [ "$LK_SPEND_NOW" != "0/20" ]; then
  echo "    FAIL a reversal overlapping a spend: said '$LK_SPEND_SAID', balance/gems_reversed $LK_SPEND_NOW (expected reversed, 0/20: the 20 left, not the 160 bought)" >&2
  LK_FAILED=1
fi
if [ "$LK_RESTORE_SAID" != "not_reversed" ] || [ "$LK_RESTORE_NOW" != "160" ]; then
  echo "    FAIL two restores of one won dispute: the second said '$LK_RESTORE_SAID', balance $LK_RESTORE_NOW (expected not_reversed, 160 credited once)" >&2
  LK_FAILED=1
fi
if [ "$LK_REVERSE_SAID" != "already_reversed" ] || [ "$LK_REVERSE_NOW" != "160/refunded" ]; then
  echo "    FAIL two reversals of one payment: the second said '$LK_REVERSE_SAID', balance/status $LK_REVERSE_NOW (expected already_reversed, 160/refunded: taken from once, the first reason kept)" >&2
  LK_FAILED=1
fi
if [ "$LK_FAILED" != "0" ]; then exit 1; fi
echo "    ok   a reversal behind a spend took what was left, and a second restore and a second reversal found the purchase already done"

echo "==> Asserting battle results are spaced and capped per account"
"${PSQL[@]}" <<'SQL'
-- sync_battle_result takes the client's word that it won, so its brakes bound
-- what a forger can bank: five a minute was a rate, not a total, about 7,200
-- wins a day. Now one counted result per 20 seconds and 200 per 24 hours, both
-- through consume_rate_limit. A call either limit drops returns silently, like
-- the minute limit already did.
DO $$
DECLARE
  v_uid     UUID := 'f1100000-0000-4000-8000-000000000006';
  v_battles INTEGER;
  v_wins    INTEGER;
  v_losses  INTEGER;
  v_streak  INTEGER;
  v_coins   INTEGER;
  v_paid    INTEGER;
  v_day     INTEGER;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  INSERT INTO public.players(user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);

  -- The coins a counted result pays are the server's own (20261215190000: the
  -- fight formula, the Coin Doubler, the night's terms), so they depend on the
  -- clock and the streak and the argument the client sends is not read. What
  -- is asserted here is that a dropped result pays nothing: the coins are the
  -- same as they were after the last one that counted.

  -- (1) A burst counts once. Three calls is under the minute limit of five, so
  --     the two that do not count are dropped by the gap, not by that.
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(true, 100, 0, 5);
  RESET ROLE;
  SELECT coins INTO v_paid FROM public.players WHERE user_id = v_uid;
  IF v_paid IS NULL OR v_paid <= 0 THEN
    RAISE EXCEPTION 'the first result paid no coins (coins=%)', v_paid;
  END IF;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(true, 100, 0, 5);
  PERFORM public.sync_battle_result(true, 100, 0, 5);
  RESET ROLE;
  SELECT total_battles, wins, best_win_streak, coins INTO v_battles, v_wins, v_streak, v_coins
  FROM public.players WHERE user_id = v_uid;
  IF v_battles <> 1 OR v_wins <> 1 OR v_streak <> 1 OR v_coins IS DISTINCT FROM v_paid THEN
    RAISE EXCEPTION 'a burst of three results did not count once (battles=%, wins=%, best streak=%, coins=% after the first, % after three)',
      v_battles, v_wins, v_streak, v_paid, v_coins;
  END IF;
  -- A result the gap drops must not spend a place under the daily ceiling.
  SELECT request_count INTO v_day FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = 'battle_result_day';
  IF v_day IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'dropped results spent places under the daily ceiling (count=%)', v_day;
  END IF;

  -- (2) Twenty seconds is the gap: ten seconds on, the wait is not over and
  --     the result is dropped; twenty-five on, it is, and the next one counts
  --     (a loss this time: the brakes are on results, not on wins). The minute
  --     row is left alone, with room for both calls.
  UPDATE public.rate_limits SET window_start = window_start - interval '10 seconds'
  WHERE user_id = v_uid AND action_type = 'battle_result_gap';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(false, 100, 0, 5);
  RESET ROLE;
  SELECT total_battles, losses, coins INTO v_battles, v_losses, v_coins FROM public.players WHERE user_id = v_uid;
  IF v_battles <> 1 OR v_losses <> 0 OR v_coins IS DISTINCT FROM v_paid THEN
    RAISE EXCEPTION 'a result ten seconds after the last counted one counted (battles=%, losses=%, coins=% not %)', v_battles, v_losses, v_coins, v_paid;
  END IF;
  UPDATE public.rate_limits SET window_start = window_start - interval '15 seconds'
  WHERE user_id = v_uid AND action_type = 'battle_result_gap';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(false, 100, 0, 5);
  RESET ROLE;
  SELECT total_battles, losses INTO v_battles, v_losses FROM public.players WHERE user_id = v_uid;
  IF v_battles <> 2 OR v_losses <> 1 THEN
    RAISE EXCEPTION 'a result twenty-five seconds after the last counted one was dropped (battles=%, losses=%)', v_battles, v_losses;
  END IF;

  -- (3) The ceiling: 199 counted today, so one more counts and the next does
  --     not. The short windows are aged out each time, so only the ceiling is
  --     in play.
  UPDATE public.rate_limits SET request_count = 199
  WHERE user_id = v_uid AND action_type = 'battle_result_day';
  UPDATE public.rate_limits SET window_start = window_start - interval '2 minutes'
  WHERE user_id = v_uid AND action_type IN ('battle_result', 'battle_result_gap');
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(true, 100, 0, 5);
  RESET ROLE;
  SELECT total_battles, coins INTO v_battles, v_paid FROM public.players WHERE user_id = v_uid;
  IF v_battles <> 3 THEN
    RAISE EXCEPTION 'the 200th result of the day did not count (battles=%)', v_battles;
  END IF;
  UPDATE public.rate_limits SET window_start = window_start - interval '2 minutes'
  WHERE user_id = v_uid AND action_type IN ('battle_result', 'battle_result_gap');
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(false, 100, 0, 5);
  RESET ROLE;
  SELECT total_battles, losses, coins INTO v_battles, v_losses, v_coins FROM public.players WHERE user_id = v_uid;
  IF v_battles <> 3 OR v_losses <> 1 THEN
    RAISE EXCEPTION 'a result past the daily ceiling counted (battles=%, losses=%)', v_battles, v_losses;
  END IF;
  IF v_coins IS DISTINCT FROM v_paid THEN
    RAISE EXCEPTION 'dropped results paid coins (coins=%, were % after the last counted one)', v_coins, v_paid;
  END IF;

  -- (4) The window is a day: once it has passed, results count again and the
  --     count starts over.
  UPDATE public.rate_limits SET window_start = window_start - interval '25 hours'
  WHERE user_id = v_uid AND action_type = 'battle_result_day';
  UPDATE public.rate_limits SET window_start = window_start - interval '2 minutes'
  WHERE user_id = v_uid AND action_type IN ('battle_result', 'battle_result_gap');
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.sync_battle_result(true, 100, 0, 5);
  RESET ROLE;
  SELECT total_battles INTO v_battles FROM public.players WHERE user_id = v_uid;
  SELECT request_count INTO v_day FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = 'battle_result_day';
  IF v_battles <> 4 OR v_day IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'results did not count again after the day passed (battles=%, day count=%)', v_battles, v_day;
  END IF;

  -- (5) Still a signed-in call and nothing else: no session, no write, and
  --     the grants the earlier migration set are as they were.
  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.sync_battle_result(true, 100, 0, 5);
    RAISE EXCEPTION 'a result with no session was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'Unauthorized%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  IF has_function_privilege('anon', 'public.sync_battle_result(boolean,integer,integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.sync_battle_result(boolean,integer,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'sync_battle_result grants changed: anon must not, authenticated must, execute it';
  END IF;

  RAISE NOTICE 'battle-result brake assertions passed';
END $$;
SQL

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

echo "==> pvp-timeout returns before vault and net when nothing is due"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_future UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  v_due    UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  v_fn     TEXT;
  v_err    TEXT;
  v_line   TEXT;
  v_plan   TEXT := '';
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.pvp_timeout_due()',
    'private.pvp_cron_call(text)',
    'private.prune_cron_run_details()'
  ] LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = v_fn::regprocedure) IS NOT TRUE THEN
      RAISE EXCEPTION '% must be SECURITY DEFINER', v_fn;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc
      WHERE oid = v_fn::regprocedure
        AND proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION '% must pin an empty search_path', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn::regprocedure, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION '% is executable by a client role', v_fn;
    END IF;
  END LOOP;

  -- The early-return path. Vault and pg_net are not installed here, so any
  -- call that gets past the EXISTS raises invalid_schema_name.
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'the scratch database already had an overdue match';
  END IF;
  BEGIN
    PERFORM private.pvp_cron_call('pvp-timeout');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'idle pvp-timeout reached vault or net: % %', SQLSTATE, SQLERRM;
  END;

  INSERT INTO public.pvp_matches (
    id, kind, status, seed, state, setup, rules, state_hash, deadline
  ) VALUES (
    v_future, 'ladder', 'active', 1, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'future',
    pg_catalog.now() + INTERVAL '1 hour'
  );
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a live match still inside its clock looked due';
  END IF;
  BEGIN
    PERFORM private.pvp_cron_call('pvp-timeout');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a future deadline still posted: % %', SQLSTATE, SQLERRM;
  END;

  INSERT INTO public.pvp_matches (
    id, kind, status, seed, state, setup, rules, state_hash, deadline
  ) VALUES (
    v_due, 'ladder', 'active', 1, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'due',
    pg_catalog.now() - INTERVAL '1 minute'
  );
  IF NOT private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'an overdue live match was not due';
  END IF;

  v_err := NULL;
  BEGIN
    PERFORM private.pvp_cron_call('pvp-timeout');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_err IS NULL THEN
    RAISE EXCEPTION 'an overdue match returned without vault or net';
  END IF;
  IF v_err NOT LIKE '3F000%' AND v_err NOT LIKE '42P01%' AND v_err NOT LIKE '42883%' THEN
    RAISE EXCEPTION 'overdue pvp-timeout failed unexpectedly: %', v_err;
  END IF;

  UPDATE public.pvp_matches SET status = 'finished' WHERE id = v_due;
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a finished match still looked due';
  END IF;
  BEGIN
    PERFORM private.pvp_cron_call('pvp-timeout');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a finished match still posted: % %', SQLSTATE, SQLERRM;
  END;

  v_err := NULL;
  BEGIN
    PERFORM private.pvp_cron_call('replay-prune');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_err IS NULL OR (v_err NOT LIKE '3F000%' AND v_err NOT LIKE '42P01%' AND v_err NOT LIKE '42883%') THEN
    RAISE EXCEPTION 'replay-prune should still reach vault or net, got %', COALESCE(v_err, 'no error');
  END IF;

  BEGIN
    PERFORM private.pvp_cron_call('not-a-job');
    RAISE EXCEPTION 'probe: an unknown cron function was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'pvp_cron_call:%' THEN
      RAISE;
    END IF;
  END;

  UPDATE public.pvp_matches
  SET status = 'active', deadline = pg_catalog.now() - INTERVAL '1 minute'
  WHERE id = v_due;
  PERFORM set_config('enable_seqscan', 'off', true);
  FOR v_line IN EXECUTE $explain$
    EXPLAIN SELECT EXISTS (
      SELECT 1
      FROM public.pvp_matches
      WHERE status = 'active'
        AND deadline IS NOT NULL
        AND deadline <= pg_catalog.now()
    )
  $explain$
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  IF v_plan NOT LIKE '%pvp_matches_due_idx%' THEN
    RAISE EXCEPTION 'the due check did not use pvp_matches_due_idx: %', v_plan;
  END IF;
  PERFORM set_config('enable_seqscan', 'on', true);

  DELETE FROM public.pvp_matches WHERE id IN (v_future, v_due);
END $$;
SQL

echo "==> pvp-timeout still runs on a minute with anyone in the queue (20261222130200)"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a   UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
  v_err TEXT;
  v_plan TEXT := '';
  v_line TEXT;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_a) ON CONFLICT DO NOTHING;
  DELETE FROM public.pvp_queue;

  -- No overdue match and nobody searching: an idle minute, as before.
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'an empty queue and no overdue match looked due';
  END IF;

  -- A stool waiting: the matchmaker's minute. The call has to get as far as
  -- Vault, which the scratch database lacks.
  INSERT INTO public.pvp_queue (user_id, deck, rating, display_name) VALUES (v_a, ARRAY[1,2,3], 1000, 'A');
  IF NOT private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a waiting stool did not make the minute due: two hidden tabs would never be paired';
  END IF;
  v_err := NULL;
  BEGIN
    PERFORM private.pvp_cron_call('pvp-timeout');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_err IS NULL OR (v_err NOT LIKE '3F000%' AND v_err NOT LIKE '42P01%' AND v_err NOT LIKE '42883%') THEN
    RAISE EXCEPTION 'a waiting stool should reach vault or net, got %', COALESCE(v_err, 'no error');
  END IF;

  -- A claim a crashed call left behind is put back by the sweep, so it is due too.
  UPDATE public.pvp_queue
  SET status = 'claimed', claim_token = pg_catalog.gen_random_uuid(), claimed_at = pg_catalog.now() - INTERVAL '1 minute'
  WHERE user_id = v_a;
  IF NOT private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a stale claim did not make the minute due';
  END IF;

  -- Someone who left, or was matched, is not waiting for anything.
  UPDATE public.pvp_queue SET status = 'left', claim_token = NULL, claimed_at = NULL WHERE user_id = v_a;
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a stool that left made the minute due';
  END IF;
  UPDATE public.pvp_queue SET status = 'matched' WHERE user_id = v_a;
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a stool that was matched made the minute due';
  END IF;
  BEGIN
    PERFORM private.pvp_cron_call('pvp-timeout');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'an idle minute reached vault or net after the queue emptied: % %', SQLSTATE, SQLERRM;
  END;

  -- The waiting test reads pvp_queue_waiting_idx (the table is a handful of
  -- rows on a real project, so only the plan's index is asserted here).
  UPDATE public.pvp_queue SET status = 'waiting' WHERE user_id = v_a;
  PERFORM set_config('enable_seqscan', 'off', true);
  FOR v_line IN EXECUTE $explain$
    EXPLAIN SELECT EXISTS (SELECT 1 FROM public.pvp_queue WHERE status = 'waiting')
  $explain$
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  PERFORM set_config('enable_seqscan', 'on', true);
  IF v_plan NOT LIKE '%pvp_queue_waiting_idx%' THEN
    RAISE EXCEPTION 'the waiting check did not use pvp_queue_waiting_idx: %', v_plan;
  END IF;

  DELETE FROM public.pvp_queue WHERE user_id = v_a;
END $$;
SQL

echo "==> A replayed fight moves the board as the game's own level does"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_u      UUID := 'c0c0c0c0-c0c0-40c0-80c0-c0c0c0c0c0c0';
  v_ticket UUID;
  v_json   JSONB;
  v_exp    INTEGER;
  v_level  INTEGER;
  v_row    RECORD;
  i        INTEGER;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_u) ON CONFLICT DO NOTHING;
  CREATE TEMP TABLE board_fixture (wins INTEGER, experience INTEGER) ON COMMIT DROP;
  -- Wins and nothing else, and what the game sends the board after them.
  -- src/lib/boardLevelSql.test.js works this table out from the store.
  INSERT INTO board_fixture VALUES
    (1, 50), (2, 100), (5, 200), (10, 307), (20, 437), (40, 589), (65, 701), (150, 900), (775, 1300);
  FOR v_row IN SELECT * FROM board_fixture LOOP
    v_exp := public.board_experience(v_row.wins * 50);
    IF v_exp <> v_row.experience THEN
      RAISE EXCEPTION '% wins read as % on the board, not %', v_row.wins, v_exp, v_row.experience;
    END IF;
  END LOOP;

  FOR i IN 1..40 LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_u::text, 'role', 'authenticated')::text, true);
    DELETE FROM public.rate_limits WHERE user_id = v_u;
    UPDATE public.pack_wallet SET win_marked_at = NULL WHERE user_id = v_u;
    v_ticket := (public.issue_reward_ticket('house', NULL)->>'ticket_id')::uuid;
    PERFORM public.lock_reward_deal(v_u, v_ticket, '{"player_ids":["1"],"opponent_ids":["2"]}'::jsonb);
    UPDATE public.reward_tickets SET created_at = pg_catalog.now() - INTERVAL '1 minute' WHERE id = v_ticket;
    v_json := public.apply_verified_house_reward(v_u, v_ticket, md5(i::text), true, 20, 0);
    IF v_json->>'won' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'replayed win % was refused: %', i, v_json; END IF;
    SELECT experience, level INTO v_exp, v_level FROM public.players WHERE user_id = v_u;
    IF EXISTS (SELECT 1 FROM board_fixture f WHERE f.wins = i AND (f.experience <> v_exp OR 1 + f.experience / 100 <> v_level)) THEN
      RAISE EXCEPTION 'after % replayed wins the board reads % at level %', i, v_exp, v_level;
    END IF;
  END LOOP;

  -- The accepted save is as far as the client's own number is believed.
  DELETE FROM public.rate_limits WHERE user_id = v_u;
  PERFORM public.sync_player_level(100, 9999);
  SELECT experience INTO v_exp FROM public.players WHERE user_id = v_u;
  IF v_exp <> 589 THEN RAISE EXCEPTION 'a client climbed past its replayed fights, to %', v_exp; END IF;
  RAISE NOTICE 'board level assertions passed';
END $$;
SQL

echo "==> A stool nobody sits on is given up, and an invite gives up both (20261228130000, 130100)"
{
  printf '%s\n' "$BRAWL_BODY_FN"
  cat <<'SQL'
DO $$
DECLARE
  v_a    UUID := pg_catalog.gen_random_uuid();
  v_b    UUID := pg_catalog.gen_random_uuid();
  v_c    UUID := pg_catalog.gen_random_uuid();
  v_d    UUID := pg_catalog.gen_random_uuid();
  v_m    UUID[] := ARRAY[]::UUID[];
  v_i    INTEGER;
  v_out  JSONB;
  v_seen TIMESTAMPTZ;
  v_role TEXT;
  v_fn   TEXT;
  v_plan TEXT := '';
  v_line TEXT;
  v_deck CONSTANT INTEGER[] := ARRAY[1,2,3,4,5,6,7,8,9,10];
BEGIN
  FOR v_i IN 1..4 LOOP
    v_m := v_m || pg_catalog.gen_random_uuid();
  END LOOP;
  INSERT INTO auth.users (id) VALUES (v_a), (v_b), (v_c), (v_d);
  DELETE FROM public.pvp_queue;

  FOREACH v_fn IN ARRAY ARRAY[
    'public.pvp_enqueue(uuid,integer[],integer,text)',
    'public.pvp_queue_peek(uuid)',
    'public.pvp_claim_pairs(integer)',
    'public.pvp_open_direct(jsonb)'
  ] LOOP
    IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = v_fn::regprocedure) THEN
      RAISE EXCEPTION '% must be SECURITY DEFINER with an empty search_path', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role cannot EXECUTE %', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% can EXECUTE %', v_role, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  -- PostgREST opens a read-only transaction for anything less.
  IF (SELECT provolatile FROM pg_proc WHERE oid = 'public.pvp_queue_peek(uuid)'::regprocedure) <> 'v' THEN
    RAISE EXCEPTION 'pvp_queue_peek writes, so it must be VOLATILE';
  END IF;

  -- An empty chair: A closed the page six minutes ago. It is not a reason to
  -- run the minute, the next player to join is not seated opposite it, and it
  -- is cleared away.
  PERFORM public.pvp_enqueue(v_a, v_deck, 1000, 'Gone A');
  UPDATE public.pvp_queue SET seen_at = pg_catalog.now() - INTERVAL '6 minutes' WHERE user_id = v_a;
  IF private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a stool unseen for six minutes made the minute due';
  END IF;
  PERFORM public.pvp_enqueue(v_b, v_deck, 1000, 'Here B');
  IF NOT private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'a stool just taken did not make the minute due';
  END IF;
  v_out := public.pvp_claim_pairs(20);
  IF v_out <> '[]'::jsonb THEN
    RAISE EXCEPTION 'a player was paired with an empty chair: %', v_out;
  END IF;
  IF (SELECT status FROM public.pvp_queue WHERE user_id = v_a) <> 'left'
     OR (SELECT status FROM public.pvp_queue WHERE user_id = v_b) <> 'waiting' THEN
    RAISE EXCEPTION 'the empty chair was not cleared, or the player beside it was';
  END IF;
  IF public.pvp_queue_peek(v_a)->>'status' <> 'left' THEN
    RAISE EXCEPTION 'a player whose stool went was not told: %', public.pvp_queue_peek(v_a);
  END IF;

  -- A stool taken again is a new one, whatever the old row said.
  PERFORM public.pvp_enqueue(v_a, v_deck, 1000, 'Back A');
  IF (SELECT status = 'waiting' AND seen_at >= pg_catalog.now() FROM public.pvp_queue WHERE user_id = v_a) IS NOT TRUE THEN
    RAISE EXCEPTION 'taking a stool again kept the old stamp';
  END IF;

  -- A hidden tab asks about once a minute, and a browser may be late: four
  -- minutes of silence is still somebody sitting there. Both are paired.
  UPDATE public.pvp_queue SET seen_at = pg_catalog.now() - INTERVAL '4 minutes' WHERE user_id IN (v_a, v_b);
  IF NOT private.pvp_timeout_due() THEN
    RAISE EXCEPTION 'two hidden tabs did not make the minute due';
  END IF;
  v_out := public.pvp_claim_pairs(20);
  IF pg_catalog.jsonb_array_length(v_out) <> 1 THEN
    RAISE EXCEPTION 'two hidden tabs were not paired: %', v_out;
  END IF;

  -- A leave that arrives once a rival is sitting down changes nothing, and
  -- neither does one that arrives when the match is on.
  PERFORM public.pvp_leave_queue(v_a);
  IF (SELECT status FROM public.pvp_queue WHERE user_id = v_a) <> 'claimed' THEN
    RAISE EXCEPTION 'a late leave broke a claim';
  END IF;
  v_out := public.pvp_open_match(pg_temp.brawl_body(v_m[1], v_a, v_b, NULL, (v_out->0->>'token')::uuid));
  IF (v_out->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'the claimed pair did not open: %', v_out;
  END IF;
  PERFORM public.pvp_leave_queue(v_a);
  IF (SELECT status FROM public.pvp_matches WHERE id = v_m[1]) <> 'active'
     OR public.pvp_busy(v_a) IS DISTINCT FROM v_m[1]
     OR public.pvp_queue_peek(v_a)->>'status' <> 'active' THEN
    RAISE EXCEPTION 'a late leave touched a match that had started';
  END IF;
  UPDATE public.pvp_matches SET status = 'finished' WHERE id = v_m[1];

  -- Asking is what keeps the stool, and it does not write on every poll.
  DELETE FROM public.pvp_queue;
  PERFORM public.pvp_enqueue(v_a, v_deck, 1000, 'Here A');
  UPDATE public.pvp_queue SET seen_at = pg_catalog.now() - INTERVAL '4 minutes' WHERE user_id = v_a;
  v_out := public.pvp_queue_peek(v_a);
  IF v_out->>'status' <> 'waiting' OR v_out ? 'seen_at' THEN
    RAISE EXCEPTION 'the poll changed its answer: %', v_out;
  END IF;
  IF (SELECT seen_at FROM public.pvp_queue WHERE user_id = v_a) IS DISTINCT FROM pg_catalog.now() THEN
    RAISE EXCEPTION 'a status poll did not refresh the stool';
  END IF;
  v_seen := pg_catalog.now() - INTERVAL '10 seconds';
  UPDATE public.pvp_queue SET seen_at = v_seen WHERE user_id = v_a;
  PERFORM public.pvp_queue_peek(v_a);
  IF (SELECT seen_at FROM public.pvp_queue WHERE user_id = v_a) <> v_seen THEN
    RAISE EXCEPTION 'every poll wrote to the queue';
  END IF;

  -- The due check still reads the index of waiting stools.
  PERFORM set_config('enable_seqscan', 'off', true);
  FOR v_line IN EXECUTE $explain$
    EXPLAIN SELECT EXISTS (
      SELECT 1 FROM public.pvp_queue
      WHERE status = 'waiting' AND seen_at >= pg_catalog.now() - INTERVAL '5 minutes'
    )
  $explain$
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  PERFORM set_config('enable_seqscan', 'on', true);
  IF v_plan NOT LIKE '%pvp_queue_waiting_idx%' THEN
    RAISE EXCEPTION 'the waiting check did not use pvp_queue_waiting_idx: %', v_plan;
  END IF;

  -- An invite. A is still on a stool, and so is the friend who takes A's
  -- invite up. An opening that is refused leaves both where they are.
  PERFORM public.pvp_enqueue(v_c, v_deck, 1000, 'Friend C');
  INSERT INTO public.pvp_invites (code, host_id, deck, rating, display_name, kind, rules, status) VALUES
    ('STOOLINV1', v_a, v_deck, 1000, 'Host A', 'friend', '{}'::jsonb, 'cancelled'),
    ('STOOLINV2', v_a, v_deck, 1000, 'Host A', 'friend', '{}'::jsonb, 'open');
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[2], v_a, v_c, 'STOOLINV1'));
  IF v_out->>'error' IS DISTINCT FROM 'taken'
     OR (SELECT count(*) FROM public.pvp_queue WHERE user_id IN (v_a, v_c) AND status = 'waiting') <> 2 THEN
    RAISE EXCEPTION 'a refused invite cost a player their stool: %', v_out;
  END IF;
  -- C's stool has been claimed for somebody else in the meantime.
  UPDATE public.pvp_queue
  SET status = 'claimed', claim_token = pg_catalog.gen_random_uuid(), claimed_at = pg_catalog.now()
  WHERE user_id = v_c;
  v_out := public.pvp_open_direct(pg_temp.brawl_body(v_m[2], v_a, v_c, 'STOOLINV2'));
  IF v_out IS DISTINCT FROM pg_catalog.jsonb_build_object('ok', true, 'match_id', v_m[2], 'spent', true) THEN
    RAISE EXCEPTION 'the invite did not open: %', v_out;
  END IF;
  IF (SELECT count(*) FROM public.pvp_queue
      WHERE user_id IN (v_a, v_c) AND status = 'left' AND claim_token IS NULL AND claimed_at IS NULL) <> 2 THEN
    RAISE EXCEPTION 'sitting down to an invite left a stool in the queue';
  END IF;
  -- The brawl ends with a stranger waiting. Nobody asked for another match.
  UPDATE public.pvp_matches SET status = 'finished' WHERE id = v_m[2];
  PERFORM public.pvp_enqueue(v_d, v_deck, 1000, 'Stranger D');
  v_out := public.pvp_claim_pairs(20);
  IF v_out <> '[]'::jsonb THEN
    RAISE EXCEPTION 'a brawl with a friend ran on into a rated match with a stranger: %', v_out;
  END IF;

  DELETE FROM public.pvp_matches WHERE id = ANY (v_m);
  DELETE FROM auth.users WHERE id IN (v_a, v_b, v_c, v_d);
  RAISE NOTICE 'stool assertions passed';
END $$;
SQL
} | "${PSQL[@]}"

echo "==> An explicit cancel stands up from a claimed stool, and an invite expires (20270101140000)"
{
  printf '%s\n' "$BRAWL_BODY_FN"
  cat <<'SQL'
DO $$
DECLARE
  v_a    UUID := pg_catalog.gen_random_uuid();
  v_b    UUID := pg_catalog.gen_random_uuid();
  v_out  JSONB;
  v_tok  UUID;
  v_role TEXT;
  v_fn   TEXT;
  v_deck CONSTANT INTEGER[] := ARRAY[1,2,3,4,5,6,7,8,9,10];
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b);
  DELETE FROM public.pvp_queue;

  FOREACH v_fn IN ARRAY ARRAY[
    'public.pvp_give_up_stool(uuid,timestamptz)',
    'public.pvp_open_direct(jsonb)',
    'public.pvp_invite_get(text)',
    'public.pvp_queue_peek(uuid)'
  ] LOOP
    IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid = v_fn::regprocedure) THEN
      RAISE EXCEPTION '% must be SECURITY DEFINER with an empty search_path', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role cannot EXECUTE %', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '% can EXECUTE %', v_role, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT provolatile FROM pg_proc WHERE oid = 'public.pvp_invite_get(text)'::regprocedure) <> 'v' THEN
    RAISE EXCEPTION 'pvp_invite_get closes an expired invite, so it must be VOLATILE';
  END IF;

  -- A closing page still cannot break a claim: pvp_leave_queue is unchanged.
  PERFORM public.pvp_enqueue(v_a, v_deck, 1000, 'Alpha');
  PERFORM public.pvp_enqueue(v_b, v_deck, 1000, 'Bravo');
  v_out := public.pvp_claim_pairs(20);
  IF pg_catalog.jsonb_array_length(v_out) <> 1 THEN
    RAISE EXCEPTION 'the pair was not claimed: %', v_out;
  END IF;
  PERFORM public.pvp_leave_queue(v_a);
  IF (SELECT status FROM public.pvp_queue WHERE user_id = v_a) <> 'claimed' THEN
    RAISE EXCEPTION 'a late leave broke a claim';
  END IF;

  -- The player who asked to cancel is stood up, and the rival keeps their wait.
  v_out := public.pvp_give_up_stool(v_a);
  IF v_out->>'status' <> 'left'
     OR (SELECT status FROM public.pvp_queue WHERE user_id = v_a) <> 'left'
     OR (SELECT status FROM public.pvp_queue WHERE user_id = v_b) <> 'waiting'
     OR (SELECT claim_token FROM public.pvp_queue WHERE user_id = v_b) IS NOT NULL THEN
    RAISE EXCEPTION 'an explicit cancel did not free the claimed pair: % / % / %',
      v_out, public.pvp_queue_peek(v_a), public.pvp_queue_peek(v_b);
  END IF;
  IF (public.pvp_queue_peek(v_b)->>'waiting')::int < 1 THEN
    RAISE EXCEPTION 'the peek did not count the waiting stool: %', public.pvp_queue_peek(v_b);
  END IF;

  -- Once the match is open, cancel returns it and does not finish it.
  DELETE FROM public.pvp_queue;
  PERFORM public.pvp_enqueue(v_a, v_deck, 1000, 'Alpha');
  PERFORM public.pvp_enqueue(v_b, v_deck, 1000, 'Bravo');
  v_out := public.pvp_claim_pairs(20);
  v_tok := (v_out->0->>'token')::uuid;
  v_out := public.pvp_open_match(pg_temp.brawl_body(pg_catalog.gen_random_uuid(), v_a, v_b, NULL, v_tok));
  IF (v_out->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'the claimed pair did not open: %', v_out;
  END IF;
  v_out := public.pvp_give_up_stool(v_a);
  IF v_out->>'status' <> 'active' OR public.pvp_busy(v_a) IS NULL THEN
    RAISE EXCEPTION 'cancel after the match opened did not return the seat: %', v_out;
  END IF;
  UPDATE public.pvp_matches SET status = 'finished' WHERE id = (v_out->>'match_id')::uuid;

  -- An invite older than half an hour is gone.
  INSERT INTO public.pvp_invites (code, host_id, deck, rating, display_name, kind, rules, status, created_at)
  VALUES ('oldinvite1', v_a, v_deck, 1000, 'Host A', 'friend', '{}'::jsonb, 'open', pg_catalog.now() - INTERVAL '31 minutes');
  v_out := public.pvp_invite_get('oldinvite1');
  IF v_out->>'error' <> 'missing'
     OR (SELECT status FROM public.pvp_invites WHERE code = 'oldinvite1') <> 'cancelled' THEN
    RAISE EXCEPTION 'an expired invite was still open: %', v_out;
  END IF;
  INSERT INTO public.pvp_invites (code, host_id, deck, rating, display_name, kind, rules, status)
  VALUES ('newinvite1', v_a, v_deck, 1000, 'Host A', 'friend', '{}'::jsonb, 'open');
  v_out := public.pvp_invite_get('newinvite1');
  IF (v_out->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'a fresh invite was refused: %', v_out;
  END IF;

  DELETE FROM public.pvp_invites WHERE host_id IN (v_a, v_b);
  DELETE FROM public.pvp_queue WHERE user_id IN (v_a, v_b);
  DELETE FROM auth.users WHERE id IN (v_a, v_b);
  RAISE NOTICE 'give-up and invite assertions passed';
END $$;
SQL
} | "${PSQL[@]}"

# PostgREST with yesterday's schema cache still calls the peek as STABLE, in a
# read-only transaction. It has to answer as before and leave the stamp alone.
"${PSQL[@]}" <<SQL
INSERT INTO auth.users (id) VALUES ('$BR_A'), ('$BR_B') ON CONFLICT DO NOTHING;
DELETE FROM public.pvp_queue;
INSERT INTO public.pvp_queue (user_id, deck, rating, display_name, seen_at)
VALUES ('$BR_A', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host A', now() - INTERVAL '1 minute');
SQL
READ_ONLY_PEEK=$("${PSQL[@]}" -tA -c "BEGIN READ ONLY; SELECT public.pvp_queue_peek('$BR_A')->>'status'; COMMIT;")
if [ "$READ_ONLY_PEEK" != "waiting" ]; then
  echo "    FAIL the peek in a read-only transaction answered: $READ_ONLY_PEEK" >&2
  exit 1
fi

# A join sent while an invite is seating the same player. It waits, and finds
# the match, instead of leaving a stool behind under it.
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'stool-invite-holder';
$BRAWL_BODY_FN
BEGIN;
SELECT public.pvp_open_direct(pg_temp.brawl_body('$BR_M1', '$BR_A', '$BR_B', NULL));
SELECT pg_sleep(4);
COMMIT;
SQL
STOOL_HOLDER=$!
wait_for_holder stool-invite-holder || { wait "$STOOL_HOLDER" || true; exit 1; }
STOOL_RACE=$(timed_psql "SELECT public.pvp_enqueue('$BR_A', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host A')->>'status';")
wait "$STOOL_HOLDER"
STOOL_WAIT=${STOOL_RACE%%|*}
STOOL_STATE=$("${PSQL[@]}" -tA -c "SELECT status FROM public.pvp_queue WHERE user_id = '$BR_A';")
if [ "${STOOL_RACE#*|}" != "active" ] || [ "$STOOL_STATE" != "left" ] \
   || ! awk -v t="$STOOL_WAIT" 'BEGIN { exit !(t >= 1.5) }'; then
  echo "    FAIL a join during an invite's opening: answer=${STOOL_RACE#*|} waited=${STOOL_WAIT}s stool=$STOOL_STATE" >&2
  exit 1
fi
"${PSQL[@]}" <<SQL
DELETE FROM public.pvp_matches WHERE id = '$BR_M1';
DELETE FROM auth.users WHERE id IN ('$BR_A', '$BR_B');
SQL
echo "    ok   a join sent during an invite's opening waited and found the match"

# A cancel that looked while the stool was waiting, and locked it after a claim.
# It has to stand the claimed stool up, not answer left and leave the claim.
"${PSQL[@]}" <<SQL
INSERT INTO auth.users (id) VALUES ('$BR_A'), ('$BR_B') ON CONFLICT DO NOTHING;
DELETE FROM public.pvp_queue;
INSERT INTO public.pvp_queue (user_id, deck, rating, display_name, status, seen_at)
VALUES
  ('$BR_A', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host A', 'waiting', now()),
  ('$BR_B', ARRAY[1,2,3,4,5,6,7,8,9,10], 1000, 'Host B', 'waiting', now());
SQL
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'stool-claim-holder';
BEGIN;
SELECT 1 FROM public.pvp_queue WHERE user_id = '$BR_A' FOR UPDATE;
SELECT pg_sleep(4);
UPDATE public.pvp_queue
SET status = 'claimed', claim_token = 'b7b70000-0000-4000-8000-0000000000c1', claimed_at = now()
WHERE user_id IN ('$BR_A', '$BR_B');
COMMIT;
SQL
CLAIM_HOLDER=$!
wait_for_holder stool-claim-holder || { wait "$CLAIM_HOLDER" || true; exit 1; }
CLAIM_RACE=$(timed_psql "SELECT public.pvp_give_up_stool('$BR_A')->>'status';")
wait "$CLAIM_HOLDER"
CLAIM_A=$("${PSQL[@]}" -tA -c "SELECT status FROM public.pvp_queue WHERE user_id = '$BR_A';")
CLAIM_B=$("${PSQL[@]}" -tA -c "SELECT status FROM public.pvp_queue WHERE user_id = '$BR_B';")
if [ "${CLAIM_RACE#*|}" != "left" ] || [ "$CLAIM_A" != "left" ] || [ "$CLAIM_B" != "waiting" ]; then
  echo "    FAIL a cancel that met a claim answered ${CLAIM_RACE#*|} and left stools $CLAIM_A / $CLAIM_B" >&2
  exit 1
fi
"${PSQL[@]}" <<SQL
DELETE FROM public.pvp_queue WHERE user_id IN ('$BR_A', '$BR_B');
DELETE FROM auth.users WHERE id IN ('$BR_A', '$BR_B');
SQL
echo "    ok   a cancel that locked a newly claimed stool stood it up"

echo "==> House Specials and throw-downs pay from the server, once"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  v_b UUID := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  v_board JSONB;
  v_claim JSONB;
  v_again JSONB;
  v_post JSONB;
  v_sit JSONB;
  v_sit2 JSONB;
  v_coins INTEGER;
  v_id TEXT;
  v_denied BOOLEAN := false;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a), (v_b) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, coins) VALUES (v_a, 0), (v_b, 0)
    ON CONFLICT (user_id) DO UPDATE SET coins = 0;

  -- Client roles cannot read the new tables.
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM 1 FROM public.house_special_claims;
    RESET ROLE;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
    RESET ROLE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated can read house_special_claims';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);

  INSERT INTO public.reward_tickets (user_id, kind, redeemed_at, won, counted, proof_hash, deal)
  VALUES
    (v_a, 'house', pg_catalog.now(), true, true, 'aa', '{"modifier":"last-call"}'::jsonb),
    (v_a, 'house', pg_catalog.now(), true, true, 'bb', '{"modifier":null}'::jsonb),
    (v_a, 'house', pg_catalog.now(), false, true, 'cc', '{}'::jsonb),
    (v_a, 'ladder', pg_catalog.now(), true, false, 'dd', '{}'::jsonb),
    (v_a, 'practice', pg_catalog.now(), true, true, 'ee', '{}'::jsonb);

  v_board := public.house_specials_board();
  IF COALESCE(v_board->>'ok', '') <> 'true' OR jsonb_array_length(v_board->'rows') <> 3 THEN
    RAISE EXCEPTION 'board: %', v_board;
  END IF;

  -- A special that is not on this week's board cannot be claimed.
  v_claim := public.claim_house_special('not-a-job');
  IF COALESCE(v_claim->>'ok', '') <> 'false' THEN
    RAISE EXCEPTION 'unknown special paid: %', v_claim;
  END IF;

  -- Claim the first ready row, if the week's pick includes one this seed meets.
  SELECT r->>'id' INTO v_id
  FROM jsonb_array_elements(v_board->'rows') r
  WHERE (r->>'progress')::int >= (r->>'target')::int
  LIMIT 1;
  IF v_id IS NOT NULL THEN
    v_claim := public.claim_house_special(v_id);
    IF COALESCE(v_claim->>'ok', '') <> 'true' OR COALESCE((v_claim->>'replay')::boolean, true) THEN
      RAISE EXCEPTION 'first claim: %', v_claim;
    END IF;
    SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
    IF v_coins <> (v_claim->>'coins')::int THEN
      RAISE EXCEPTION 'claim did not credit players.coins (% vs %)', v_coins, v_claim->>'coins';
    END IF;
    v_again := public.claim_house_special(v_id);
    IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'second claim paid again: %', v_again;
    END IF;
    SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
    IF v_coins <> (v_claim->>'coins')::int THEN
      RAISE EXCEPTION 'replay changed the purse';
    END IF;
  END IF;

  IF public.throw_deck_ok(ARRAY[1,2,3,4,5,6,7,8,9,28]) THEN
    RAISE EXCEPTION 'a hole in the catalog was accepted';
  END IF;
  v_post := public.post_throw_down(ARRAY[1,2,3,4,5,6,7,8,9,10]);
  IF COALESCE(v_post->>'ok', '') <> 'true' THEN
    RAISE EXCEPTION 'post: %', v_post;
  END IF;
  v_sit := public.sit_throw_down(v_post->>'code');
  IF COALESCE(v_sit->>'reason', '') <> 'self' THEN
    RAISE EXCEPTION 'host sat own dare: %', v_sit;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_b::text, 'role', 'authenticated')::text, true);
  v_sit := public.sit_throw_down(v_post->>'code');
  IF COALESCE(v_sit->>'ok', '') <> 'true' OR (v_sit->>'coins')::int <> 40 THEN
    RAISE EXCEPTION 'sit: %', v_sit;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_b;
  IF v_coins <> 40 THEN
    RAISE EXCEPTION 'sitter purse %', v_coins;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  -- Host may already hold a special's coins; the sit adds 25 once.
  v_sit2 := public.sit_throw_down(v_post->>'code');
  IF COALESCE((v_sit2->>'replay')::boolean, false) IS NOT TRUE OR (v_sit2->>'coins')::int <> 0 THEN
    RAISE EXCEPTION 'sit replay: %', v_sit2;
  END IF;
  IF COALESCE((v_sit2->>'sit_coins')::int, 0) <> 40 THEN
    RAISE EXCEPTION 'sit replay hid the original coins: %', v_sit2;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_b;
  IF v_coins <> 40 THEN
    RAISE EXCEPTION 'sit replay paid again';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  v_claim := public.collect_throw_host_pay();
  IF COALESCE(v_claim->>'ok', '') <> 'true' OR (v_claim->>'coins')::int <> 25 THEN
    RAISE EXCEPTION 'host collect: %', v_claim;
  END IF;
  v_again := public.collect_throw_host_pay();
  IF (v_again->>'coins')::int <> 25 THEN
    RAISE EXCEPTION 'host collect hid unpaid coins: %', v_again;
  END IF;
  v_again := public.ack_throw_host_pay(ARRAY(SELECT jsonb_array_elements_text(v_claim->'sits')));
  IF COALESCE(v_again->>'ok', '') <> 'true' OR (v_again->>'acked')::int <> 1 THEN
    RAISE EXCEPTION 'host ack: %', v_again;
  END IF;
  v_again := public.collect_throw_host_pay();
  IF (v_again->>'coins')::int <> 0 THEN
    RAISE EXCEPTION 'host collect paid again: %', v_again;
  END IF;

  DELETE FROM public.throw_sits WHERE user_id IN (v_a, v_b);
  DELETE FROM public.throw_downs WHERE user_id IN (v_a, v_b);
  DELETE FROM public.house_special_claims WHERE user_id IN (v_a, v_b);
  DELETE FROM public.reward_tickets WHERE user_id IN (v_a, v_b);
  DELETE FROM public.players WHERE user_id IN (v_a, v_b);
  DELETE FROM auth.users WHERE id IN (v_a, v_b);
END $$;
SQL
echo "    ok   specials and throw-downs pay once and stay off the client roles"

echo "==> Asserting the January 2027 security audit hardening"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_uid UUID := 'a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a7a7';
  v_row JSONB;
  v_i INTEGER;
  v_denied BOOLEAN;
BEGIN
  IF has_table_privilege('anon', 'public.players', 'SELECT')
     OR has_table_privilege('anon', 'public.purchases', 'SELECT')
     OR has_table_privilege('anon', 'public.user_gems', 'SELECT') THEN
    RAISE EXCEPTION 'anon still holds SELECT on a money or profile table';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.players', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.purchases', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.user_gems', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated lost own-row SELECT on a money or profile table';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'player_saves'
       AND policyname IN ('player_saves_insert_own', 'player_saves_update_own', 'player_saves_delete_own')
  ) THEN
    RAISE EXCEPTION 'player_saves still has a client write policy';
  END IF;
  IF has_table_privilege('authenticated', 'public.player_saves', 'INSERT')
     OR has_table_privilege('authenticated', 'public.player_saves', 'UPDATE')
     OR has_table_privilege('anon', 'public.player_saves', 'SELECT') THEN
    RAISE EXCEPTION 'player_saves grants drifted';
  END IF;
  INSERT INTO auth.users (id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  IF NOT public.pvp_rate(v_uid, 'pvp_invite_read') THEN
    RAISE EXCEPTION 'pvp_rate does not know invite lookups';
  END IF;
  IF public.pvp_rate(v_uid, 'pvp_invite_scan') THEN
    RAISE EXCEPTION 'pvp_rate accepted an unknown invite action';
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  FOR v_i IN 1..30 LOOP
    -- The minute pace is 30; clear it so this loop measures the day cap.
    RESET ROLE;
    DELETE FROM public.rate_limits WHERE user_id = v_uid AND action_type = 'pack_open';
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_row := public.settle_pack_open('audit-cap-' || v_i, 'regular');
    IF jsonb_array_length(v_row->'card_ids') <> 5 THEN
      RAISE EXCEPTION 'audit pack % rolled %', v_i, v_row;
    END IF;
  END LOOP;
  -- A replay of a nonce already rolled still answers after the window is full.
  v_row := public.settle_pack_open('audit-cap-1', 'regular');
  IF (v_row->>'replay')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'a full window refused a replay: %', v_row;
  END IF;
  RESET ROLE;
  DELETE FROM public.rate_limits WHERE user_id = v_uid AND action_type = 'pack_open';
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_denied := FALSE;
  BEGIN
    PERFORM public.settle_pack_open('audit-cap-31', 'regular');
  EXCEPTION WHEN SQLSTATE 'PT429' THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'the 31st pack in a rolling day was rolled';
  END IF;
  RESET ROLE;

  INSERT INTO public.convenience_unlocks (user_id, instant_open)
  VALUES (v_uid, TRUE)
  ON CONFLICT (user_id) DO UPDATE SET instant_open = TRUE;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_row := public.settle_pack_open('audit-cap-instant', 'regular');
  RESET ROLE;
  IF jsonb_array_length(v_row->'card_ids') <> 5 THEN
    RAISE EXCEPTION 'Instant Open did not lift the rolling pack cap: %', v_row;
  END IF;

  DELETE FROM auth.users WHERE id = v_uid;
  RAISE NOTICE 'security audit hardening assertions passed';
END $$;
SQL

echo "==> Asserting dare, slip and replay lookups are paced"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_uid UUID := 'b8b8b8b8-b8b8-48b8-88b8-b8b8b8b8b8b8';
  v_i INTEGER;
  v_out JSONB;
BEGIN
  IF has_function_privilege('anon', 'public.lookup_allowed(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.lookup_allowed(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'lookup_allowed is callable by a client';
  END IF;
  IF pg_get_functiondef('public.challenge_preview(text)'::regprocedure) NOT LIKE '%lookup_allowed%'
     OR pg_get_functiondef('public.slip_preview(uuid)'::regprocedure) NOT LIKE '%lookup_allowed%'
     OR pg_get_functiondef('public.replay_slip(uuid)'::regprocedure) NOT LIKE '%lookup_allowed%'
     OR pg_get_functiondef('public.replay_open(uuid,text)'::regprocedure) NOT LIKE '%lookup_allowed%' THEN
    RAISE EXCEPTION 'a public code lookup is not paced';
  END IF;

  -- No request headers: the migration check itself, and it must still look up.
  PERFORM set_config('request.headers', '', true);
  IF NOT public.lookup_allowed('lookup_dare') THEN
    RAISE EXCEPTION 'a lookup with no request headers was refused';
  END IF;
  IF public.lookup_allowed('lookup_scan') THEN
    RAISE EXCEPTION 'lookup_allowed accepted an unknown action';
  END IF;

  DELETE FROM public.rate_limits WHERE action_type LIKE 'lookup_%';
  PERFORM set_config('request.headers', '{"cf-connecting-ip":"203.0.113.40"}', true);
  FOR v_i IN 1..600 LOOP
    IF NOT public.lookup_allowed('lookup_dare') THEN
      RAISE EXCEPTION 'anon dare lookup % was refused early', v_i;
    END IF;
  END LOOP;
  IF public.lookup_allowed('lookup_dare') THEN
    RAISE EXCEPTION 'the 601st anon dare lookup was allowed';
  END IF;
  BEGIN
    PERFORM public.challenge_preview('aaaaaaaaaa');
    RAISE EXCEPTION 'a paced dare preview still answered';
  EXCEPTION
    WHEN SQLSTATE 'PT429' THEN NULL;
  END;

  PERFORM set_config('request.headers', '{"cf-connecting-ip":"203.0.113.41"}', true);
  IF NOT public.lookup_allowed('lookup_dare') THEN
    RAISE EXCEPTION 'another address inherited a full lookup bucket';
  END IF;

  PERFORM set_config('request.headers', '{"cf-connecting-ip":"203.0.113.42"}', true);
  FOR v_i IN 1..600 LOOP
    IF NOT public.lookup_allowed('lookup_replay') THEN
      RAISE EXCEPTION 'anon replay lookup % was refused early', v_i;
    END IF;
  END LOOP;
  v_out := public.replay_open(NULL, 'abcdefghijkl');
  IF v_out->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'a paced replay open answered %', v_out;
  END IF;
  FOR v_i IN 1..600 LOOP
    IF NOT public.lookup_allowed('lookup_tape') THEN
      RAISE EXCEPTION 'anon tape lookup % was refused early', v_i;
    END IF;
  END LOOP;
  v_out := public.replay_slip('cccccccc-cccc-4ccc-8ccc-ccccccccccc1');
  IF v_out->>'error' IS DISTINCT FROM 'slow' THEN
    RAISE EXCEPTION 'a paced replay slip answered %', v_out;
  END IF;

  INSERT INTO auth.users (id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  PERFORM set_config('request.headers', '{"cf-connecting-ip":"203.0.113.43"}', true);
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  FOR v_i IN 1..30 LOOP
    IF NOT public.lookup_allowed('lookup_slip') THEN
      RAISE EXCEPTION 'signed-in slip lookup % was refused early', v_i;
    END IF;
  END LOOP;
  IF public.lookup_allowed('lookup_slip') THEN
    RAISE EXCEPTION 'the 31st signed-in slip lookup was allowed';
  END IF;
  BEGIN
    PERFORM public.slip_preview('cccccccc-cccc-4ccc-8ccc-ccccccccccc1');
    RAISE EXCEPTION 'a paced slip preview still answered';
  EXCEPTION
    WHEN SQLSTATE 'PT429' THEN NULL;
  END;

  IF has_function_privilege('anon', 'public.lookup_visitor(text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.lookup_visitor(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.replay_open_as(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.replay_open_as(uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a visitor lookup or a service open is callable by a client';
  END IF;
  IF NOT public.lookup_visitor('203.0.113.90', 'lookup_dare') THEN
    RAISE EXCEPTION 'a visitor lookup was refused on the first ask';
  END IF;

  DELETE FROM public.rate_limits WHERE user_id = v_uid OR action_type LIKE 'lookup_%';
  DELETE FROM auth.users WHERE id = v_uid;
  RAISE NOTICE 'lookup pace assertions passed';
END $$;
SQL

echo "==> Reward claims pay once, refuse a forgery, and serialize"
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa91';
  v_claim JSONB;
  v_again JSONB;
  v_coins INTEGER;
  v_id TEXT;
  v_denied BOOLEAN := false;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_a) ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, coins, total_wins, total_battles)
  VALUES (v_a, 10, 0, 0)
  ON CONFLICT (user_id) DO UPDATE SET coins = 10, total_wins = 0;

  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM 1 FROM public.reward_claims;
    RESET ROLE;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
    RESET ROLE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated can read reward_claims';
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);

  IF (SELECT array_agg(id) FROM public.challenge_dealt('daily', '2027-01-01'))
       IS DISTINCT FROM ARRAY['d6','d12','d7','d9'] THEN
    RAISE EXCEPTION 'the daily deal does not match the client shuffle';
  END IF;

  SELECT d.id INTO v_id
  FROM public.challenge_dealt('daily', pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')) d
  JOIN public.challenge_pool_row(d.id) p ON p.id = d.id
  WHERE p.stat = 'dailyWins'
  LIMIT 1;
  IF v_id IS NULL THEN
    SELECT d.id INTO v_id
    FROM public.challenge_dealt('daily', pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')) d
    LIMIT 1;
  END IF;

  v_claim := public.claim_challenge(v_id);
  IF COALESCE(v_claim->>'reason', '') <> 'short' THEN
    RAISE EXCEPTION 'a challenge with no fight paid: %', v_claim;
  END IF;

  INSERT INTO public.reward_tickets (user_id, kind, redeemed_at, won, counted, proof_hash, deal, damage, cards_played, coins, xp)
  SELECT v_a, 'house', pg_catalog.now(), true, true, 'c' || g::text, '{"opponent_ids":[1]}'::jsonb, 40, 8, 30, 50
  FROM pg_catalog.generate_series(1, 8) AS g;
  UPDATE public.players SET total_wins = 8, total_battles = 8, coins = 10 WHERE user_id = v_a;
  v_claim := public.claim_challenge(v_id);
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'an earned dealt challenge did not pay: %', v_claim;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;

  v_again := public.claim_challenge(v_id);
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a second claim was not a replay: %', v_again;
  END IF;
  IF (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a replay paid again';
  END IF;

  INSERT INTO public.player_saves (user_id, save, rev)
  VALUES (v_a, '{"completedAchievements":["first_win"],"claimedSets":["common"]}'::jsonb, 1)
  ON CONFLICT (user_id) DO UPDATE SET save = EXCLUDED.save;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.settle_achievements();
  IF (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a locally claimed achievement paid again, receipt %', v_claim;
  END IF;

  IF has_function_privilege('anon', 'public.claim_challenge(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.claim_challenge(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.reward_pay(uuid,integer,integer,integer,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'reward claim grants are wrong';
  END IF;

  -- A pool id that is not on today's board is refused even after a win.
  SELECT p.id INTO v_id
  FROM public.challenge_pool_row(NULL) p
  WHERE p.period = 'daily'
    AND NOT EXISTS (
      SELECT 1 FROM public.challenge_dealt('daily', pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')) d
      WHERE d.id = p.id
    )
  LIMIT 1;
  v_claim := public.claim_challenge(v_id);
  IF COALESCE(v_claim->>'reason', '') <> 'missing' THEN
    RAISE EXCEPTION 'an undealt challenge paid: %', v_claim;
  END IF;

  -- Two claims of one key, the second a replay, and a legendary pack lands
  -- on the receipt once.
  INSERT INTO public.reward_claims (user_id, claim_key, legendary)
  VALUES (v_a, 'ch:test:w3', 1)
  ON CONFLICT DO NOTHING;
  v_claim := public.reward_take(v_a, 'ch:once:w9', 0, 0, 0, 0, 1, 0, NULL, NULL);
  v_again := public.reward_take(v_a, 'ch:once:w9', 0, 0, 0, 0, 1, 0, NULL, NULL);
  IF COALESCE((v_claim->>'legendary')::integer, 0) <> 1
     OR COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a legendary pack claim did not pay once: % %', v_claim, v_again;
  END IF;
  IF COALESCE((SELECT legendary_bank FROM public.economy_wallet WHERE user_id = v_a), 0) < 1 THEN
    RAISE EXCEPTION 'a legendary pack was not banked';
  END IF;
  SELECT d.id INTO v_id
  FROM public.challenge_visible(v_a, 'daily') d
  WHERE EXISTS (
    SELECT 1 FROM public.reward_claims c
    WHERE c.user_id = v_a
      AND c.claim_key = 'ch:' || pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD') || ':' || d.id
  )
  LIMIT 1;
  IF v_id IS NOT NULL THEN
    v_claim := public.reroll_challenge('daily', v_id);
    IF COALESCE(v_claim->>'reason', '') <> 'claimed' THEN
      RAISE EXCEPTION 'a claimed quest rerolled: %', v_claim;
    END IF;
  END IF;

  DELETE FROM public.reward_claims WHERE user_id = v_a;
  DELETE FROM public.reward_tickets WHERE user_id = v_a;
  DELETE FROM public.player_saves WHERE user_id = v_a;
  DELETE FROM public.players WHERE user_id = v_a;
  DELETE FROM auth.users WHERE id = v_a;
  RAISE NOTICE 'reward claim assertions passed';
END $$;
SQL

echo "==> Every reward claim pays once, refuses a forgery, and serializes"
# The scratch auth.users table has no created_at. Live Supabase does, and
# claim_catch_up reads it. Add the column here so the scratch replay can
# call that function the same way the project does.
"${PSQL[@]}" >/dev/null <<'SQL'
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now();
SQL

"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_a UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa92';
  v_claim JSONB;
  v_again JSONB;
  v_coins INTEGER;
  v_packs INTEGER;
  v_card TEXT;
BEGIN
  DELETE FROM public.reward_claims WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.reward_progress WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.reward_tickets WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.pack_owned WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.pack_receipts WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.timed_coin_grants WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.player_saves WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.economy_wallet WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  DELETE FROM public.rate_limits WHERE user_id IN (v_a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93');
  INSERT INTO auth.users (id, created_at) VALUES (v_a, pg_catalog.now())
  ON CONFLICT (id) DO UPDATE SET created_at = EXCLUDED.created_at;
  INSERT INTO public.players (user_id, coins, total_wins, total_battles, battle_xp)
  VALUES (v_a, 10, 0, 0, 0)
  ON CONFLICT (user_id) DO UPDATE SET coins = 10, total_wins = 0, total_battles = 0, battle_xp = 0;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);

  -- Battle Pass. Tier 1 free needs no season XP and pays 100. A missing
  -- tier and a premium tier with no pass are refused. A second claim is a replay.
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_battle_pass(99, 'free');
  IF COALESCE(v_claim->>'reason', '') <> 'missing'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a missing pass tier paid: %', v_claim;
  END IF;
  v_claim := public.claim_battle_pass(1, 'premium');
  IF COALESCE(v_claim->>'reason', '') <> 'needs-premium'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a premium tier paid without the pass: %', v_claim;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_battle_pass(1, 'free');
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 100 THEN
    RAISE EXCEPTION 'the free tier 1 pass did not pay: %', v_claim;
  END IF;
  v_again := public.claim_battle_pass(1, 'free');
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a second pass claim was not a replay: %', v_again;
  END IF;
  IF (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 100 THEN
    RAISE EXCEPTION 'a pass replay paid again';
  END IF;

  -- Achievements. No win pays nothing. One win pays first_win once.
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.settle_achievements();
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(v_claim->'paid', '[]'::jsonb)) p
    WHERE p->>'id' = 'first_win' AND COALESCE((p->>'replay')::boolean, false) IS NOT TRUE
  ) OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins
     OR EXISTS (SELECT 1 FROM public.reward_claims WHERE user_id = v_a AND claim_key = 'ach:first_win') THEN
    RAISE EXCEPTION 'first_win paid with no win: %', v_claim;
  END IF;
  UPDATE public.players SET total_wins = 1, total_battles = 1 WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.settle_achievements();
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(v_claim->'paid', '[]'::jsonb)) p
    WHERE p->>'id' = 'first_win' AND COALESCE((p->>'coins')::integer, 0) > 0
  ) THEN
    RAISE EXCEPTION 'an earned first win did not pay: %', v_claim;
  END IF;
  SELECT coins INTO v_packs FROM public.players WHERE user_id = v_a;
  v_again := public.settle_achievements();
  IF (SELECT coins FROM public.players WHERE user_id = v_a) <> v_packs THEN
    RAISE EXCEPTION 'a second achievement settle paid again: %', v_again;
  END IF;
  -- The first answer may never have reached the page. The replay still has
  -- to name the claim, or the save never takes the coins.
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(v_again->'paid', '[]'::jsonb)) p
    WHERE p->>'id' = 'first_win'
      AND COALESCE((p->>'replay')::boolean, false) IS TRUE
      AND COALESCE((p->>'coins')::integer, 0) > 0
  ) THEN
    RAISE EXCEPTION 'a settled achievement was missing from the replay: %', v_again;
  END IF;
  IF v_packs <= v_coins THEN
    RAISE EXCEPTION 'the first win achievement did not move coins';
  END IF;

  -- Level reward and plaque. Level 1 is short. Level 2 pays mark 2 once.
  -- Level 7 pays plaque_10 once.
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_level_reward(2);
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a level reward paid below its level: %', v_claim;
  END IF;
  v_claim := public.claim_plaque('plaque_10');
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a plaque paid below its level: %', v_claim;
  END IF;
  v_claim := public.claim_level_reward(99);
  IF COALESCE(v_claim->>'reason', '') <> 'missing' THEN
    RAISE EXCEPTION 'a missing level mark paid: %', v_claim;
  END IF;
  UPDATE public.players SET battle_xp = 100 WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_level_reward(2);
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 40 THEN
    RAISE EXCEPTION 'level mark 2 did not pay: %', v_claim;
  END IF;
  v_again := public.claim_level_reward(2);
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 40 THEN
    RAISE EXCEPTION 'a level reward replay paid again: %', v_again;
  END IF;
  UPDATE public.players SET battle_xp = 2077 WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_plaque('plaque_10');
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 200 THEN
    RAISE EXCEPTION 'plaque_10 did not pay: %', v_claim;
  END IF;
  v_again := public.claim_plaque('plaque_10');
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 200 THEN
    RAISE EXCEPTION 'a plaque replay paid again: %', v_again;
  END IF;

  -- Collection and star sets. An incomplete common set is short. Owning
  -- every common in the pool pays each set once.
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_collection_set('common');
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'an incomplete collection set paid: %', v_claim;
  END IF;
  v_claim := public.claim_star_set('common');
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'an incomplete star set paid: %', v_claim;
  END IF;
  v_claim := public.claim_collection_set('mythic');
  IF COALESCE(v_claim->>'reason', '') <> 'missing' THEN
    RAISE EXCEPTION 'a missing collection set paid: %', v_claim;
  END IF;
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_a, c.id FROM public.pack_catalog c
  WHERE c.rarity = 'common' AND public.pack_card_in_pool(c.id)
  ON CONFLICT DO NOTHING;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_collection_set('common');
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 250 THEN
    RAISE EXCEPTION 'the common collection set did not pay: %', v_claim;
  END IF;
  v_again := public.claim_collection_set('common');
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 250 THEN
    RAISE EXCEPTION 'a collection set replay paid again: %', v_again;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_star_set('common');
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 300 THEN
    RAISE EXCEPTION 'the common star set did not pay: %', v_claim;
  END IF;
  v_again := public.claim_star_set('common');
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 300
     OR COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) < 1 THEN
    RAISE EXCEPTION 'a star set replay paid again: %', v_again;
  END IF;
  SELECT COALESCE(pack_bank, 0) INTO v_packs FROM public.economy_wallet WHERE user_id = v_a;
  v_again := public.claim_star_set('common');
  IF COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) <> v_packs THEN
    RAISE EXCEPTION 'a star set replay banked another pack: %', v_again;
  END IF;

  -- Story. The first chapter is short until the account has the fights
  -- and the cards. The next chapter stays locked until the first is claimed.
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  v_claim := public.claim_story('story_lock_in');
  IF COALESCE(v_claim->>'reason', '') <> 'locked' THEN
    RAISE EXCEPTION 'a later chapter paid before the one before it: %', v_claim;
  END IF;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_story('story_first_round');
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'the first chapter paid with no fights: %', v_claim;
  END IF;
  INSERT INTO public.reward_tickets (user_id, kind, redeemed_at, won, counted, proof_hash, deal, damage, cards_played)
  SELECT v_a, 'house', pg_catalog.now(), g = 1, true, 'story' || g::text, '{}'::jsonb, 10, 2
  FROM pg_catalog.generate_series(1, 3) AS g;
  UPDATE public.players SET total_wins = 1, total_battles = 3 WHERE user_id = v_a;
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_a, c.id FROM public.pack_catalog c
  WHERE c.id <> ALL (ARRAY['1','2','3','4','5','6','30','31','40','41','42'])
    AND public.pack_card_in_pool(c.id)
  ORDER BY c.id
  LIMIT 4
  ON CONFLICT DO NOTHING;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_story('story_first_round');
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 150 THEN
    RAISE EXCEPTION 'the first chapter did not pay: %', v_claim;
  END IF;
  v_again := public.claim_story('story_first_round');
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 150 THEN
    RAISE EXCEPTION 'a story replay paid again: %', v_again;
  END IF;

  -- Bar crawl, catch-up, season quest, nightly milestone, daily extras.
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_bar_crawl();
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a crawl paid with too little play: %', v_claim;
  END IF;
  INSERT INTO public.reward_tickets (user_id, kind, redeemed_at, won, counted, proof_hash, deal, damage, cards_played)
  VALUES (v_a, 'house', pg_catalog.now(), true, true, 'crawl1', '{}'::jsonb, 40, 8);
  UPDATE public.players SET total_battles = 3, total_wins = GREATEST(total_wins, 1) WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_bar_crawl();
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 250 THEN
    RAISE EXCEPTION 'an earned crawl did not pay: %', v_claim;
  END IF;
  SELECT COALESCE(pack_bank, 0) INTO v_packs FROM public.economy_wallet WHERE user_id = v_a;
  v_again := public.claim_bar_crawl();
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 250
     OR COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) <> v_packs THEN
    RAISE EXCEPTION 'a crawl replay paid again: %', v_again;
  END IF;

  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_catch_up();
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'catch-up paid a new account: %', v_claim;
  END IF;
  UPDATE auth.users SET created_at = pg_catalog.now() - INTERVAL '10 days' WHERE id = v_a;
  UPDATE public.players SET battle_xp = 0 WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_catch_up();
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 150
     OR COALESCE((v_claim->>'packs')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'an earned catch-up did not pay: %', v_claim;
  END IF;
  SELECT COALESCE(pack_bank, 0) INTO v_packs FROM public.economy_wallet WHERE user_id = v_a;
  v_again := public.claim_catch_up();
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 150
     OR COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) <> v_packs THEN
    RAISE EXCEPTION 'a catch-up replay paid again: %', v_again;
  END IF;

  DELETE FROM public.rate_limits WHERE user_id = v_a;
  v_claim := public.claim_season_quest('not-a-quest');
  IF COALESCE(v_claim->>'reason', '') <> 'missing' THEN
    RAISE EXCEPTION 'a missing season quest paid: %', v_claim;
  END IF;
  -- A second account with no season fight cannot take the stay quest.
  INSERT INTO auth.users (id) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.players (user_id, coins) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93', 10)
  ON CONFLICT (user_id) DO UPDATE SET coins = 10;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa93', 'role', 'authenticated')::text, true);
  v_claim := public.claim_season_quest('nl-stay');
  IF COALESCE(v_claim->>'reason', '') <> 'short' THEN
    RAISE EXCEPTION 'a season quest paid with no season fight: %', v_claim;
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_a::text, 'role', 'authenticated')::text, true);
  -- The payout has to be checked even when the real season is shut.
  UPDATE public.card_seasons
     SET starts_at = pg_catalog.now() - INTERVAL '1 day',
         ends_at = pg_catalog.now() + INTERVAL '1 day'
   WHERE id = 'naughty-list';
  IF TRUE THEN
    SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
    v_claim := public.claim_season_quest('nl-stay');
    IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
       OR COALESCE((v_claim->>'coins')::integer, 0) <> 80 THEN
      RAISE EXCEPTION 'an earned season stay quest did not pay: %', v_claim;
    END IF;
    v_again := public.claim_season_quest('nl-stay');
    IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
       OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 80 THEN
      RAISE EXCEPTION 'a season quest replay paid again: %', v_again;
    END IF;
    INSERT INTO public.pack_receipts (user_id, nonce, coins, opened_at)
    VALUES (v_a, 'season-pack', 0, pg_catalog.now());
    v_claim := public.claim_season_quest('nl-pack');
    IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
       OR COALESCE((v_claim->>'packs')::integer, 0) <> 1 THEN
      RAISE EXCEPTION 'an earned season pack quest did not pay: %', v_claim;
    END IF;
    SELECT COALESCE(pack_bank, 0) INTO v_packs FROM public.economy_wallet WHERE user_id = v_a;
    v_again := public.claim_season_quest('nl-pack');
    IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
       OR COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) <> v_packs THEN
      RAISE EXCEPTION 'a season pack quest replay paid again: %', v_again;
    END IF;
    SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
    v_claim := public.claim_season_quest('nl-cards');
    IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
       OR COALESCE((v_claim->>'coins')::integer, 0) <> 120 THEN
      RAISE EXCEPTION 'an earned season cards quest did not pay: %', v_claim;
    END IF;
    v_again := public.claim_season_quest('nl-cards');
    IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
       OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 120 THEN
      RAISE EXCEPTION 'a season cards quest replay paid again: %', v_again;
    END IF;
  END IF;
  UPDATE public.card_seasons
     SET starts_at = TIMESTAMPTZ '2026-11-30 14:00:00+00',
         ends_at = TIMESTAMPTZ '2027-01-06 14:00:00+00'
   WHERE id = 'naughty-list';

  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT COALESCE(pack_bank, 0) INTO v_packs FROM public.economy_wallet WHERE user_id = v_a;
  v_claim := public.claim_nightly_milestone();
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) <> v_packs THEN
    RAISE EXCEPTION 'a nightly milestone paid with no streak: %', v_claim;
  END IF;
  INSERT INTO public.reward_tickets (user_id, kind, redeemed_at, won, counted, proof_hash, deal)
  VALUES
    (v_a, 'house', pg_catalog.now() - INTERVAL '2 days', true, true, 'night2', '{"nightly":"d2"}'::jsonb),
    (v_a, 'house', pg_catalog.now() - INTERVAL '1 day', true, true, 'night1', '{"nightly":"d1"}'::jsonb),
    (v_a, 'house', pg_catalog.now(), true, true, 'night0', '{"nightly":"d0"}'::jsonb);
  v_claim := public.claim_nightly_milestone();
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'packs')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'a three-night streak did not pay: %', v_claim;
  END IF;
  SELECT COALESCE(pack_bank, 0) INTO v_packs FROM public.economy_wallet WHERE user_id = v_a;
  v_again := public.claim_nightly_milestone();
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR COALESCE((SELECT pack_bank FROM public.economy_wallet WHERE user_id = v_a), 0) <> v_packs THEN
    RAISE EXCEPTION 'a nightly milestone replay paid again: %', v_again;
  END IF;

  DELETE FROM public.rate_limits WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_daily_extras();
  IF COALESCE(v_claim->>'reason', '') <> 'short'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'daily extras paid before the daily grant: %', v_claim;
  END IF;
  INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
  VALUES (v_a, 'daily', pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD'), 50);
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_daily_extras();
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <> 10 THEN
    RAISE EXCEPTION 'daily extras did not pay the plaque bonus: %', v_claim;
  END IF;
  v_again := public.claim_daily_extras();
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + 10 THEN
    RAISE EXCEPTION 'a daily extras replay paid again: %', v_again;
  END IF;

  -- Level-up coins. A save above level 1 waits for grandfathering. After
  -- that, a newly reached level pays once.
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  INSERT INTO public.player_saves (user_id, save, rev)
  VALUES (v_a, '{"level":2}'::jsonb, 1)
  ON CONFLICT (user_id) DO UPDATE SET save = EXCLUDED.save;
  UPDATE public.players SET battle_xp = 100 WHERE user_id = v_a;
  DELETE FROM public.reward_progress WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_level_bonus();
  IF COALESCE(v_claim->>'reason', '') <> 'pending'
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins THEN
    RAISE EXCEPTION 'a level bonus paid before grandfathering: %', v_claim;
  END IF;
  v_claim := public.grandfather_reward_claims();
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'grandfathering failed: %', v_claim;
  END IF;
  UPDATE public.players SET battle_xp = 250 WHERE user_id = v_a;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  v_claim := public.claim_level_bonus();
  IF COALESCE((v_claim->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_claim->>'replay')::boolean, false) IS TRUE
     OR COALESCE((v_claim->>'coins')::integer, 0) <= 0 THEN
    RAISE EXCEPTION 'a new level bonus did not pay: %', v_claim;
  END IF;
  v_again := public.claim_level_bonus();
  IF COALESCE((v_again->>'replay')::boolean, false) IS NOT TRUE
     OR (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins + COALESCE((v_claim->>'coins')::integer, 0) THEN
    RAISE EXCEPTION 'a level bonus replay paid again: % %', v_claim, v_again;
  END IF;
  IF COALESCE((v_again->>'coins')::integer, 0) <> COALESCE((v_claim->>'coins')::integer, 0)
     OR COALESCE((v_again->>'level')::integer, 0) <> COALESCE((v_claim->>'level')::integer, 0) THEN
    RAISE EXCEPTION 'a level bonus replay hid the payout: % %', v_claim, v_again;
  END IF;
  v_again := public.recover_reward_claims();
  IF COALESCE((v_again->>'ok')::boolean, false) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(COALESCE(v_again->'paid', '[]'::jsonb)) p
       WHERE p->>'key' = 'ach:first_win'
         AND COALESCE((p->>'replay')::boolean, false) IS TRUE
         AND COALESCE((p->>'coins')::integer, 0) > 0
         AND COALESCE(p->>'claimed_at', '') <> ''
     ) THEN
    RAISE EXCEPTION 'recover hid a paid achievement: %', v_again;
  END IF;

  -- A past-period challenge on a save that never recorded claim keys is
  -- grandfathered, not returned for a second payout. The same row on a save
  -- that records keys stays recoverable.
  INSERT INTO public.reward_claims (user_id, claim_key, coins, grandfathered, claimed_at)
  VALUES (v_a, 'ch:2020-01-06:d1', 60, FALSE, '2020-01-06T12:00:00Z')
  ON CONFLICT (user_id, claim_key) DO UPDATE
    SET grandfathered = FALSE, coins = 60;
  UPDATE public.player_saves
     SET save = '{"level":2}'::jsonb
   WHERE user_id = v_a;
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  v_again := public.recover_reward_claims();
  IF COALESCE((v_again->>'keys')::boolean, false) IS TRUE
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(COALESCE(v_again->'paid', '[]'::jsonb)) p
       WHERE p->>'key' = 'ch:2020-01-06:d1'
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.reward_claims
       WHERE user_id = v_a AND claim_key = 'ch:2020-01-06:d1' AND grandfathered
     ) THEN
    RAISE EXCEPTION 'recover repaid a past challenge on a save without claim keys: %', v_again;
  END IF;
  UPDATE public.reward_claims
     SET grandfathered = FALSE
   WHERE user_id = v_a AND claim_key = 'ch:2020-01-06:d1';
  UPDATE public.player_saves
     SET save = '{"level":2,"appliedRewardKeys":[]}'::jsonb
   WHERE user_id = v_a;
  DELETE FROM public.rate_limits WHERE user_id = v_a;
  v_again := public.recover_reward_claims();
  IF COALESCE((v_again->>'keys')::boolean, false) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(COALESCE(v_again->'paid', '[]'::jsonb)) p
       WHERE p->>'key' = 'ch:2020-01-06:d1'
         AND COALESCE((p->>'coins')::integer, 0) = 60
     ) THEN
    RAISE EXCEPTION 'recover hid a lost past challenge on a save that records keys: %', v_again;
  END IF;

  -- A claim already on the save is grandfathered and pays nothing.
  -- The durable row is what still refuses the pay after the save no longer
  -- lists the set. Checking coins alone would pass from the save field.
  INSERT INTO public.player_saves (user_id, save, rev)
  VALUES (v_a, '{"level":2,"claimedSets":["uncommon"]}'::jsonb, 2)
  ON CONFLICT (user_id) DO UPDATE SET save = EXCLUDED.save;
  SELECT coins INTO v_coins FROM public.players WHERE user_id = v_a;
  PERFORM public.grandfather_reward_claims();
  IF NOT EXISTS (
    SELECT 1 FROM public.reward_claims
    WHERE user_id = v_a AND claim_key = 'set:uncommon' AND grandfathered
  ) THEN
    RAISE EXCEPTION 'grandfathering did not record the saved set';
  END IF;
  UPDATE public.player_saves SET save = '{"level":2}'::jsonb WHERE user_id = v_a;
  INSERT INTO public.pack_owned (user_id, card_id)
  SELECT v_a, c.id FROM public.pack_catalog c
  WHERE c.rarity = 'uncommon' AND public.pack_card_in_pool(c.id)
  ON CONFLICT DO NOTHING;
  v_claim := public.claim_collection_set('uncommon');
  IF (SELECT coins FROM public.players WHERE user_id = v_a) <> v_coins
     OR COALESCE((v_claim->>'replay')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a grandfathered set paid again after the save dropped it: %', v_claim;
  END IF;

  -- Leave the scratch account. timed_coin_grants credits coins from a
  -- constraint trigger at commit, and that trigger needs the player row.
  RAISE NOTICE 'every reward claim assertion passed';
END $$;
SQL

# Two sessions claim the same free pass tier. The claim key is unique, so
# the second waits and then sees a replay. Without that key both would pay.
RC_RUN=$(printf '%04x' "$RANDOM")
RC_USER="f1200000-0000-4000-8000-000000c1$RC_RUN"
"${PSQL[@]}" >/dev/null <<SQL
INSERT INTO auth.users(id) VALUES ('$RC_USER');
INSERT INTO public.players (user_id, coins, battle_xp) VALUES ('$RC_USER', 10, 0);
SQL
"${PSQL[@]}" >/dev/null <<SQL &
SET application_name = 'reward-claim-holder';
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '$RC_USER', 'role', 'authenticated')::text, true);
SELECT public.claim_battle_pass(1, 'free');
SELECT pg_sleep(3);
COMMIT;
SQL
RC_HOLD=$!
wait_for_holder reward-claim-holder || { wait "$RC_HOLD" || true; exit 1; }
RC_SECOND=$("${PSQL[@]}" -tA <<SQL
SELECT set_config('request.jwt.claims', json_build_object('sub', '$RC_USER', 'role', 'authenticated')::text, false);
SELECT public.claim_battle_pass(1, 'free');
SQL
)
wait "$RC_HOLD"
RC_COINS=$("${PSQL[@]}" -tA -c "SELECT coins FROM public.players WHERE user_id = '$RC_USER'")
RC_ROWS=$("${PSQL[@]}" -tA -c "SELECT count(*) FROM public.reward_claims WHERE user_id = '$RC_USER' AND claim_key LIKE 'bp:%:free:1'")
if [ "$RC_COINS" != "110" ] || [ "$RC_ROWS" != "1" ] || ! printf '%s' "$RC_SECOND" | grep -q '"replay": true'; then
  echo "overlapping pass claims paid $RC_COINS coins across $RC_ROWS rows (second said $RC_SECOND)" >&2
  exit 1
fi
echo "    ok   the second pass claim waited and paid nothing more"
"${PSQL[@]}" >/dev/null <<SQL
DELETE FROM public.reward_claims WHERE user_id = '$RC_USER';
DELETE FROM public.players WHERE user_id = '$RC_USER';
DELETE FROM auth.users WHERE id = '$RC_USER';
SQL

echo "==> Migrations apply cleanly and the security properties hold"

# Every card the client can roll has a catalog row. A future set that is
# only in the client fails here until its migration adds the rows.
client_ids="$(node --input-type=module <<'NODE'
import { readFileSync, readdirSync } from 'node:fs';
// The house's own cards (opponentRoster.js) are Chuck's: no pack holds them.
const files = ['src/stores/gameStore.js', ...readdirSync('src/data').filter((n) => n !== 'opponentRoster.js').map((n) => `src/data/${n}`)];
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
if [ "$client_count" -ne 153 ] || [ "$server_count" -ne 153 ]; then
  echo "pack_catalog should hold all 153 client card ids (client ${client_count}, server ${server_count})" >&2
  exit 1
fi
if [ -n "$missing" ]; then
  echo "pack_catalog is missing client card ids:" >&2
  printf '%s\n' "$missing" >&2
  exit 1
fi
echo "==> pack_catalog holds all 153 client card ids"
