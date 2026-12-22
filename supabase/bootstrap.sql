-- Terrible Teddies: full schema for an empty Supabase project.
--
-- Equals supabase/migrations through version 20261107160000 (BASELINE in
-- scripts/deploy-supabase.sh), minus one-time data backfills. Apply anything
-- newer afterwards with `npm run deploy:supabase`, which leaves every file at
-- or before BASELINE alone. Run this file once in the SQL editor (or psql) as
-- a role that owns the public schema and can create a trigger on auth.users.
--
-- For an empty project only. The file is one transaction, so it lands whole
-- or not at all, and every statement in it is idempotent, so running it
-- again on a database built from this file is safe. It refuses a database
-- that already holds a later migration (the guard below): replaying it there
-- would put older function bodies and policies back over newer ones, and the
-- deploy script, which skips every name the migration history already lists,
-- would never put them right. Do not also `supabase db push` the migrations
-- at or before BASELINE onto a database this file has built: the two
-- describe the same objects.
--
-- When BASELINE moves, bring this file up to it and move the sentinel in the
-- guard to a table that a migration after the new BASELINE creates and this
-- file never does. src/utils/bootstrapDrift.test.js fails while either is
-- out of step.
--
-- Clients may SELECT their own rows on players, purchases and user_gems.
-- They cannot write those tables directly. Stats, gems and saves move only
-- through the functions below, which check auth.uid() or the service role.
-- The leaderboard views are security_invoker wrappers over functions that
-- return only ranking columns. Anonymous visitors can read the board.
-- The security-hardening section below, and every section after it, replaces
-- the earlier function bodies: a signed-in player is always auth.uid(), and
-- player_saves, checkout_holds and rate_limits have policies. Do not delete
-- those sections.

BEGIN;

-- Refuse a database that is already past this file. pack_catalog is created
-- by the first migration after BASELINE (20261110120000_pack_economy) and
-- never by this file, so finding it means later migrations have been applied.
DO $guard$
BEGIN
  IF to_regclass('public.pack_catalog') IS NOT NULL THEN
    RAISE EXCEPTION 'bootstrap.sql is for an empty project, or one built only from it. This database already has later migrations (public.pack_catalog exists); apply pending migrations with npm run deploy:supabase instead.';
  END IF;
END
$guard$;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.players (
  user_id             UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username            TEXT,
  coins               INTEGER     NOT NULL DEFAULT 0,
  wins                INTEGER     NOT NULL DEFAULT 0,
  losses              INTEGER     NOT NULL DEFAULT 0,
  total_wins          INTEGER     NOT NULL DEFAULT 0,
  total_losses        INTEGER     NOT NULL DEFAULT 0,
  total_battles       INTEGER     NOT NULL DEFAULT 0,
  best_win_streak     INTEGER     NOT NULL DEFAULT 0,
  current_win_streak  INTEGER     NOT NULL DEFAULT 0,
  total_damage_dealt  INTEGER     NOT NULL DEFAULT 0,
  total_healing_done  INTEGER     NOT NULL DEFAULT 0,
  level               INTEGER     NOT NULL DEFAULT 1,
  xp                  INTEGER     NOT NULL DEFAULT 0,
  experience          INTEGER     NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS username           TEXT,
  ADD COLUMN IF NOT EXISTS coins              INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wins               INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS losses             INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_wins         INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_losses       INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_battles      INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS best_win_streak    INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS current_win_streak INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_damage_dealt INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_healing_done INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS level              INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS xp                 INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS experience         INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at         TIMESTAMPTZ DEFAULT now();

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS board_trophies INTEGER
  GENERATED ALWAYS AS (
    COALESCE(wins, 0) * 8
    + (floor(GREATEST(COALESCE(experience, 0), 0) / 100.0)::INTEGER + 1) * 10
    + COALESCE(best_win_streak, 0) * 5
  ) STORED;

CREATE INDEX IF NOT EXISTS players_board_trophies_idx
  ON public.players (board_trophies DESC);

CREATE TABLE IF NOT EXISTS public.purchases (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  bundle_id          TEXT        NOT NULL,
  gems_granted       INTEGER     NOT NULL CHECK (gems_granted > 0),
  stripe_session_id  TEXT        UNIQUE NOT NULL,
  amount_paid        INTEGER     NOT NULL,
  status             TEXT        NOT NULL DEFAULT 'completed',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS payment_intent TEXT;

CREATE INDEX IF NOT EXISTS purchases_payment_intent_idx
  ON public.purchases (payment_intent);

CREATE TABLE IF NOT EXISTS public.user_gems (
  user_id          UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  gems             INTEGER     NOT NULL DEFAULT 0 CHECK (gems >= 0),
  total_purchased  INTEGER     NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.player_saves (
  user_id    UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  save       JSONB       NOT NULL,
  rev        BIGINT      NOT NULL CHECK (rev > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.checkout_holds (
  user_id           UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bundle_id         TEXT        NOT NULL,
  stripe_session_id TEXT        NOT NULL,
  checkout_url      TEXT        NOT NULL,
  expires_at        TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, bundle_id)
);

CREATE TABLE IF NOT EXISTS public.rate_limits (
  user_id        UUID        NOT NULL,
  action_type    TEXT        NOT NULL,
  window_start   TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_count  INTEGER     NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, action_type)
);

CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON public.rate_limits (window_start);

-- ---------------------------------------------------------------------------
-- Functions (latest body of each, from supabase/migrations)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_service_role()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(
           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
           ''
         ) IN ('service_role', '');
$$;

CREATE OR REPLACE FUNCTION public.one_per_account_bundle(p_bundle_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT p_bundle_id = ANY (ARRAY['starter_bundle']);
$$;

CREATE OR REPLACE FUNCTION check_rate_limit(
  p_user_id UUID,
  p_action_type TEXT,
  p_max_requests INTEGER DEFAULT 5,
  p_window_seconds INTEGER DEFAULT 60
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_max     INTEGER;
  v_window  INTEGER;
  v_window_start TIMESTAMPTZ;
  v_count   INTEGER;
  v_cutoff  TIMESTAMPTZ;
BEGIN
  IF NOT public.is_service_role() AND (auth.uid() IS NULL OR auth.uid() <> p_user_id) THEN
    RAISE EXCEPTION 'Unauthorized: cannot consume another user''s rate limit';
  END IF;

  -- Server-owned limits, keyed on the action. The action must be one this
  -- system actually uses: anything else is rejected rather than defaulted, so
  -- the caller cannot mint new partitions of the rate_limits table.
  CASE p_action_type
    WHEN 'checkout'      THEN v_max := 5; v_window := 60;
    WHEN 'battle_result' THEN v_max := 5; v_window := 60;
    WHEN 'level_sync'    THEN v_max := 5; v_window := 60;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', left(coalesce(p_action_type, '<null>'), 40);
  END CASE;

  v_cutoff := NOW() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM rate_limits
  WHERE user_id = p_user_id AND action_type = p_action_type
  FOR UPDATE;

  IF NOT FOUND THEN
    -- ON CONFLICT because SELECT ... FOR UPDATE cannot lock a row that does not
    -- exist yet: two concurrent first-calls both reach here, and without this
    -- the loser raised a unique violation instead of being counted.
    INSERT INTO rate_limits (user_id, action_type, window_start, request_count)
    VALUES (p_user_id, p_action_type, NOW(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = rate_limits.request_count + 1;
    RETURN TRUE;
  END IF;

  IF v_window_start < v_cutoff THEN
    UPDATE rate_limits
    SET window_start = NOW(), request_count = 1
    WHERE user_id = p_user_id AND action_type = p_action_type;
    RETURN TRUE;
  END IF;

  IF v_count >= v_max THEN
    RETURN FALSE;
  END IF;

  UPDATE rate_limits
  SET request_count = request_count + 1
  WHERE user_id = p_user_id AND action_type = p_action_type;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION cleanup_rate_limits(p_older_than_hours INTEGER DEFAULT 24)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'cleanup_rate_limits may only be called server-side';
  END IF;

  DELETE FROM rate_limits
  WHERE window_start < NOW() - (p_older_than_hours || ' hours')::INTERVAL;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

CREATE OR REPLACE FUNCTION add_user_gems(p_user_id UUID, p_gems INTEGER)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'add_user_gems may only be called server-side';
  END IF;

  IF p_gems <= 0 THEN
    RAISE EXCEPTION 'Gem amount must be positive';
  END IF;

  INSERT INTO user_gems (user_id, gems, total_purchased)
  VALUES (p_user_id, p_gems, p_gems)
  ON CONFLICT (user_id) DO UPDATE SET
    gems            = user_gems.gems + p_gems,
    total_purchased = user_gems.total_purchased + p_gems,
    updated_at      = NOW();
END;
$$;

CREATE OR REPLACE FUNCTION upsert_player_profile(
  p_user_id  UUID,
  p_username TEXT DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT := btrim(coalesce(p_username, ''));
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: cannot modify another user''s profile';
  END IF;

  -- Same rules set_player_username enforces; anything failing them falls back
  -- to the generated name instead of being stored verbatim.
  IF char_length(v_name) < 2
     OR char_length(v_name) > 20
     OR v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    v_name := 'Player_' || LEFT(p_user_id::text, 8);
  END IF;

  INSERT INTO public.players (user_id, username)
  VALUES (p_user_id, v_name)
  ON CONFLICT (user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION set_player_username(p_username TEXT)
RETURNS TEXT                     -- the stored (trimmed) name, so the client can echo it
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT := btrim(coalesce(p_username, ''));
BEGIN
  -- A user may only rename themselves.
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in to set a username';
  END IF;

  -- 2–20 chars, letters/digits/space and a small punctuation set. Rejects
  -- control chars, angle brackets and the like so a hostile name cannot carry
  -- markup into another player's leaderboard row.
  IF length(v_name) < 2 OR length(v_name) > 20 THEN
    RAISE EXCEPTION 'Username must be 2 to 20 characters';
  END IF;
  IF v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    RAISE EXCEPTION 'Username contains disallowed characters';
  END IF;

  -- Ensure the row exists (a returning player always has one; be defensive).
  INSERT INTO public.players (user_id, username)
  VALUES (auth.uid(), v_name)
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  RETURN v_name;
END;
$$;

CREATE OR REPLACE FUNCTION sync_battle_result(
  p_user_id UUID,
  p_won BOOLEAN,
  p_damage_dealt INTEGER DEFAULT 0,
  p_healing_done INTEGER DEFAULT 0,
  p_coins_earned INTEGER DEFAULT 0
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_current_streak INTEGER;
  v_best_streak INTEGER;
  v_coins INTEGER;
  v_damage INTEGER;
  v_healing INTEGER;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() != p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: cannot modify another user''s stats';
  END IF;

  -- Throttle: once the per-window budget is spent, drop the write. Battles are
  -- client-resolved, so this is the only brake on looping forged wins.
  IF NOT public.check_rate_limit(p_user_id, 'battle_result') THEN
    RETURN;
  END IF;

  -- Clamp client-supplied magnitudes to sane per-battle maxima.
  v_coins   := LEAST(GREATEST(COALESCE(p_coins_earned, 0), 0), 1000);
  v_damage  := LEAST(GREATEST(COALESCE(p_damage_dealt, 0), 0), 10000);
  v_healing := LEAST(GREATEST(COALESCE(p_healing_done, 0), 0), 10000);

  SELECT current_win_streak, best_win_streak
  INTO v_current_streak, v_best_streak
  FROM public.players WHERE user_id = p_user_id;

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
  WHERE user_id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION sync_player_level(
  p_user_id UUID,
  p_level INTEGER,
  p_xp INTEGER
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() != p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: cannot modify another user''s level';
  END IF;

  -- Throttle like sync_battle_result below. The +200/call bound alone only
  -- raises the cost of the header's fraud from 1 RPC to a 50-iteration console
  -- loop (a couple of seconds): experience climbs +200 per call to 10000 and
  -- the leaderboard still shows level 101 with zero battles. check_rate_limit's
  -- server-owned default (5/60s) turns that loop into a multi-minute grind
  -- while honest play — one sync per battle — never notices.
  IF NOT public.check_rate_limit(p_user_id, 'level_sync') THEN
    RETURN;
  END IF;

  UPDATE public.players SET
    level = LEAST(GREATEST(level, LEAST(p_level, level + 2)), 100),
    xp = LEAST(GREATEST(COALESCE(p_xp, 0), 0), 10000),
    -- Bounded increase: never more than +200 over the current stored value,
    -- never below it, capped at 10000. This is the fraud fix — setting
    -- experience straight to the client value defeated the level throttle.
    experience = LEAST(
      GREATEST(COALESCE(experience, 0), LEAST(COALESCE(p_xp, 0), COALESCE(experience, 0) + 200)),
      10000
    )
  WHERE user_id = p_user_id
    AND p_level >= level;
END;
$$;

CREATE OR REPLACE FUNCTION fulfill_gem_purchase(
  p_user_id        UUID,
  p_bundle_id      TEXT,
  p_gems           INTEGER,
  p_session_id     TEXT,
  p_amount         INTEGER,
  p_payment_intent TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'fulfill_gem_purchase may only be called server-side';
  END IF;

  IF p_gems <= 0 THEN
    RAISE EXCEPTION 'Gem amount must be positive';
  END IF;

  IF public.one_per_account_bundle(p_bundle_id) THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('one_per_account:' || p_user_id::text || ':' || p_bundle_id, 0)
    );
    IF NOT EXISTS (SELECT 1 FROM purchases WHERE stripe_session_id = p_session_id)
       AND EXISTS (
         SELECT 1 FROM purchases
         WHERE user_id = p_user_id
           AND bundle_id = p_bundle_id
           AND status IN ('completed', 'disputed')
       )
    THEN
      RAISE EXCEPTION USING
        ERRCODE = 'PT409',
        MESSAGE = 'one_per_account_already_held',
        DETAIL  = format('%s already holds %s; session %s must be refunded, not credited',
                         p_user_id, p_bundle_id, p_session_id);
    END IF;
  END IF;

  INSERT INTO purchases (
    user_id, bundle_id, gems_granted, stripe_session_id, amount_paid, status, payment_intent
  )
  VALUES (
    p_user_id, p_bundle_id, p_gems, p_session_id, p_amount, 'completed', p_payment_intent
  )
  ON CONFLICT (stripe_session_id) DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN 'duplicate';
  END IF;

  INSERT INTO user_gems (user_id, gems, total_purchased)
  VALUES (p_user_id, p_gems, p_gems)
  ON CONFLICT (user_id) DO UPDATE SET
    gems            = user_gems.gems + p_gems,
    total_purchased = user_gems.total_purchased + p_gems,
    updated_at      = NOW();

  RETURN 'credited';
END;
$$;

CREATE OR REPLACE FUNCTION reverse_gem_purchase(
  p_payment_intent TEXT,
  p_reason         TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id      UUID;
  v_user_id UUID;
  v_gems    INTEGER;
  v_status  TEXT;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'reverse_gem_purchase may only be called server-side';
  END IF;

  SELECT id, user_id, gems_granted, status
  INTO v_id, v_user_id, v_gems, v_status
  FROM purchases
  WHERE payment_intent = p_payment_intent
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_status <> 'completed' THEN
    RETURN 'already_reversed';
  END IF;

  UPDATE user_gems
  SET gems       = GREATEST(gems - v_gems, 0),
      updated_at = NOW()
  WHERE user_id = v_user_id;

  UPDATE purchases
  SET status = p_reason
  WHERE id = v_id;

  RETURN 'reversed';
END;
$$;

CREATE OR REPLACE FUNCTION restore_gem_purchase(
  p_payment_intent TEXT
)
RETURNS TEXT                      -- 'restored' | 'not_found' | 'not_reversed'
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id      UUID;
  v_user_id UUID;
  v_gems    INTEGER;
  v_status  TEXT;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'restore_gem_purchase may only be called server-side';
  END IF;

  SELECT id, user_id, gems_granted, status
  INTO v_id, v_user_id, v_gems, v_status
  FROM purchases
  WHERE payment_intent = p_payment_intent
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  -- 'disputed' ONLY. A refund is deliberate and permanent.
  IF v_status <> 'disputed' THEN
    RETURN 'not_reversed';
  END IF;

  INSERT INTO user_gems (user_id, gems, total_purchased)
  VALUES (v_user_id, v_gems, 0)
  ON CONFLICT (user_id) DO UPDATE
    SET gems       = user_gems.gems + v_gems,
        updated_at = NOW();

  UPDATE purchases
  SET status = 'completed'
  WHERE id = v_id;

  RETURN 'restored';
END;
$$;

CREATE OR REPLACE FUNCTION public.record_refunded_duplicate(
  p_user_id        UUID,
  p_bundle_id      TEXT,
  p_gems           INTEGER,
  p_session_id     TEXT,
  p_amount         INTEGER,
  p_payment_intent TEXT
)
RETURNS TEXT                      -- 'recorded' | 'duplicate'
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'record_refunded_duplicate may only be called server-side';
  END IF;

  INSERT INTO purchases (
    user_id, bundle_id, gems_granted, stripe_session_id, amount_paid, status, payment_intent
  )
  VALUES (
    p_user_id, p_bundle_id, p_gems, p_session_id, p_amount, 'refunded_duplicate', p_payment_intent
  )
  ON CONFLICT (stripe_session_id) DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN CASE WHEN v_rows = 0 THEN 'duplicate' ELSE 'recorded' END;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_checkout_hold(
  p_user_id   UUID,
  p_bundle_id TEXT
)
RETURNS TABLE (stripe_session_id TEXT, checkout_url TEXT, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'get_checkout_hold may only be called server-side';
  END IF;

  RETURN QUERY
    SELECT h.stripe_session_id, h.checkout_url, h.expires_at
    FROM public.checkout_holds h
    WHERE h.user_id = p_user_id
      AND h.bundle_id = p_bundle_id
      AND h.expires_at > NOW();
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_checkout_hold(
  p_user_id      UUID,
  p_bundle_id    TEXT,
  p_session_id   TEXT,
  p_checkout_url TEXT,
  p_expires_at   TIMESTAMPTZ,
  p_replaces     TEXT DEFAULT NULL
)
RETURNS TABLE (stripe_session_id TEXT, checkout_url TEXT, expires_at TIMESTAMPTZ, claimed BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'claim_checkout_hold may only be called server-side';
  END IF;
  IF NOT public.one_per_account_bundle(p_bundle_id) THEN
    RAISE EXCEPTION 'claim_checkout_hold: % is not a one-per-account bundle', p_bundle_id;
  END IF;

  INSERT INTO public.checkout_holds AS h
    (user_id, bundle_id, stripe_session_id, checkout_url, expires_at)
  VALUES (p_user_id, p_bundle_id, p_session_id, p_checkout_url, p_expires_at)
  ON CONFLICT (user_id, bundle_id) DO UPDATE
    SET stripe_session_id = EXCLUDED.stripe_session_id,
        checkout_url      = EXCLUDED.checkout_url,
        expires_at        = EXCLUDED.expires_at,
        created_at        = NOW()
    WHERE h.expires_at <= NOW()
       OR (p_replaces IS NOT NULL AND h.stripe_session_id = p_replaces);

  IF FOUND THEN
    RETURN QUERY SELECT p_session_id, p_checkout_url, p_expires_at, TRUE;
    RETURN;
  END IF;

  RETURN QUERY
    SELECT h.stripe_session_id, h.checkout_url, h.expires_at, FALSE
    FROM public.checkout_holds h
    WHERE h.user_id = p_user_id AND h.bundle_id = p_bundle_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_player_save()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.player_saves%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  SELECT * INTO v_row FROM public.player_saves WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('rev', 0, 'save', NULL, 'updated_at', NULL);
  END IF;
  RETURN jsonb_build_object('rev', v_row.rev, 'save', v_row.save, 'updated_at', v_row.updated_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.put_player_save(p_save JSONB, p_base_rev BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_rev BIGINT;
  v_at  TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_save IS NULL OR jsonb_typeof(p_save) <> 'object' THEN
    RAISE EXCEPTION 'a save must be a JSON object' USING ERRCODE = '22023';
  END IF;
  IF p_base_rev IS NULL OR p_base_rev < 0 THEN
    RAISE EXCEPTION 'base rev must be 0 or more' USING ERRCODE = '22023';
  END IF;
  -- The size cap, in bytes of the save's JSON text. A real save is a few
  -- kilobytes (64 cards, some decks, the claim ledgers); 64 KiB leaves room
  -- for many saved decks while keeping one row from growing without bound.
  -- PT413 reaches the client as HTTP 413 (PostgREST maps PTxxx to status
  -- xxx), so a save over the cap is told apart from a server that is down.
  -- The client checks the same limit (CLOUD_SAVE_MAX_BYTES) before sending.
  IF octet_length(p_save::text) > 65536 THEN
    RAISE EXCEPTION 'save is larger than 64 KiB' USING ERRCODE = 'PT413';
  END IF;

  IF p_base_rev = 0 THEN
    INSERT INTO public.player_saves (user_id, save, rev)
    VALUES (v_uid, p_save, 1)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING rev, updated_at INTO v_rev, v_at;
  ELSE
    UPDATE public.player_saves
       SET save = p_save, rev = rev + 1, updated_at = now()
     WHERE user_id = v_uid AND rev = p_base_rev
    RETURNING rev, updated_at INTO v_rev, v_at;
  END IF;

  IF v_rev IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'rev', v_rev, 'updated_at', v_at);
  END IF;

  SELECT rev, updated_at INTO v_rev, v_at FROM public.player_saves WHERE user_id = v_uid;
  RETURN jsonb_build_object('ok', false, 'rev', COALESCE(v_rev, 0), 'updated_at', v_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.player_trophies(
  p_wins INTEGER,
  p_experience INTEGER,
  p_best_win_streak INTEGER
)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT COALESCE(p_wins, 0) * 8
       + (floor(GREATEST(COALESCE(p_experience, 0), 0) / 100.0)::INTEGER + 1) * 10
       + COALESCE(p_best_win_streak, 0) * 5
$$;

CREATE OR REPLACE FUNCTION public.get_my_rank()
RETURNS TABLE (
  rank BIGINT,
  trophies INTEGER,
  username TEXT,
  wins INTEGER,
  experience INTEGER,
  best_win_streak INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH me AS (
    SELECT
      p.username,
      COALESCE(p.wins, 0)            AS wins,
      COALESCE(p.experience, 0)      AS experience,
      COALESCE(p.best_win_streak, 0) AS best_win_streak,
      p.board_trophies               AS trophies
    FROM public.players p
    WHERE p.user_id = auth.uid()
  )
  SELECT
    1 + (
      SELECT count(*)
      FROM public.players o
      WHERE o.board_trophies > me.trophies
    ),
    me.trophies,
    me.username,
    me.wins,
    me.experience,
    me.best_win_streak
  FROM me
$$;

-- ---------------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.leaderboard
WITH (security_invoker = false) AS
SELECT
  username,
  COALESCE(wins, 0)            AS wins,
  COALESCE(losses, 0)          AS losses,
  COALESCE(experience, 0)      AS experience,
  COALESCE(best_win_streak, 0) AS best_win_streak
FROM public.players
ORDER BY wins DESC NULLS LAST, experience DESC NULLS LAST
LIMIT 100;

CREATE OR REPLACE VIEW public.leaderboard_trophies
WITH (security_invoker = false) AS
SELECT
  t.username,
  t.wins,
  t.losses,
  t.experience,
  t.best_win_streak,
  t.trophies,
  rank() OVER (ORDER BY t.trophies DESC) AS rank,
  t.is_me
FROM (
  SELECT
    p.username,
    COALESCE(p.wins, 0)            AS wins,
    COALESCE(p.losses, 0)          AS losses,
    COALESCE(p.experience, 0)      AS experience,
    COALESCE(p.best_win_streak, 0) AS best_win_streak,
    p.board_trophies               AS trophies,
    COALESCE(p.user_id = auth.uid(), false) AS is_me
  FROM public.players p
) t
ORDER BY t.trophies DESC, t.wins DESC, t.experience DESC, t.username
LIMIT 100;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_gems ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_saves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkout_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "players_select_own" ON public.players;
DROP POLICY IF EXISTS "players_select_authenticated" ON public.players;
DROP POLICY IF EXISTS "Allow authenticated read access" ON public.players;
DROP POLICY IF EXISTS "Allow read access for own player data" ON public.players;
DROP POLICY IF EXISTS "players_update_own" ON public.players;
DROP POLICY IF EXISTS "Users can update own profile" ON public.players;
DROP POLICY IF EXISTS "Users can update own player data" ON public.players;
CREATE POLICY "players_select_own"
  ON public.players FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "purchases_select_own" ON public.purchases;
CREATE POLICY "purchases_select_own"
  ON public.purchases FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_gems_select_own" ON public.user_gems;
CREATE POLICY "user_gems_select_own"
  ON public.user_gems FOR SELECT
  USING (auth.uid() = user_id);

-- No policies on player_saves, checkout_holds or rate_limits: with RLS on,
-- the absence of a policy denies every client row. The functions below are
-- SECURITY DEFINER and are the only writers.

-- ---------------------------------------------------------------------------
-- Privileges. Supabase grants new objects to anon by default; take that back,
-- then grant only what each caller needs.
-- ---------------------------------------------------------------------------

REVOKE ALL ON public.players FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.players TO anon, authenticated;

REVOKE ALL ON public.purchases FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.user_gems FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.purchases TO anon, authenticated;
GRANT SELECT ON public.user_gems TO anon, authenticated;

REVOKE ALL ON public.player_saves FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.checkout_holds FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.checkout_holds TO service_role;
REVOKE ALL ON public.rate_limits FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.leaderboard TO anon, authenticated;
REVOKE ALL ON public.leaderboard_trophies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.leaderboard_trophies TO anon, authenticated;

REVOKE ALL ON FUNCTION public.is_service_role() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_service_role() TO service_role;

REVOKE ALL ON FUNCTION public.one_per_account_bundle(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.one_per_account_bundle(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.check_rate_limit(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(UUID, TEXT, INTEGER, INTEGER) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.cleanup_rate_limits(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_rate_limits(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.add_user_gems(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_user_gems(UUID, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_player_profile(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_player_profile(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.set_player_username(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_player_username(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_battle_result(UUID, BOOLEAN, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_battle_result(UUID, BOOLEAN, INTEGER, INTEGER, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_player_level(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_player_level(UUID, INTEGER, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.fulfill_gem_purchase(UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_gem_purchase(UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.reverse_gem_purchase(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_gem_purchase(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.restore_gem_purchase(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_gem_purchase(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.record_refunded_duplicate(UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_refunded_duplicate(UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.get_checkout_hold(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_checkout_hold(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.claim_checkout_hold(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_checkout_hold(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.get_player_save() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_player_save() TO authenticated;

REVOKE ALL ON FUNCTION public.put_player_save(JSONB, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.put_player_save(JSONB, BIGINT) TO authenticated;

REVOKE ALL ON FUNCTION public.player_trophies(INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.player_trophies(INTEGER, INTEGER, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_rank() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_rank() TO authenticated;

-- ---------------------------------------------------------------------------
-- A profile row (and an empty gem balance) the moment someone signs up.
-- upsert_player_profile refuses to run without the caller's JWT, so signup
-- cannot use it. This trigger runs as its owner.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.players (user_id, username)
  VALUES (NEW.id, 'Player_' || left(NEW.id::text, 8))
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_gems (user_id, gems, total_purchased)
  VALUES (NEW.id, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ===========================================================================
-- Security hardening. Same statements as
-- supabase/migrations/20261107000000_security_hardening.sql, so a project
-- that runs only this file ends in the same state as one that runs the
-- migrations and then that file.
-- ===========================================================================

-- Security hardening for a project built from supabase/bootstrap.sql.
-- Idempotent. One transaction, as `supabase db push` applies each file.
--
-- 1. The public boards were SECURITY DEFINER views, so they ran as the owner
--    and bypassed row security on players. They are now security_invoker
--    views over SECURITY DEFINER functions that return only ranking columns
--    (no user_id, no coins, no level). Anonymous visitors can still read them.
-- 2. The RPCs a signed-in player can call no longer take p_user_id. The row
--    is auth.uid(). search_path is empty and every schema object is qualified.
--    Gem crediting and checkout holds stay service_role only.
-- 3. player_saves, checkout_holds and rate_limits had RLS and no policies.
--    A player may touch only their own save; the other two are service_role.
--    Table privileges on those three stay revoked from client roles, so the
--    save's compare-and-swap and the rate-limit window cannot be written
--    around the functions.
-- 4. sync_battle_result and sync_player_level still clamp a single call and
--    still spend check_rate_limit, now against auth.uid() rather than an id
--    the client supplied.

-- The old overloads stay callable if they are only replaced. Drop them.
-- Callers are dropped first: sync_* depends on check_rate_limit(uuid, text, ...).
DROP FUNCTION IF EXISTS public.sync_battle_result(UUID, BOOLEAN, INTEGER, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.sync_player_level(UUID, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.upsert_player_profile(UUID, TEXT);
DROP FUNCTION IF EXISTS public.check_rate_limit(UUID, TEXT, INTEGER, INTEGER);

-- ---------------------------------------------------------------------------
-- Rate limit. The window and the user both come from the server.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_rate_limit(p_action_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_max          INTEGER;
  v_window       INTEGER;
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  -- Server-owned limits, keyed on the action. Anything else is rejected
  -- rather than defaulted, so the caller cannot mint new rate_limits rows.
  CASE p_action_type
    WHEN 'checkout'      THEN v_max := 5; v_window := 60;
    WHEN 'battle_result' THEN v_max := 5; v_window := 60;
    WHEN 'level_sync'    THEN v_max := 5; v_window := 60;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', pg_catalog.left(COALESCE(p_action_type, '<null>'::text), 40);
  END CASE;

  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = p_action_type
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, p_action_type, pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
    RETURN TRUE;
  END IF;

  IF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = p_action_type;
    RETURN TRUE;
  END IF;

  IF v_count >= v_max THEN
    RETURN FALSE;
  END IF;

  UPDATE public.rate_limits
  SET request_count = request_count + 1
  WHERE user_id = v_uid AND action_type = p_action_type;
  RETURN TRUE;
END;
$$;

-- ---------------------------------------------------------------------------
-- Profile, username, battle, level. The account is the session, never an argument.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.upsert_player_profile(p_username TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_name TEXT := pg_catalog.btrim(COALESCE(p_username, ''::text));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  -- Same rules set_player_username enforces; anything failing them falls back
  -- to the generated name instead of being stored verbatim.
  IF pg_catalog.char_length(v_name) < 2
     OR pg_catalog.char_length(v_name) > 20
     OR v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    v_name := 'Player_' || pg_catalog.left(v_uid::text, 8);
  END IF;

  INSERT INTO public.players (user_id, username)
  VALUES (v_uid, v_name)
  ON CONFLICT (user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_player_username(p_username TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_name TEXT := pg_catalog.btrim(COALESCE(p_username, ''::text));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in to set a username';
  END IF;

  -- 2–20 chars, letters/digits/space and a small punctuation set. Rejects
  -- control chars and angle brackets so a hostile name cannot carry markup
  -- into another player's leaderboard row.
  IF pg_catalog.length(v_name) < 2 OR pg_catalog.length(v_name) > 20 THEN
    RAISE EXCEPTION 'Username must be 2 to 20 characters';
  END IF;
  IF v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    RAISE EXCEPTION 'Username contains disallowed characters';
  END IF;

  INSERT INTO public.players (user_id, username)
  VALUES (v_uid, v_name)
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  RETURN v_name;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.sync_player_level(
  p_level INTEGER,
  p_xp INTEGER
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  -- The +200/call bound alone only turns a one-call forge into a short loop.
  -- Five calls a minute is what a real battle produces; a console loop is not.
  IF NOT public.check_rate_limit('level_sync') THEN
    RETURN;
  END IF;

  UPDATE public.players SET
    level = LEAST(GREATEST(level, LEAST(p_level, level + 2)), 100),
    xp = LEAST(GREATEST(COALESCE(p_xp, 0), 0), 10000),
    -- Bounded increase: never more than +200 over the stored value, never
    -- below it, capped at 10000. Writing the client's number straight into
    -- experience is the forge this blocks.
    experience = LEAST(
      GREATEST(COALESCE(experience, 0), LEAST(COALESCE(p_xp, 0), COALESCE(experience, 0) + 200)),
      10000
    )
  WHERE user_id = v_uid
    AND p_level >= level;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_player_save()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.player_saves%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  SELECT * INTO v_row FROM public.player_saves WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('rev', 0, 'save', NULL, 'updated_at', NULL);
  END IF;
  RETURN pg_catalog.jsonb_build_object('rev', v_row.rev, 'save', v_row.save, 'updated_at', v_row.updated_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.put_player_save(p_save JSONB, p_base_rev BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_rev BIGINT;
  v_at  TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_save IS NULL OR pg_catalog.jsonb_typeof(p_save) <> 'object' THEN
    RAISE EXCEPTION 'a save must be a JSON object' USING ERRCODE = '22023';
  END IF;
  IF p_base_rev IS NULL OR p_base_rev < 0 THEN
    RAISE EXCEPTION 'base rev must be 0 or more' USING ERRCODE = '22023';
  END IF;
  -- 64 KiB of the save's JSON text. PT413 reaches the client as HTTP 413.
  IF pg_catalog.octet_length(p_save::text) > 65536 THEN
    RAISE EXCEPTION 'save is larger than 64 KiB' USING ERRCODE = 'PT413';
  END IF;

  IF p_base_rev = 0 THEN
    INSERT INTO public.player_saves (user_id, save, rev)
    VALUES (v_uid, p_save, 1)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING rev, updated_at INTO v_rev, v_at;
  ELSE
    UPDATE public.player_saves
       SET save = p_save, rev = rev + 1, updated_at = pg_catalog.now()
     WHERE user_id = v_uid AND rev = p_base_rev
    RETURNING rev, updated_at INTO v_rev, v_at;
  END IF;

  IF v_rev IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'rev', v_rev, 'updated_at', v_at);
  END IF;

  SELECT rev, updated_at INTO v_rev, v_at FROM public.player_saves WHERE user_id = v_uid;
  RETURN pg_catalog.jsonb_build_object('ok', false, 'rev', COALESCE(v_rev, 0), 'updated_at', v_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_rank()
RETURNS TABLE (
  rank BIGINT,
  trophies INTEGER,
  username TEXT,
  wins INTEGER,
  experience INTEGER,
  best_win_streak INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH me AS (
    SELECT
      p.username,
      COALESCE(p.wins, 0)            AS wins,
      COALESCE(p.experience, 0)      AS experience,
      COALESCE(p.best_win_streak, 0) AS best_win_streak,
      p.board_trophies               AS trophies
    FROM public.players p
    WHERE p.user_id = auth.uid()
  )
  SELECT
    1 + (
      SELECT count(*)
      FROM public.players o
      WHERE o.board_trophies > me.trophies
    ),
    me.trophies,
    me.username,
    me.wins,
    me.experience,
    me.best_win_streak
  FROM me
$$;

-- ---------------------------------------------------------------------------
-- Public boards. The functions run as the owner so they can rank every
-- player; the views run as the caller and add no columns of their own.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.leaderboard_rows()
RETURNS TABLE (
  username TEXT,
  wins INTEGER,
  losses INTEGER,
  experience INTEGER,
  best_win_streak INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p.username,
    COALESCE(p.wins, 0)::INTEGER,
    COALESCE(p.losses, 0)::INTEGER,
    COALESCE(p.experience, 0)::INTEGER,
    COALESCE(p.best_win_streak, 0)::INTEGER
  FROM public.players p
  ORDER BY p.wins DESC NULLS LAST, p.experience DESC NULLS LAST
  LIMIT 100
$$;

CREATE OR REPLACE FUNCTION public.leaderboard_trophies_rows()
RETURNS TABLE (
  username TEXT,
  wins INTEGER,
  losses INTEGER,
  experience INTEGER,
  best_win_streak INTEGER,
  trophies INTEGER,
  rank BIGINT,
  is_me BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    t.username,
    t.wins,
    t.losses,
    t.experience,
    t.best_win_streak,
    t.trophies,
    pg_catalog.rank() OVER (ORDER BY t.trophies DESC) AS rank,
    t.is_me
  FROM (
    SELECT
      p.username,
      COALESCE(p.wins, 0)::INTEGER            AS wins,
      COALESCE(p.losses, 0)::INTEGER          AS losses,
      COALESCE(p.experience, 0)::INTEGER      AS experience,
      COALESCE(p.best_win_streak, 0)::INTEGER AS best_win_streak,
      p.board_trophies                        AS trophies,
      COALESCE(p.user_id = auth.uid(), false) AS is_me
    FROM public.players p
  ) t
  ORDER BY t.trophies DESC, t.wins DESC, t.experience DESC, t.username
  LIMIT 100
$$;

DROP VIEW IF EXISTS public.leaderboard_trophies;
DROP VIEW IF EXISTS public.leaderboard;

CREATE VIEW public.leaderboard
WITH (security_invoker = true) AS
SELECT username, wins, losses, experience, best_win_streak
FROM public.leaderboard_rows();

CREATE VIEW public.leaderboard_trophies
WITH (security_invoker = true) AS
SELECT username, wins, losses, experience, best_win_streak, trophies, rank, is_me
FROM public.leaderboard_trophies_rows();

-- Signup trigger: same empty search_path, still not callable by clients.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.players (user_id, username)
  VALUES (NEW.id, 'Player_' || pg_catalog.left(NEW.id::text, 8))
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_gems (user_id, gems, total_purchased)
  VALUES (NEW.id, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Policies for the three tables that had RLS and none.
-- Privileges stay revoked from anon and authenticated below: the policy is
-- the row bound, the missing grant is what keeps PostgREST off the table.
-- put_player_save is the only writer of a save, so a direct UPDATE cannot
-- skip the compare-and-swap. checkout_holds and rate_limits are written by
-- the service role (and by security-definer functions running as owner).
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "player_saves_select_own" ON public.player_saves;
DROP POLICY IF EXISTS "player_saves_insert_own" ON public.player_saves;
DROP POLICY IF EXISTS "player_saves_update_own" ON public.player_saves;
DROP POLICY IF EXISTS "player_saves_delete_own" ON public.player_saves;
CREATE POLICY "player_saves_select_own"
  ON public.player_saves FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "player_saves_insert_own"
  ON public.player_saves FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "player_saves_update_own"
  ON public.player_saves FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "player_saves_delete_own"
  ON public.player_saves FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "checkout_holds_service_role" ON public.checkout_holds;
CREATE POLICY "checkout_holds_service_role"
  ON public.checkout_holds FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "rate_limits_service_role" ON public.rate_limits;
CREATE POLICY "rate_limits_service_role"
  ON public.rate_limits FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- Grants. Supabase's default privileges hand a new function to anon directly;
-- REVOKE FROM public does not remove that grant.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_player_profile(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_player_profile(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.set_player_username(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_player_username(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_player_level(INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_player_level(INTEGER, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.get_player_save() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_player_save() TO authenticated;

REVOKE ALL ON FUNCTION public.put_player_save(JSONB, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.put_player_save(JSONB, BIGINT) TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_rank() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_rank() TO authenticated;

REVOKE ALL ON FUNCTION public.leaderboard_rows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.leaderboard_rows() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.leaderboard_trophies_rows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.leaderboard_trophies_rows() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.leaderboard FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.leaderboard TO anon, authenticated;
REVOKE ALL ON public.leaderboard_trophies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.leaderboard_trophies TO anon, authenticated;

REVOKE ALL ON public.player_saves FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.checkout_holds FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.checkout_holds TO service_role;
REVOKE ALL ON public.rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rate_limits TO service_role;

-- -------------------------------------------------------------------------
-- Platform growth. Kept in step with migrations/20261107150000_platform_growth.sql.
-- -------------------------------------------------------------------------

-- Platform: feature flags, a staff desk, activity counts, and account
-- export / deletion. Idempotent. One transaction, as `supabase db push`
-- applies each file.
--
-- Clients may SELECT feature_flags (the rows are not personal) and their own
-- admins row. They cannot write either table. Counts, the export and the
-- deletion go through SECURITY DEFINER functions that use auth.uid(), pin
-- search_path, and spend check_rate_limit. The match counter is a daily
-- total, not a row per player.

-- The window and the user both come from the server. New actions are added
-- here; anything else is still rejected rather than defaulted.
CREATE OR REPLACE FUNCTION public.check_rate_limit(p_action_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_max          INTEGER;
  v_window       INTEGER;
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  CASE p_action_type
    WHEN 'checkout'      THEN v_max := 5;  v_window := 60;
    WHEN 'battle_result' THEN v_max := 5;  v_window := 60;
    WHEN 'level_sync'    THEN v_max := 5;  v_window := 60;
    WHEN 'admin_stats'   THEN v_max := 30; v_window := 60;
    WHEN 'activity_ping' THEN v_max := 12; v_window := 60;
    WHEN 'match_log'     THEN v_max := 30; v_window := 60;
    WHEN 'data_export'   THEN v_max := 3;  v_window := 3600;
    WHEN 'data_delete'   THEN v_max := 2;  v_window := 86400;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', pg_catalog.left(COALESCE(p_action_type, '<null>'::text), 40);
  END CASE;

  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = p_action_type
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, p_action_type, pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
    RETURN TRUE;
  END IF;

  IF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = p_action_type;
    RETURN TRUE;
  END IF;

  IF v_count >= v_max THEN
    RETURN FALSE;
  END IF;

  UPDATE public.rate_limits
  SET request_count = request_count + 1
  WHERE user_id = v_uid AND action_type = p_action_type;
  RETURN TRUE;
END;
$$;

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- ---------------------------------------------------------------------------
-- Flags. Readable by anyone, writable by nobody who holds the anon key.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.feature_flags (
  key         TEXT        PRIMARY KEY,
  enabled     BOOLEAN     NOT NULL DEFAULT FALSE,
  description TEXT        NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT feature_flags_key_format CHECK (key ~ '^[a-z][a-z0-9_]{0,40}$')
);

ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS feature_flags_read ON public.feature_flags;
CREATE POLICY feature_flags_read
  ON public.feature_flags FOR SELECT
  TO anon, authenticated
  USING (TRUE);

REVOKE ALL ON public.feature_flags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.feature_flags TO anon, authenticated;

INSERT INTO public.feature_flags (key, enabled, description) VALUES
  ('public_landing', TRUE, 'SFW marketing page before the age door'),
  ('consent_banner', TRUE, 'Cookie notice before product analytics'),
  ('admin_dashboard', TRUE, 'Staff counts route')
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Staff. A signed-in player can see their own row and no one else's.
-- Rows are inserted by the database owner, never by a client.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.admins (
  user_id    UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admins_select_self ON public.admins;
CREATE POLICY admins_select_self
  ON public.admins FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON public.admins FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admins TO authenticated;

-- ---------------------------------------------------------------------------
-- Who was here today, and how many matches were played. No names.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.player_activity (
  user_id UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS player_activity_seen_at_idx
  ON public.player_activity (seen_at);

ALTER TABLE public.player_activity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_activity FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.growth_daily (
  day     DATE    PRIMARY KEY,
  matches INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT growth_daily_matches_range CHECK (matches >= 0 AND matches <= 100000000)
);

ALTER TABLE public.growth_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_daily FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.touch_player_activity()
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
  IF NOT public.check_rate_limit('activity_ping') THEN
    RETURN;
  END IF;

  INSERT INTO public.player_activity (user_id, seen_at)
  VALUES (v_uid, pg_catalog.now())
  ON CONFLICT (user_id) DO UPDATE
    SET seen_at = pg_catalog.now();
END;
$$;

CREATE OR REPLACE FUNCTION public.log_played_match(p_won BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_day DATE := (pg_catalog.now() AT TIME ZONE 'utc')::DATE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_won IS NULL THEN
    RETURN;
  END IF;
  IF NOT public.check_rate_limit('match_log') THEN
    RETURN;
  END IF;

  INSERT INTO public.player_activity (user_id, seen_at)
  VALUES (v_uid, pg_catalog.now())
  ON CONFLICT (user_id) DO UPDATE
    SET seen_at = pg_catalog.now();

  INSERT INTO public.growth_daily (day, matches)
  VALUES (v_day, 1)
  ON CONFLICT (day) DO UPDATE
    SET matches = CASE
      WHEN public.growth_daily.matches >= 100000000 THEN public.growth_daily.matches
      ELSE public.growth_daily.matches + 1
    END;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_growth_stats()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_signups BIGINT;
  v_dau     BIGINT;
  v_today   BIGINT;
  v_matches BIGINT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE user_id = v_uid) THEN
    RAISE EXCEPTION 'not an admin' USING ERRCODE = 'PT403';
  END IF;
  IF NOT public.check_rate_limit('admin_stats') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT count(*) INTO v_signups FROM auth.users;
  SELECT count(*) INTO v_dau
  FROM public.player_activity
  WHERE seen_at >= pg_catalog.now() - INTERVAL '1 day';
  SELECT COALESCE(sum(matches), 0) INTO v_matches FROM public.growth_daily;
  SELECT COALESCE(sum(matches), 0) INTO v_today
  FROM public.growth_daily
  WHERE day = (pg_catalog.now() AT TIME ZONE 'utc')::DATE;

  RETURN pg_catalog.jsonb_build_object(
    'signups', v_signups,
    'dau', v_dau,
    'matches_today', v_today,
    'matches', v_matches,
    'generated_at', pg_catalog.now()
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- The account's own copy, and the account's own deletion.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.export_my_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       UUID := auth.uid();
  v_email     TEXT;
  v_player    JSONB;
  v_save      JSONB;
  v_gems      JSONB;
  v_purchases JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.check_rate_limit('data_export') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  SELECT pg_catalog.jsonb_build_object(
    'username', username,
    'coins', coins,
    'wins', wins,
    'losses', losses,
    'level', level,
    'xp', xp,
    'created_at', created_at
  ) INTO v_player
  FROM public.players
  WHERE user_id = v_uid;

  SELECT save INTO v_save FROM public.player_saves WHERE user_id = v_uid;

  SELECT pg_catalog.jsonb_build_object(
    'gems', gems,
    'total_purchased', total_purchased
  ) INTO v_gems
  FROM public.user_gems
  WHERE user_id = v_uid;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'bundle_id', bundle_id,
    'gems_granted', gems_granted,
    'amount_paid', amount_paid,
    'status', status,
    'created_at', created_at
  ) ORDER BY created_at), '[]'::JSONB)
  INTO v_purchases
  FROM public.purchases
  WHERE user_id = v_uid;

  RETURN pg_catalog.jsonb_build_object(
    'exported_at', pg_catalog.now(),
    'email', v_email,
    'player', v_player,
    'save', v_save,
    'gems', v_gems,
    'purchases', COALESCE(v_purchases, '[]'::JSONB)
  );
END;
$$;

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
  -- The rest follows the account: players, saves, gems, holds, activity, staff.
  -- purchases.user_id is ON DELETE SET NULL, so the sale stays and the person does not.
  DELETE FROM auth.users WHERE id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.touch_player_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touch_player_activity() TO authenticated;

REVOKE ALL ON FUNCTION public.log_played_match(BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_played_match(BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_growth_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_growth_stats() TO authenticated;

REVOKE ALL ON FUNCTION public.export_my_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_data() TO authenticated;

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;

-- ===========================================================================
-- Retention: house titles. The whole of supabase/migrations/20261107120000_retention_house_titles.sql,
-- verbatim, so a project that runs only this file ends in the same state
-- as one that runs the migrations through that file.
-- ===========================================================================

-- House titles. A signed-in player wears one title from a fixed list, or
-- clears it. The id is stored on their own players row. Clients cannot
-- write the table; this function is the only writer, it takes no user id,
-- and it spends a rate-limit window the caller cannot name.
--
-- Idempotent. One transaction, as `supabase db push` applies each file.

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS house_title TEXT;

CREATE OR REPLACE FUNCTION public.set_house_title(p_title TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_title        TEXT := pg_catalog.btrim(COALESCE(p_title, ''::text));
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
  v_max          INTEGER := 10;
  v_window       INTEGER := 60;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  -- Length first, then the allowlist. The list is the titles the client
  -- offers (src/lib/titles.js). Anything else is not a title.
  IF pg_catalog.char_length(v_title) > 24 THEN
    RAISE EXCEPTION 'unknown title' USING ERRCODE = '22023';
  END IF;
  IF v_title <> '' AND v_title NOT IN (
    'lucky', 'counsel', 'connected', 'too_old', 'seven',
    'regular', 'closing', 'upstairs', 'staff', 'last_call'
  ) THEN
    RAISE EXCEPTION 'unknown title' USING ERRCODE = '22023';
  END IF;

  -- Ten wears a minute. The action name is fixed here, never taken from the
  -- caller, so this cannot mint a rate_limits row for an arbitrary key.
  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = 'house_title'
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, 'house_title', pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
  ELSIF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = 'house_title';
  ELSIF v_count >= v_max THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  ELSE
    UPDATE public.rate_limits
    SET request_count = request_count + 1
    WHERE user_id = v_uid AND action_type = 'house_title';
  END IF;

  UPDATE public.players
  SET house_title = NULLIF(v_title, ''::text)
  WHERE user_id = v_uid;

  RETURN NULLIF(v_title, ''::text);
END;
$$;

REVOKE ALL ON FUNCTION public.set_house_title(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_house_title(TEXT) TO authenticated;

-- ===========================================================================
-- Social ladder. The whole of supabase/migrations/20261107130000_social_ladder.sql,
-- verbatim, so a project that runs only this file ends in the same state
-- as one that runs the migrations through that file.
-- ===========================================================================

-- Social ladder: a competitive rating, saved ghost decks, and friend challenges.
-- Idempotent. One transaction, as `supabase db push` applies each file.
--
-- The all-time trophy board stays what it is (lifetime wins and level). This
-- is a separate book. A client can ask for a ticket and can attest one
-- result on a ticket this server issued. It cannot send a rating, a delta,
-- or a user id. The rating change is computed here, clamped, rate-limited,
-- and applied to both players. Tables are not writable by client roles.
--
-- Shared links read challenge_preview, which returns a name, a tier and a
-- rating. No deck, no user id, no account column.

-- ---------------------------------------------------------------------------
-- Tables. RLS on, and no client grants: security-definer functions are the
-- only door. A policy without a revoke would still let PostgREST through.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ladder_players (
  user_id      UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  rating       INTEGER NOT NULL DEFAULT 1000,
  peak_rating  INTEGER NOT NULL DEFAULT 1000,
  season_id    TEXT NOT NULL,
  week_wins    INTEGER NOT NULL DEFAULT 0,
  week_losses  INTEGER NOT NULL DEFAULT 0,
  week_delta   INTEGER NOT NULL DEFAULT 0,
  day_gain     INTEGER NOT NULL DEFAULT 0,
  day_loss     INTEGER NOT NULL DEFAULT 0,
  day_key      DATE NOT NULL,
  wins         INTEGER NOT NULL DEFAULT 0,
  losses       INTEGER NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.ghost_decks (
  user_id    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  code       TEXT NOT NULL UNIQUE,
  deck       INTEGER[] NOT NULL,
  label      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.ladder_matches (
  id                 UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  challenger_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ghost_id           UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL,
  deck               INTEGER[] NOT NULL,
  rival_name         TEXT NOT NULL,
  label              TEXT NOT NULL,
  challenger_rating  INTEGER NOT NULL,
  ghost_rating       INTEGER NOT NULL,
  season_id          TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'open',
  won                BOOLEAN,
  delta              INTEGER,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  reported_at        TIMESTAMPTZ,
  CONSTRAINT ladder_matches_not_self CHECK (challenger_id <> ghost_id),
  CONSTRAINT ladder_matches_kind CHECK (kind IN ('queue', 'challenge')),
  CONSTRAINT ladder_matches_status CHECK (status IN ('open', 'reported', 'expired'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ladder_one_open_match
  ON public.ladder_matches (challenger_id) WHERE status = 'open';

CREATE INDEX IF NOT EXISTS ladder_players_rating_idx
  ON public.ladder_players (rating DESC);

ALTER TABLE public.ladder_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ghost_decks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ladder_matches ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ladder_players FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ghost_decks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ladder_matches FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Pure helpers. Invoker, empty search_path, no client grant. The numbers are
-- the same ones src/lib/social/ladder.js uses; check-migrations.sh pins both.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ladder_season_id(p_at TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.to_char(pg_catalog.timezone('utc', p_at), 'IYYY')
      || '-W'
      || pg_catalog.to_char(pg_catalog.timezone('utc', p_at), 'IW');
$$;

-- Halfway back to 1000, the Monday soft reset. Integer division, then clamp.
CREATE OR REPLACE FUNCTION public.ladder_soft(p_rating INTEGER)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT LEAST(2400, GREATEST(100, 1000 + (COALESCE(p_rating, 1000) - 1000) / 2));
$$;

CREATE OR REPLACE FUNCTION public.ladder_tier(p_rating INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN COALESCE(p_rating, 0) >= 2000 THEN 'All Night'
    WHEN p_rating >= 1800 THEN 'Last Call'
    WHEN p_rating >= 1650 THEN 'After Hours'
    WHEN p_rating >= 1500 THEN 'Back Booth'
    WHEN p_rating >= 1350 THEN 'Easy'
    WHEN p_rating >= 1200 THEN 'Regular'
    WHEN p_rating >= 1050 THEN 'Getting Handsy'
    ELSE 'Warming Up'
  END;
$$;

-- Elo, K = 24, clamped to ±32. Round half away from zero via numeric round.
CREATE OR REPLACE FUNCTION public.ladder_delta(p_own INTEGER, p_other INTEGER, p_won BOOLEAN)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT LEAST(32, GREATEST(-32, pg_catalog.round(
    24 * (
      (CASE WHEN p_won THEN 1 ELSE 0 END)::numeric
      - (1.0 / (1.0 + pg_catalog.power(10::numeric, (COALESCE(p_other, 1000) - COALESCE(p_own, 1000))::numeric / 400)))
    )
  )::integer));
$$;

-- ---------------------------------------------------------------------------
-- Rate limit for the social actions only. Same shape as check_rate_limit:
-- the window and the user come from the server, unknown actions are rejected,
-- and the row is keyed on auth.uid(). Not granted to clients; the public
-- functions below spend it themselves.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.social_rate_limit(p_action_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_max          INTEGER;
  v_window       INTEGER;
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  CASE p_action_type
    WHEN 'social_publish' THEN v_max := 6;  v_window := 3600;
    WHEN 'social_ticket'  THEN v_max := 8;  v_window := 600;
    WHEN 'social_result'  THEN v_max := 10; v_window := 600;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', pg_catalog.left(COALESCE(p_action_type, '<null>'::text), 40);
  END CASE;

  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = p_action_type
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, p_action_type, pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
    RETURN TRUE;
  END IF;

  IF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = p_action_type;
    RETURN TRUE;
  END IF;

  IF v_count >= v_max THEN
    RETURN FALSE;
  END IF;

  UPDATE public.rate_limits
  SET request_count = request_count + 1
  WHERE user_id = v_uid AND action_type = p_action_type;
  RETURN TRUE;
END;
$$;

-- Ensure a ladder row, roll the week and the day, return the rating now.
-- Locks the row. Callers lock the two players in uuid order.
CREATE OR REPLACE FUNCTION public.ladder_touch(p_uid UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
  v_day    DATE := (pg_catalog.timezone('utc', pg_catalog.now()))::date;
  v_row    public.ladder_players%ROWTYPE;
  v_rating INTEGER;
BEGIN
  INSERT INTO public.ladder_players (user_id, rating, peak_rating, season_id, day_key)
  VALUES (p_uid, 1000, 1000, v_season, v_day)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = p_uid FOR UPDATE;
  v_rating := v_row.rating;

  IF v_row.season_id IS DISTINCT FROM v_season THEN
    v_rating := public.ladder_soft(v_row.rating);
    UPDATE public.ladder_players SET
      rating = v_rating,
      season_id = v_season,
      week_wins = 0,
      week_losses = 0,
      week_delta = 0,
      day_gain = 0,
      day_loss = 0,
      day_key = v_day,
      updated_at = pg_catalog.now()
    WHERE user_id = p_uid;
  ELSIF v_row.day_key IS DISTINCT FROM v_day THEN
    UPDATE public.ladder_players SET
      day_gain = 0,
      day_loss = 0,
      day_key = v_day,
      updated_at = pg_catalog.now()
    WHERE user_id = p_uid;
  END IF;

  RETURN v_rating;
END;
$$;

-- Apply one side of a result. p_delta is the unclamped Elo step. Gains and
-- losses are each capped at 80 rating a day, so a forged streak and a pile-on
-- both run out of road. The win or the loss is counted either way.
CREATE OR REPLACE FUNCTION public.ladder_grant(p_uid UUID, p_delta INTEGER, p_won BOOLEAN)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row      public.ladder_players%ROWTYPE;
  v_applied  INTEGER := COALESCE(p_delta, 0);
  v_room     INTEGER;
  v_rating   INTEGER;
BEGIN
  PERFORM public.ladder_touch(p_uid);
  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = p_uid FOR UPDATE;

  IF v_applied > 32 THEN v_applied := 32; END IF;
  IF v_applied < -32 THEN v_applied := -32; END IF;

  IF v_applied > 0 THEN
    v_room := GREATEST(0, 80 - v_row.day_gain);
    IF v_applied > v_room THEN v_applied := v_room; END IF;
  ELSIF v_applied < 0 THEN
    v_room := GREATEST(0, 80 - v_row.day_loss);
    IF -v_applied > v_room THEN v_applied := -v_room; END IF;
  END IF;

  v_rating := LEAST(2400, GREATEST(100, v_row.rating + v_applied));
  -- The clamp at the floor or the ceiling can shrink what actually landed.
  v_applied := v_rating - v_row.rating;

  UPDATE public.ladder_players SET
    rating = v_rating,
    peak_rating = GREATEST(peak_rating, v_rating),
    week_wins = week_wins + (CASE WHEN p_won THEN 1 ELSE 0 END),
    week_losses = week_losses + (CASE WHEN p_won THEN 0 ELSE 1 END),
    week_delta = week_delta + v_applied,
    wins = wins + (CASE WHEN p_won THEN 1 ELSE 0 END),
    losses = losses + (CASE WHEN p_won THEN 0 ELSE 1 END),
    day_gain = day_gain + (CASE WHEN v_applied > 0 THEN v_applied ELSE 0 END),
    day_loss = day_loss + (CASE WHEN v_applied < 0 THEN -v_applied ELSE 0 END),
    updated_at = pg_catalog.now()
  WHERE user_id = p_uid;

  RETURN v_applied;
END;
$$;

CREATE OR REPLACE FUNCTION public.ladder_receipt(p_match_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_match public.ladder_matches%ROWTYPE;
  v_row   public.ladder_players%ROWTYPE;
BEGIN
  SELECT * INTO v_match FROM public.ladder_matches WHERE id = p_match_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = v_match.challenger_id;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'won', v_match.won,
    'delta', COALESCE(v_match.delta, 0),
    'rating', COALESCE(v_row.rating, 1000),
    'peak_rating', COALESCE(v_row.peak_rating, 1000),
    'tier', public.ladder_tier(COALESCE(v_row.rating, 1000)),
    'rival_name', v_match.rival_name,
    'week_wins', COALESCE(v_row.week_wins, 0),
    'week_losses', COALESCE(v_row.week_losses, 0),
    'week_delta', COALESCE(v_row.week_delta, 0),
    'wins', COALESCE(v_row.wins, 0),
    'losses', COALESCE(v_row.losses, 0),
    'season_id', COALESCE(v_row.season_id, public.ladder_season_id(pg_catalog.now()))
  );
END;
$$;

-- A ticket the client can deal. The deck is the snapshot on the match.
CREATE OR REPLACE FUNCTION public.ladder_ticket(p_match public.ladder_matches)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'ok', true,
    'match_id', p_match.id,
    'rival_name', p_match.rival_name,
    'label', p_match.label,
    'deck', pg_catalog.to_jsonb(p_match.deck),
    'rival_rating', p_match.ghost_rating,
    'your_rating', p_match.challenger_rating,
    'kind', p_match.kind
  );
$$;

CREATE OR REPLACE FUNCTION public.ladder_display_name(p_uid UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT username FROM public.players WHERE user_id = p_uid),
    'Player_' || pg_catalog.left(p_uid::text, 8)
  );
$$;

-- ---------------------------------------------------------------------------
-- The calls a signed-in player makes. Every one takes the account from
-- auth.uid(). None of them take a rating.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.my_social()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_row   public.ladder_players%ROWTYPE;
  v_code  TEXT;
  v_label TEXT;
  v_open  public.ladder_matches%ROWTYPE;
  v_day   DATE := (pg_catalog.timezone('utc', pg_catalog.now()))::date;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  PERFORM public.ladder_touch(v_uid);
  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = v_uid;
  SELECT code, label INTO v_code, v_label FROM public.ghost_decks WHERE user_id = v_uid;
  SELECT * INTO v_open FROM public.ladder_matches
  WHERE challenger_id = v_uid AND status = 'open'
  ORDER BY created_at DESC
  LIMIT 1;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'username', public.ladder_display_name(v_uid),
    'rating', v_row.rating,
    'peak_rating', v_row.peak_rating,
    'tier', public.ladder_tier(v_row.rating),
    'wins', v_row.wins,
    'losses', v_row.losses,
    'week_wins', v_row.week_wins,
    'week_losses', v_row.week_losses,
    'week_delta', v_row.week_delta,
    'season_id', v_row.season_id,
    'day_room', GREATEST(0, 80 - CASE WHEN v_row.day_key = v_day THEN v_row.day_gain ELSE 0 END),
    'code', v_code,
    'label', v_label,
    'open_match', CASE WHEN v_open.id IS NULL THEN NULL ELSE public.ladder_ticket(v_open) END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_ghost(p_deck INTEGER[], p_label TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_label TEXT := pg_catalog.btrim(COALESCE(p_label, ''::text));
  v_code  TEXT;
  v_try   INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  IF p_deck IS NULL OR pg_catalog.cardinality(p_deck) <> 10 THEN
    RAISE EXCEPTION 'Deck must be 10 cards' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_deck) AS d(card_id)
    WHERE d.card_id IS NULL OR d.card_id < 1 OR d.card_id > 200
  ) THEN
    RAISE EXCEPTION 'Deck must be 10 real cards' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_deck) AS d(card_id)
    GROUP BY d.card_id
    HAVING pg_catalog.count(*) > 2
  ) THEN
    RAISE EXCEPTION 'Two copies of a card is the house limit' USING ERRCODE = '22023';
  END IF;

  IF NOT public.social_rate_limit('social_publish') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;

  IF pg_catalog.char_length(v_label) < 2
     OR pg_catalog.char_length(v_label) > 24
     OR v_label !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    v_label := 'Saved deck';
  END IF;

  PERFORM public.ladder_touch(v_uid);

  SELECT code INTO v_code FROM public.ghost_decks WHERE user_id = v_uid FOR UPDATE;
  IF v_code IS NOT NULL THEN
    UPDATE public.ghost_decks
    SET deck = p_deck, label = v_label, updated_at = pg_catalog.now()
    WHERE user_id = v_uid;
  ELSE
    WHILE v_try < 5 AND v_code IS NULL LOOP
      v_try := v_try + 1;
      v_code := pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 10);
      BEGIN
        INSERT INTO public.ghost_decks (user_id, code, deck, label)
        VALUES (v_uid, v_code, p_deck, v_label);
      EXCEPTION WHEN unique_violation THEN
        -- The code collided, or a concurrent publish won the user_id.
        UPDATE public.ghost_decks
        SET deck = p_deck, label = v_label, updated_at = pg_catalog.now()
        WHERE user_id = v_uid
        RETURNING code INTO v_code;
      END;
    END LOOP;
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'Could not publish that deck' USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'code', v_code, 'label', v_label);
END;
$$;

-- Issue a ticket against one saved deck. p_kind is queue or challenge.
-- One open ticket at a time. Queue pairs stop at 3 reported fights a season;
-- a challenge link stops at 8 a day. The deck on the ticket is a copy.
CREATE OR REPLACE FUNCTION public.ladder_issue(p_ghost UUID, p_kind TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_ghost  public.ghost_decks%ROWTYPE;
  v_open   public.ladder_matches%ROWTYPE;
  v_season TEXT;
  v_my     INTEGER;
  v_their  INTEGER;
  v_n      INTEGER;
  v_match  public.ladder_matches%ROWTYPE;
  v_low    UUID;
  v_high   UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_ghost IS NULL OR p_ghost = v_uid THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self');
  END IF;
  IF p_kind NOT IN ('queue', 'challenge') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  -- A ticket that has sat for 45 minutes is over. Free the one-open slot.
  UPDATE public.ladder_matches
  SET status = 'expired'
  WHERE challenger_id = v_uid
    AND status = 'open'
    AND created_at <= pg_catalog.now() - INTERVAL '45 minutes';

  SELECT * INTO v_open FROM public.ladder_matches
  WHERE challenger_id = v_uid AND status = 'open'
  LIMIT 1;
  IF v_open.id IS NOT NULL THEN
    RETURN public.ladder_ticket(v_open) || pg_catalog.jsonb_build_object('reason', 'open');
  END IF;

  SELECT * INTO v_ghost FROM public.ghost_decks WHERE user_id = p_ghost;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  v_season := public.ladder_season_id(pg_catalog.now());
  IF p_kind = 'queue' THEN
    SELECT pg_catalog.count(*) INTO v_n FROM public.ladder_matches
    WHERE status = 'reported'
      AND season_id = v_season
      AND kind = 'queue'
      AND (
        (challenger_id = v_uid AND ghost_id = p_ghost)
        OR (challenger_id = p_ghost AND ghost_id = v_uid)
      );
    IF v_n >= 3 THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped');
    END IF;
  ELSE
    SELECT pg_catalog.count(*) INTO v_n FROM public.ladder_matches
    WHERE kind = 'challenge'
      AND created_at > pg_catalog.now() - INTERVAL '1 day'
      AND (
        (challenger_id = v_uid AND ghost_id = p_ghost)
        OR (challenger_id = p_ghost AND ghost_id = v_uid)
      );
    IF v_n >= 8 THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped');
    END IF;
  END IF;

  -- After the caps, so "you've fought enough" is not reported as a throttle.
  IF NOT public.social_rate_limit('social_ticket') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;

  -- Lock both ladder rows in uuid order before either rating is read.
  IF v_uid < p_ghost THEN
    v_low := v_uid; v_high := p_ghost;
  ELSE
    v_low := p_ghost; v_high := v_uid;
  END IF;
  PERFORM public.ladder_touch(v_low);
  PERFORM public.ladder_touch(v_high);
  SELECT rating INTO v_my FROM public.ladder_players WHERE user_id = v_uid;
  SELECT rating INTO v_their FROM public.ladder_players WHERE user_id = p_ghost;

  BEGIN
    INSERT INTO public.ladder_matches (
      challenger_id, ghost_id, kind, deck, rival_name, label,
      challenger_rating, ghost_rating, season_id
    ) VALUES (
      v_uid, p_ghost, p_kind, v_ghost.deck,
      public.ladder_display_name(p_ghost), v_ghost.label,
      v_my, v_their, v_season
    )
    RETURNING * INTO v_match;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_open FROM public.ladder_matches
    WHERE challenger_id = v_uid AND status = 'open'
    LIMIT 1;
    IF v_open.id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN public.ladder_ticket(v_open) || pg_catalog.jsonb_build_object('reason', 'open');
  END;

  RETURN public.ladder_ticket(v_match);
END;
$$;

CREATE OR REPLACE FUNCTION public.draw_ghost()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_season TEXT;
  v_ghost  UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  -- Resume beats a new draw, and it must not spend the ticket limit.
  IF EXISTS (
    SELECT 1 FROM public.ladder_matches
    WHERE challenger_id = v_uid AND status = 'open'
      AND created_at > pg_catalog.now() - INTERVAL '45 minutes'
  ) THEN
    RETURN public.ladder_issue(
      (SELECT ghost_id FROM public.ladder_matches
       WHERE challenger_id = v_uid AND status = 'open' LIMIT 1),
      'queue'
    );
  END IF;

  v_season := public.ladder_season_id(pg_catalog.now());
  SELECT g.user_id INTO v_ghost
  FROM public.ghost_decks g
  WHERE g.user_id <> v_uid
    AND (
      SELECT pg_catalog.count(*) FROM public.ladder_matches m
      WHERE m.status = 'reported'
        AND m.season_id = v_season
        AND m.kind = 'queue'
        AND (
          (m.challenger_id = v_uid AND m.ghost_id = g.user_id)
          OR (m.challenger_id = g.user_id AND m.ghost_id = v_uid)
        )
    ) < 3
  ORDER BY pg_catalog.random()
  LIMIT 1;

  IF v_ghost IS NULL THEN
    IF NOT public.social_rate_limit('social_ticket') THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'empty');
  END IF;

  RETURN public.ladder_issue(v_ghost, 'queue');
END;
$$;

CREATE OR REPLACE FUNCTION public.open_challenge(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_code  TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)));
  v_ghost UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT user_id INTO v_ghost FROM public.ghost_decks WHERE code = v_code;
  IF v_ghost IS NULL THEN
    IF NOT public.social_rate_limit('social_ticket') THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_ghost = v_uid THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self');
  END IF;

  RETURN public.ladder_issue(v_ghost, 'challenge');
END;
$$;

-- One attested result per ticket. p_forfeit forces a loss and skips the
-- short "a fight takes time" floor; a caller cannot combine it with a win.
-- A second call for a reported ticket returns the receipt it already stored.
CREATE OR REPLACE FUNCTION public.report_ladder_result(
  p_match_id UUID,
  p_won BOOLEAN,
  p_forfeit BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_match   public.ladder_matches%ROWTYPE;
  v_won     BOOLEAN;
  v_delta   INTEGER;
  v_theirs  INTEGER;
  v_applied INTEGER;
  v_low     UUID;
  v_high    UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_match_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_match FROM public.ladder_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND OR v_match.challenger_id <> v_uid THEN
    IF NOT public.social_rate_limit('social_result') THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_match.status = 'reported' THEN
    RETURN public.ladder_receipt(v_match.id);
  END IF;

  IF NOT public.social_rate_limit('social_result') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;

  IF v_match.status <> 'open' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'closed');
  END IF;

  -- A forfeit is a loss. The flag never upgrades a result into a win, so it
  -- cannot be used to skip the floor on a victory.
  v_won := COALESCE(p_won, false);
  IF COALESCE(p_forfeit, false) THEN
    v_won := false;
  ELSIF v_match.created_at > pg_catalog.now() - INTERVAL '8 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
  END IF;

  v_delta := public.ladder_delta(v_match.challenger_rating, v_match.ghost_rating, v_won);
  v_theirs := public.ladder_delta(v_match.ghost_rating, v_match.challenger_rating, NOT v_won);

  IF v_uid < v_match.ghost_id THEN
    v_low := v_uid; v_high := v_match.ghost_id;
  ELSE
    v_low := v_match.ghost_id; v_high := v_uid;
  END IF;
  PERFORM public.ladder_touch(v_low);
  PERFORM public.ladder_touch(v_high);

  IF v_uid = v_low THEN
    v_applied := public.ladder_grant(v_uid, v_delta, v_won);
    PERFORM public.ladder_grant(v_match.ghost_id, v_theirs, NOT v_won);
  ELSE
    PERFORM public.ladder_grant(v_match.ghost_id, v_theirs, NOT v_won);
    v_applied := public.ladder_grant(v_uid, v_delta, v_won);
  END IF;

  UPDATE public.ladder_matches SET
    status = 'reported',
    won = v_won,
    delta = v_applied,
    reported_at = pg_catalog.now()
  WHERE id = v_match.id;

  RETURN public.ladder_receipt(v_match.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.forfeit_open_match()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_id  UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  SELECT id INTO v_id FROM public.ladder_matches
  WHERE challenger_id = v_uid AND status = 'open'
  ORDER BY created_at DESC
  LIMIT 1;
  IF v_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  RETURN public.report_ladder_result(v_id, false, true);
END;
$$;

-- This week's board. A row whose season is older is shown as it will stand
-- after Monday's soft reset, with an empty week. No user id.
CREATE OR REPLACE FUNCTION public.weekly_board()
RETURNS TABLE (
  place BIGINT,
  username TEXT,
  rating INTEGER,
  tier TEXT,
  week_wins INTEGER,
  week_losses INTEGER,
  week_delta INTEGER,
  code TEXT,
  is_me BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  RETURN QUERY
  SELECT
    pg_catalog.rank() OVER (ORDER BY shown.rating DESC, shown.week_delta DESC, shown.username),
    shown.username,
    shown.rating,
    public.ladder_tier(shown.rating),
    shown.week_wins,
    shown.week_losses,
    shown.week_delta,
    shown.code,
    shown.is_me
  FROM (
    SELECT
      public.ladder_display_name(l.user_id) AS username,
      CASE WHEN l.season_id = v_season THEN l.rating ELSE public.ladder_soft(l.rating) END AS rating,
      CASE WHEN l.season_id = v_season THEN l.week_wins ELSE 0 END AS week_wins,
      CASE WHEN l.season_id = v_season THEN l.week_losses ELSE 0 END AS week_losses,
      CASE WHEN l.season_id = v_season THEN l.week_delta ELSE 0 END AS week_delta,
      g.code,
      COALESCE(l.user_id = auth.uid(), false) AS is_me
    FROM public.ladder_players l
    LEFT JOIN public.ghost_decks g ON g.user_id = l.user_id
  ) shown
  ORDER BY shown.rating DESC, shown.week_delta DESC, shown.username
  LIMIT 50;
END;
$$;

-- Another player's public card, looked up by their challenge code.
-- No deck and no user id: the deck arrives only on a ticket.
CREATE OR REPLACE FUNCTION public.public_card(p_code TEXT)
RETURNS TABLE (
  username TEXT,
  tier TEXT,
  rating INTEGER,
  peak_rating INTEGER,
  wins INTEGER,
  losses INTEGER,
  week_wins INTEGER,
  week_losses INTEGER,
  week_delta INTEGER,
  label TEXT,
  is_me BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_code TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)));
  v_uid  UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN;
  END IF;

  SELECT user_id INTO v_uid FROM public.ghost_decks WHERE code = v_code;
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    public.ladder_display_name(v_uid),
    public.ladder_tier(CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.rating ELSE public.ladder_soft(l.rating) END),
    CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.rating ELSE public.ladder_soft(l.rating) END,
    l.peak_rating,
    l.wins,
    l.losses,
    CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.week_wins ELSE 0 END,
    CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.week_losses ELSE 0 END,
    CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.week_delta ELSE 0 END,
    g.label,
    COALESCE(v_uid = auth.uid(), false)
  FROM public.ladder_players l
  JOIN public.ghost_decks g ON g.user_id = l.user_id
  WHERE l.user_id = v_uid;
END;
$$;

-- What a shared link may say before anyone is signed in. Safe for a preview:
-- a display name, a tier, a rating. Nothing else.
CREATE OR REPLACE FUNCTION public.challenge_preview(p_code TEXT)
RETURNS TABLE (
  username TEXT,
  tier TEXT,
  rating INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_code TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)));
  v_uid  UUID;
BEGIN
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN;
  END IF;
  SELECT user_id INTO v_uid FROM public.ghost_decks WHERE code = v_code;
  IF v_uid IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT
    public.ladder_display_name(v_uid),
    public.ladder_tier(CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.rating ELSE public.ladder_soft(l.rating) END),
    CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.rating ELSE public.ladder_soft(l.rating) END
  FROM public.ladder_players l
  WHERE l.user_id = v_uid;
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants. Default privileges hand every new function to anon directly.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.ladder_season_id(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_soft(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_tier(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_delta(INTEGER, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.social_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_touch(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_grant(UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_receipt(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_ticket(public.ladder_matches) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_display_name(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_issue(UUID, TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.my_social() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_social() TO authenticated;

REVOKE ALL ON FUNCTION public.publish_ghost(INTEGER[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_ghost(INTEGER[], TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.draw_ghost() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.draw_ghost() TO authenticated;

REVOKE ALL ON FUNCTION public.open_challenge(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_challenge(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_ladder_result(UUID, BOOLEAN, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.forfeit_open_match() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forfeit_open_match() TO authenticated;

REVOKE ALL ON FUNCTION public.weekly_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.weekly_board() TO authenticated;

REVOKE ALL ON FUNCTION public.public_card(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.public_card(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.challenge_preview(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.challenge_preview(TEXT) TO anon, authenticated;

-- ===========================================================================
-- The back room. The whole of supabase/migrations/20261107140000_social_room.sql,
-- verbatim, so a project that runs only this file ends in the same state
-- as one that runs the migrations through that file.
-- ===========================================================================

-- The back room: follows, gangs, a weekly cup, taunts, fight slips,
-- a rival, a week-end ribbon, reports, and a referral.
-- One transaction. Clients never write the tables. Ratings still move only
-- inside these functions. Shared slips return no deck and no user id.

ALTER TABLE public.ladder_players ADD COLUMN IF NOT EXISTS ribbon TEXT;
ALTER TABLE public.ladder_players ADD COLUMN IF NOT EXISTS ribbon_season TEXT;
ALTER TABLE public.ladder_players ADD COLUMN IF NOT EXISTS referral_code TEXT;
ALTER TABLE public.ladder_players ADD COLUMN IF NOT EXISTS rival_id UUID;

ALTER TABLE public.ghost_decks ADD COLUMN IF NOT EXISTS greeting SMALLINT;
ALTER TABLE public.ladder_matches ADD COLUMN IF NOT EXISTS taunt SMALLINT;

ALTER TABLE public.ladder_matches DROP CONSTRAINT IF EXISTS ladder_matches_kind;
ALTER TABLE public.ladder_matches
  ADD CONSTRAINT ladder_matches_kind CHECK (kind IN ('queue', 'challenge', 'cup'));

CREATE UNIQUE INDEX IF NOT EXISTS ladder_players_referral_code_idx
  ON public.ladder_players (referral_code) WHERE referral_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.follows (
  follower   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  followee   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (follower, followee),
  CONSTRAINT follows_not_self CHECK (follower <> followee)
);

CREATE TABLE IF NOT EXISTS public.gangs (
  id         UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  name       TEXT NOT NULL,
  tag        TEXT NOT NULL UNIQUE,
  founder    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.gang_members (
  user_id   UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  gang_id   UUID NOT NULL REFERENCES public.gangs(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.cup_entries (
  season_id TEXT NOT NULL,
  user_id   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entered_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (season_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.player_reports (
  id         UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  reporter   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  day_key    DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT player_reports_reason CHECK (reason IN ('name', 'cheat', 'spam')),
  CONSTRAINT player_reports_not_self CHECK (reporter <> target),
  UNIQUE (reporter, target, reason, day_key)
);

CREATE TABLE IF NOT EXISTS public.referrals (
  referee    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  referrer   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  season_id  TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT referrals_not_self CHECK (referee <> referrer)
);

ALTER TABLE public.follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gangs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gang_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cup_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.follows FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.gangs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.gang_members FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.cup_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.player_reports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.referrals FROM PUBLIC, anon, authenticated;

-- Same limiter as before, with the back-room actions added. Unknown actions
-- still raise, and the window is still the server's.
CREATE OR REPLACE FUNCTION public.social_rate_limit(p_action_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_max          INTEGER;
  v_window       INTEGER;
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  CASE p_action_type
    WHEN 'social_publish' THEN v_max := 6;  v_window := 3600;
    WHEN 'social_ticket'  THEN v_max := 8;  v_window := 600;
    WHEN 'social_result'  THEN v_max := 10; v_window := 600;
    WHEN 'social_follow'  THEN v_max := 20; v_window := 3600;
    WHEN 'social_gang'    THEN v_max := 6;  v_window := 3600;
    WHEN 'social_cup'     THEN v_max := 8;  v_window := 600;
    WHEN 'social_taunt'   THEN v_max := 12; v_window := 600;
    WHEN 'social_report'  THEN v_max := 5;  v_window := 86400;
    WHEN 'social_refer'   THEN v_max := 4;  v_window := 86400;
    WHEN 'social_rival'   THEN v_max := 10; v_window := 3600;
    WHEN 'social_lineup'  THEN v_max := 20; v_window := 600;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', pg_catalog.left(COALESCE(p_action_type, '<null>'::text), 40);
  END CASE;

  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = p_action_type
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, p_action_type, pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
    RETURN TRUE;
  END IF;

  IF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = p_action_type;
    RETURN TRUE;
  END IF;

  IF v_count >= v_max THEN
    RETURN FALSE;
  END IF;

  UPDATE public.rate_limits
  SET request_count = request_count + 1
  WHERE user_id = v_uid AND action_type = p_action_type;
  RETURN TRUE;
END;
$$;

-- Week rollover now leaves a ribbon, and every player gets a referral code.
CREATE OR REPLACE FUNCTION public.ladder_touch(p_uid UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
  v_day    DATE := (pg_catalog.timezone('utc', pg_catalog.now()))::date;
  v_row    public.ladder_players%ROWTYPE;
  v_rating INTEGER;
  v_place  INTEGER;
  v_ribbon TEXT;
  v_try    INTEGER := 0;
  v_code   TEXT;
BEGIN
  INSERT INTO public.ladder_players (user_id, rating, peak_rating, season_id, day_key)
  VALUES (p_uid, 1000, 1000, v_season, v_day)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = p_uid FOR UPDATE;
  v_rating := v_row.rating;

  IF v_row.referral_code IS NULL THEN
    WHILE v_try < 5 AND v_code IS NULL LOOP
      v_try := v_try + 1;
      v_code := pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 10);
      BEGIN
        UPDATE public.ladder_players
        SET referral_code = v_code
        WHERE user_id = p_uid AND referral_code IS NULL;
      EXCEPTION WHEN unique_violation THEN
        v_code := NULL;
      END;
    END LOOP;
  END IF;

  IF v_row.season_id IS DISTINCT FROM v_season THEN
    IF (COALESCE(v_row.week_wins, 0) + COALESCE(v_row.week_losses, 0)) > 0
       AND v_row.ribbon_season IS DISTINCT FROM v_row.season_id THEN
      SELECT 1 + pg_catalog.count(*) INTO v_place
      FROM public.ladder_players o
      WHERE o.season_id = v_row.season_id
        AND o.user_id <> p_uid
        AND (o.week_wins + o.week_losses) > 0
        AND (
          o.week_delta > v_row.week_delta
          OR (o.week_delta = v_row.week_delta AND o.rating > v_row.rating)
        );
      v_ribbon := CASE
        WHEN v_place = 1 THEN 'Top stool'
        WHEN v_place <= 3 THEN 'On the podium'
        WHEN v_place <= 10 THEN 'Trouble'
        ELSE 'Showed up'
      END;
    END IF;

    v_rating := public.ladder_soft(v_row.rating);
    UPDATE public.ladder_players SET
      rating = v_rating,
      season_id = v_season,
      week_wins = 0,
      week_losses = 0,
      week_delta = 0,
      day_gain = 0,
      day_loss = 0,
      day_key = v_day,
      ribbon = COALESCE(v_ribbon, ribbon),
      ribbon_season = CASE WHEN v_ribbon IS NOT NULL THEN v_row.season_id ELSE ribbon_season END,
      updated_at = pg_catalog.now()
    WHERE user_id = p_uid;
  ELSIF v_row.day_key IS DISTINCT FROM v_day THEN
    UPDATE public.ladder_players SET
      day_gain = 0,
      day_loss = 0,
      day_key = v_day,
      updated_at = pg_catalog.now()
    WHERE user_id = p_uid;
  END IF;

  RETURN v_rating;
END;
$$;

-- A rating gift that is not a win and not a loss. The daily gain cap still applies.
CREATE OR REPLACE FUNCTION public.ladder_bonus(p_uid UUID, p_amount INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row     public.ladder_players%ROWTYPE;
  v_applied INTEGER := LEAST(GREATEST(COALESCE(p_amount, 0), 0), 15);
  v_room    INTEGER;
  v_rating  INTEGER;
BEGIN
  PERFORM public.ladder_touch(p_uid);
  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = p_uid FOR UPDATE;
  v_room := GREATEST(0, 80 - v_row.day_gain);
  IF v_applied > v_room THEN v_applied := v_room; END IF;
  v_rating := LEAST(2400, GREATEST(100, v_row.rating + v_applied));
  v_applied := v_rating - v_row.rating;
  UPDATE public.ladder_players SET
    rating = v_rating,
    peak_rating = GREATEST(peak_rating, v_rating),
    day_gain = day_gain + (CASE WHEN v_applied > 0 THEN v_applied ELSE 0 END),
    updated_at = pg_catalog.now()
  WHERE user_id = p_uid;
  RETURN v_applied;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_ghost(p_code TEXT)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT user_id FROM public.ghost_decks
  WHERE code = pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)))
$$;

-- ---------------------------------------------------------------------------
-- Follows
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.follow_player(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_who UUID;
  v_n   INTEGER;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  v_who := public.resolve_ghost(p_code);
  IF v_who IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  IF v_who = v_uid THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self'); END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM public.follows WHERE follower = v_uid;
  IF v_n >= 40 THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped'); END IF;
  IF NOT public.social_rate_limit('social_follow') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  INSERT INTO public.follows (follower, followee) VALUES (v_uid, v_who)
  ON CONFLICT DO NOTHING;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.unfollow_player(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_who UUID;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  v_who := public.resolve_ghost(p_code);
  IF v_who IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  DELETE FROM public.follows WHERE follower = v_uid AND followee = v_who;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_follows()
RETURNS TABLE (
  username TEXT,
  rating INTEGER,
  tier TEXT,
  code TEXT,
  week_wins INTEGER,
  week_losses INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  RETURN QUERY
  SELECT
    public.ladder_display_name(f.followee),
    CASE WHEN l.season_id = v_season THEN l.rating ELSE public.ladder_soft(l.rating) END,
    public.ladder_tier(CASE WHEN l.season_id = v_season THEN l.rating ELSE public.ladder_soft(l.rating) END),
    g.code,
    CASE WHEN l.season_id = v_season THEN l.week_wins ELSE 0 END,
    CASE WHEN l.season_id = v_season THEN l.week_losses ELSE 0 END
  FROM public.follows f
  JOIN public.ladder_players l ON l.user_id = f.followee
  LEFT JOIN public.ghost_decks g ON g.user_id = f.followee
  WHERE f.follower = auth.uid()
  ORDER BY l.rating DESC
  LIMIT 40;
END;
$$;

-- ---------------------------------------------------------------------------
-- Gangs
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_gang(p_name TEXT, p_tag TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_name TEXT := pg_catalog.btrim(COALESCE(p_name, ''::text));
  v_tag  TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_tag, ''::text)));
  v_id   UUID;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF pg_catalog.char_length(v_name) < 3 OR pg_catalog.char_length(v_name) > 20
     OR v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    RAISE EXCEPTION 'Gang name must be 3 to 20 ordinary characters' USING ERRCODE = '22023';
  END IF;
  IF v_tag !~ '^[A-Z]{3,4}$' THEN
    RAISE EXCEPTION 'Gang tag must be 3 or 4 letters' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.gang_members WHERE user_id = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'in');
  END IF;
  IF NOT public.social_rate_limit('social_gang') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  BEGIN
    INSERT INTO public.gangs (name, tag, founder) VALUES (v_name, v_tag, v_uid) RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'taken');
  END;
  INSERT INTO public.gang_members (user_id, gang_id) VALUES (v_uid, v_id);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'tag', v_tag, 'name', v_name);
END;
$$;

CREATE OR REPLACE FUNCTION public.join_gang(p_tag TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_tag TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_tag, ''::text)));
  v_gang public.gangs%ROWTYPE;
  v_n INTEGER;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF v_tag !~ '^[A-Z]{3,4}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF EXISTS (SELECT 1 FROM public.gang_members WHERE user_id = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'in');
  END IF;
  SELECT * INTO v_gang FROM public.gangs WHERE tag = v_tag FOR UPDATE;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM public.gang_members WHERE gang_id = v_gang.id;
  IF v_n >= 12 THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped'); END IF;
  IF NOT public.social_rate_limit('social_gang') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  INSERT INTO public.gang_members (user_id, gang_id) VALUES (v_uid, v_gang.id);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'tag', v_gang.tag, 'name', v_gang.name);
END;
$$;

CREATE OR REPLACE FUNCTION public.leave_gang()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_gang UUID;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  SELECT gang_id INTO v_gang FROM public.gang_members WHERE user_id = v_uid;
  IF v_gang IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  DELETE FROM public.gang_members WHERE user_id = v_uid;
  IF NOT EXISTS (SELECT 1 FROM public.gang_members WHERE gang_id = v_gang) THEN
    DELETE FROM public.gangs WHERE id = v_gang;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.gang_board()
RETURNS TABLE (
  place BIGINT,
  tag TEXT,
  name TEXT,
  members INTEGER,
  rating INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  RETURN QUERY
  SELECT
    pg_catalog.rank() OVER (ORDER BY shown.rating DESC, shown.tag),
    shown.tag,
    shown.name,
    shown.members,
    shown.rating
  FROM (
    SELECT
      g.tag,
      g.name,
      pg_catalog.count(m.user_id)::INTEGER AS members,
      COALESCE(pg_catalog.sum(
        CASE WHEN l.season_id = v_season THEN l.rating ELSE public.ladder_soft(l.rating) END
      ), 0)::INTEGER AS rating
    FROM public.gangs g
    JOIN public.gang_members m ON m.gang_id = g.id
    LEFT JOIN public.ladder_players l ON l.user_id = m.user_id
    GROUP BY g.id, g.tag, g.name
  ) shown
  ORDER BY shown.rating DESC, shown.tag
  LIMIT 30;
END;
$$;

-- ---------------------------------------------------------------------------
-- Weekly cup. Three pairings against other entrants' decks.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enter_cup()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_season TEXT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ghost_decks WHERE user_id = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deck');
  END IF;
  IF NOT public.social_rate_limit('social_cup') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  PERFORM public.ladder_touch(v_uid);
  v_season := public.ladder_season_id(pg_catalog.now());
  INSERT INTO public.cup_entries (season_id, user_id) VALUES (v_season, v_uid)
  ON CONFLICT DO NOTHING;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'season_id', v_season);
END;
$$;

CREATE OR REPLACE FUNCTION public.draw_cup()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_season TEXT;
  v_open public.ladder_matches%ROWTYPE;
  v_played INTEGER;
  v_opp UUID;
  v_my INTEGER;
  v_their INTEGER;
  v_ghost public.ghost_decks%ROWTYPE;
  v_match public.ladder_matches%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  v_season := public.ladder_season_id(pg_catalog.now());
  IF NOT EXISTS (SELECT 1 FROM public.cup_entries WHERE season_id = v_season AND user_id = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  UPDATE public.ladder_matches SET status = 'expired'
  WHERE challenger_id = v_uid AND status = 'open'
    AND created_at <= pg_catalog.now() - INTERVAL '45 minutes';

  SELECT * INTO v_open FROM public.ladder_matches
  WHERE challenger_id = v_uid AND status = 'open' LIMIT 1;
  IF v_open.id IS NOT NULL THEN
    RETURN public.ladder_ticket(v_open) || pg_catalog.jsonb_build_object('reason', 'open');
  END IF;

  SELECT pg_catalog.count(*) INTO v_played FROM public.ladder_matches
  WHERE status = 'reported' AND kind = 'cup' AND season_id = v_season AND challenger_id = v_uid;
  IF v_played >= 3 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped');
  END IF;

  SELECT g.user_id INTO v_opp
  FROM public.cup_entries e
  JOIN public.ghost_decks g ON g.user_id = e.user_id
  JOIN public.ladder_players l ON l.user_id = e.user_id
  WHERE e.season_id = v_season
    AND e.user_id <> v_uid
    AND NOT EXISTS (
      SELECT 1 FROM public.ladder_matches m
      WHERE m.kind = 'cup' AND m.season_id = v_season AND m.status = 'reported'
        AND (
          (m.challenger_id = v_uid AND m.ghost_id = e.user_id)
          OR (m.challenger_id = e.user_id AND m.ghost_id = v_uid)
        )
    )
  ORDER BY pg_catalog.abs(l.rating - (SELECT rating FROM public.ladder_players WHERE user_id = v_uid)), e.user_id
  LIMIT 1;

  IF v_opp IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'empty');
  END IF;

  IF NOT public.social_rate_limit('social_cup') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;

  PERFORM public.ladder_touch(LEAST(v_uid, v_opp));
  PERFORM public.ladder_touch(GREATEST(v_uid, v_opp));
  SELECT rating INTO v_my FROM public.ladder_players WHERE user_id = v_uid;
  SELECT rating INTO v_their FROM public.ladder_players WHERE user_id = v_opp;
  SELECT * INTO v_ghost FROM public.ghost_decks WHERE user_id = v_opp;

  BEGIN
    INSERT INTO public.ladder_matches (
      challenger_id, ghost_id, kind, deck, rival_name, label,
      challenger_rating, ghost_rating, season_id
    ) VALUES (
      v_uid, v_opp, 'cup', v_ghost.deck,
      public.ladder_display_name(v_opp), v_ghost.label,
      v_my, v_their, v_season
    ) RETURNING * INTO v_match;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_open FROM public.ladder_matches
    WHERE challenger_id = v_uid AND status = 'open' LIMIT 1;
    IF v_open.id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
    END IF;
    RETURN public.ladder_ticket(v_open) || pg_catalog.jsonb_build_object('reason', 'open');
  END;

  RETURN public.ladder_ticket(v_match);
END;
$$;

CREATE OR REPLACE FUNCTION public.cup_table()
RETURNS TABLE (
  place BIGINT,
  username TEXT,
  wins INTEGER,
  played INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_season TEXT := public.ladder_season_id(pg_catalog.now());
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  RETURN QUERY
  SELECT
    pg_catalog.rank() OVER (ORDER BY shown.wins DESC, shown.played DESC, shown.username),
    shown.username,
    shown.wins,
    shown.played
  FROM (
    SELECT
      public.ladder_display_name(e.user_id) AS username,
      (
        SELECT pg_catalog.count(*)::INTEGER FROM public.ladder_matches m
        WHERE m.kind = 'cup' AND m.season_id = v_season AND m.status = 'reported'
          AND (
            (m.challenger_id = e.user_id AND m.won)
            OR (m.ghost_id = e.user_id AND NOT m.won)
          )
      ) AS wins,
      (
        SELECT pg_catalog.count(*)::INTEGER FROM public.ladder_matches m
        WHERE m.kind = 'cup' AND m.season_id = v_season AND m.status = 'reported'
          AND (m.challenger_id = e.user_id OR m.ghost_id = e.user_id)
      ) AS played
    FROM public.cup_entries e
    WHERE e.season_id = v_season
  ) shown
  ORDER BY shown.wins DESC, shown.played DESC, shown.username
  LIMIT 40;
END;
$$;

-- ---------------------------------------------------------------------------
-- Taunts, rival, lineup, reports, referral, the room summary, the public slip
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_greeting(p_taunt INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF p_taunt IS NULL OR p_taunt < 1 OR p_taunt > 8 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ghost_decks WHERE user_id = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deck');
  END IF;
  IF NOT public.social_rate_limit('social_taunt') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  UPDATE public.ghost_decks SET greeting = p_taunt WHERE user_id = v_uid;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'taunt', p_taunt);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_match_taunt(p_match_id UUID, p_taunt INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF p_taunt IS NULL OR p_taunt < 1 OR p_taunt > 8 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.social_rate_limit('social_taunt') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  UPDATE public.ladder_matches
  SET taunt = p_taunt
  WHERE id = p_match_id AND challenger_id = v_uid AND status = 'reported' AND taunt IS NULL;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'closed');
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'taunt', p_taunt);
END;
$$;

CREATE OR REPLACE FUNCTION public.match_aside(p_match_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_ghost UUID;
  v_greet SMALLINT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  SELECT ghost_id INTO v_ghost FROM public.ladder_matches
  WHERE id = p_match_id AND challenger_id = v_uid;
  IF v_ghost IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  SELECT greeting INTO v_greet FROM public.ghost_decks WHERE user_id = v_ghost;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'greeting', v_greet);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_rival(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_who UUID;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF p_code IS NULL OR pg_catalog.btrim(p_code) = '' THEN
    UPDATE public.ladder_players SET rival_id = NULL WHERE user_id = v_uid;
    RETURN pg_catalog.jsonb_build_object('ok', true, 'cleared', true);
  END IF;
  v_who := public.resolve_ghost(p_code);
  IF v_who IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  IF v_who = v_uid THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self'); END IF;
  IF NOT public.social_rate_limit('social_rival') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  PERFORM public.ladder_touch(v_uid);
  UPDATE public.ladder_players SET rival_id = v_who WHERE user_id = v_uid;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.lineup(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_deck INTEGER[];
  v_name TEXT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF NOT public.social_rate_limit('social_lineup') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  SELECT deck INTO v_deck FROM public.ghost_decks WHERE code = pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)));
  IF v_deck IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  v_name := public.ladder_display_name(public.resolve_ghost(p_code));
  RETURN pg_catalog.jsonb_build_object('ok', true, 'deck', pg_catalog.to_jsonb(v_deck), 'username', v_name);
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_report(p_code TEXT, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_who UUID;
  v_reason TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_reason, ''::text)));
  v_day DATE := (pg_catalog.timezone('utc', pg_catalog.now()))::date;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF v_reason NOT IN ('name', 'cheat', 'spam') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  v_who := public.resolve_ghost(p_code);
  IF v_who IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  IF v_who = v_uid THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self'); END IF;
  IF NOT public.social_rate_limit('social_report') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  INSERT INTO public.player_reports (reporter, target, reason, day_key)
  VALUES (v_uid, v_who, v_reason, v_day)
  ON CONFLICT DO NOTHING;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.redeem_referral(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_code TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)));
  v_who UUID;
  v_season TEXT;
  v_n INTEGER;
  v_mine INTEGER := 0;
  v_theirs INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF EXISTS (SELECT 1 FROM public.referrals WHERE referee = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'used');
  END IF;
  SELECT user_id INTO v_who FROM public.ladder_players WHERE referral_code = v_code;
  IF v_who IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  IF v_who = v_uid THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self'); END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ladder_matches
    WHERE challenger_id = v_uid AND status = 'reported'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'play');
  END IF;
  IF NOT public.social_rate_limit('social_refer') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  v_season := public.ladder_season_id(pg_catalog.now());
  SELECT pg_catalog.count(*) INTO v_n FROM public.referrals
  WHERE referrer = v_who AND season_id = v_season;
  INSERT INTO public.referrals (referee, referrer, season_id) VALUES (v_uid, v_who, v_season);
  v_mine := public.ladder_bonus(v_uid, 15);
  IF v_n < 5 THEN
    v_theirs := public.ladder_bonus(v_who, 15);
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'bonus', v_mine, 'theirs', v_theirs);
END;
$$;

CREATE OR REPLACE FUNCTION public.my_room()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.ladder_players%ROWTYPE;
  v_gang_name TEXT;
  v_gang_tag TEXT;
  v_members INTEGER;
  v_rival UUID;
  v_hw INTEGER := 0;
  v_hl INTEGER := 0;
  v_season TEXT;
  v_cup_in BOOLEAN;
  v_cup_played INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  PERFORM public.ladder_touch(v_uid);
  SELECT * INTO v_row FROM public.ladder_players WHERE user_id = v_uid;
  SELECT g.name, g.tag INTO v_gang_name, v_gang_tag
  FROM public.gang_members m JOIN public.gangs g ON g.id = m.gang_id
  WHERE m.user_id = v_uid;
  IF v_gang_tag IS NOT NULL THEN
    SELECT pg_catalog.count(*) INTO v_members FROM public.gang_members m
    JOIN public.gangs g ON g.id = m.gang_id WHERE g.tag = v_gang_tag;
  END IF;
  v_rival := v_row.rival_id;
  IF v_rival IS NOT NULL THEN
    SELECT
      pg_catalog.count(*) FILTER (
        WHERE (challenger_id = v_uid AND ghost_id = v_rival AND won)
           OR (challenger_id = v_rival AND ghost_id = v_uid AND NOT won)
      ),
      pg_catalog.count(*) FILTER (
        WHERE (challenger_id = v_uid AND ghost_id = v_rival AND NOT won)
           OR (challenger_id = v_rival AND ghost_id = v_uid AND won)
      )
    INTO v_hw, v_hl
    FROM public.ladder_matches
    WHERE status = 'reported'
      AND (
        (challenger_id = v_uid AND ghost_id = v_rival)
        OR (challenger_id = v_rival AND ghost_id = v_uid)
      );
  END IF;
  v_season := public.ladder_season_id(pg_catalog.now());
  v_cup_in := EXISTS (SELECT 1 FROM public.cup_entries WHERE season_id = v_season AND user_id = v_uid);
  SELECT pg_catalog.count(*) INTO v_cup_played FROM public.ladder_matches
  WHERE kind = 'cup' AND season_id = v_season AND status = 'reported' AND challenger_id = v_uid;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'ribbon', v_row.ribbon,
    'ribbon_season', v_row.ribbon_season,
    'referral_code', v_row.referral_code,
    'greeting', (SELECT greeting FROM public.ghost_decks WHERE user_id = v_uid),
    'gang', CASE WHEN v_gang_tag IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object(
      'name', v_gang_name, 'tag', v_gang_tag, 'members', v_members
    ) END,
    'rival', CASE WHEN v_rival IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object(
      'username', public.ladder_display_name(v_rival),
      'code', (SELECT code FROM public.ghost_decks WHERE user_id = v_rival),
      'wins', v_hw,
      'losses', v_hl
    ) END,
    'cup', pg_catalog.jsonb_build_object('entered', v_cup_in, 'played', v_cup_played),
    'follows', (SELECT pg_catalog.count(*) FROM public.follows WHERE follower = v_uid)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.slip_preview(p_id UUID)
RETURNS TABLE (
  username TEXT,
  rival_name TEXT,
  won BOOLEAN,
  tier TEXT,
  taunt SMALLINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT
    public.ladder_display_name(m.challenger_id),
    m.rival_name,
    m.won,
    public.ladder_tier(m.challenger_rating),
    m.taunt
  FROM public.ladder_matches m
  WHERE m.id = p_id AND m.status = 'reported';
END;
$$;

REVOKE ALL ON FUNCTION public.social_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_touch(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ladder_bonus(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_ghost(TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.follow_player(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.follow_player(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.unfollow_player(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unfollow_player(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.list_follows() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_follows() TO authenticated;

REVOKE ALL ON FUNCTION public.create_gang(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_gang(TEXT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.join_gang(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_gang(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.leave_gang() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_gang() TO authenticated;
REVOKE ALL ON FUNCTION public.gang_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gang_board() TO authenticated;

REVOKE ALL ON FUNCTION public.enter_cup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enter_cup() TO authenticated;
REVOKE ALL ON FUNCTION public.draw_cup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.draw_cup() TO authenticated;
REVOKE ALL ON FUNCTION public.cup_table() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cup_table() TO authenticated;

REVOKE ALL ON FUNCTION public.set_greeting(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_greeting(INTEGER) TO authenticated;
REVOKE ALL ON FUNCTION public.set_match_taunt(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_match_taunt(UUID, INTEGER) TO authenticated;
REVOKE ALL ON FUNCTION public.match_aside(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_aside(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.set_rival(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_rival(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.lineup(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lineup(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.submit_report(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_report(TEXT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.redeem_referral(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_referral(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.my_room() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_room() TO authenticated;

REVOKE ALL ON FUNCTION public.slip_preview(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.slip_preview(UUID) TO anon, authenticated;

-- ===========================================================================
-- Retention marks. The whole of supabase/migrations/20261107160000_retention_marks.sql,
-- verbatim, so a project that runs only this file ends in the same state
-- as one that runs the migrations through that file.
-- ===========================================================================

-- Permanent retention marks: plaques, level-track claims, story chapters,
-- and starred sets. The account records that a mark was taken. The coins
-- still live in the save. Weekly and daily gifts are not marks: their ids
-- would be a new string every period.
--
-- Idempotent. One transaction.

CREATE TABLE IF NOT EXISTS public.retention_marks (
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  mark       TEXT NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, mark)
);

ALTER TABLE public.retention_marks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.retention_marks FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_retention_mark(p_mark TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_mark         TEXT := pg_catalog.btrim(COALESCE(p_mark, ''::text));
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
  v_max          INTEGER := 20;
  v_window       INTEGER := 60;
  v_inserted     TEXT := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  IF pg_catalog.char_length(v_mark) > 40
     OR v_mark NOT IN (
       'plaque_10', 'plaque_25', 'plaque_50',
       'level_2', 'level_3', 'level_5', 'level_8', 'level_10',
       'level_15', 'level_20', 'level_25', 'level_35', 'level_50',
       'story_first_round', 'story_lock_in', 'story_chucks_crew',
       'star_common', 'star_uncommon', 'star_rare', 'star_epic', 'star_legendary'
     ) THEN
    RAISE EXCEPTION 'unknown mark' USING ERRCODE = '22023';
  END IF;

  -- Twenty marks a minute. The action name is fixed here.
  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = 'retention_mark'
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, 'retention_mark', pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
  ELSIF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = 'retention_mark';
  ELSIF v_count >= v_max THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  ELSE
    UPDATE public.rate_limits
    SET request_count = request_count + 1
    WHERE user_id = v_uid AND action_type = 'retention_mark';
  END IF;

  INSERT INTO public.retention_marks (user_id, mark, claimed_at)
  VALUES (v_uid, v_mark, pg_catalog.now())
  ON CONFLICT (user_id, mark) DO NOTHING
  RETURNING mark INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_retention_mark(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_retention_mark(TEXT) TO authenticated;

COMMIT;
