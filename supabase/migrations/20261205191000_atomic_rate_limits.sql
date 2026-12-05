-- Close the empty-row hole in every rate limiter.
--
-- SELECT ... FOR UPDATE does not lock a row that is not there yet. Two (or
-- two hundred) first calls for the same account and action all saw NOT
-- FOUND, and the ON CONFLICT branch then did
--   SET request_count = request_count + 1
--   RETURN TRUE
-- without ever looking at the cap. A parallel burst on a fresh account
-- therefore walked through pack opens, gem spends, battle syncs, checkout,
-- account deletion, the social limits, Pub Brawl, the party door and
-- retention marks. Once a row existed the cap held, which is why a
-- one-at-a-time test never saw it.
--
-- consume_rate_limit takes a transaction advisory lock first, so the second
-- caller waits, sees the row, and is counted. A rejected call does not
-- increment, matching the old sequential behaviour. The lock key is
--   pg_advisory_xact_lock(hashtext('rate:' || uid), hashtext(action))
-- and check-migrations.sh holds that same key to prove a caller waits.
--
-- The push hourly cap had the same hole, and the "walked in" debounce was
-- read before any lock. consume_push_hour serialises the hour, and
-- push_enqueue takes that lock before the debounce read.
--
-- Idempotent. Replaces function bodies only, plus no table change. Safe on
-- a live database: existing rate_limits and push_hourly rows stay, and the
-- grants below are the ones these functions already had. The helpers are
-- not client-callable. Gems are not cashed out.

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_uid UUID,
  p_action TEXT,
  p_max INTEGER,
  p_window INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
BEGIN
  IF p_uid IS NULL THEN
    RETURN FALSE;
  END IF;
  IF p_action IS NULL
     OR pg_catalog.char_length(p_action) < 1
     OR pg_catalog.char_length(p_action) > 40
     OR p_max IS NULL OR p_max < 1 OR p_max > 10000
     OR p_window IS NULL OR p_window < 1 OR p_window > 604800 THEN
    RAISE EXCEPTION 'bad rate limit' USING ERRCODE = '22023';
  END IF;

  -- Held until this transaction ends. The second first-call waits here.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('rate:' || p_uid::text),
    pg_catalog.hashtext(p_action)
  );

  -- clock_timestamp(), not now(). now() is the transaction start, so a
  -- caller who waited on the lock longer than the window would store a
  -- start that is already expired and the next caller would reset it.
  v_cutoff := pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => p_window);

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = p_uid AND action_type = p_action
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (p_uid, p_action, pg_catalog.clock_timestamp(), 1);
    RETURN TRUE;
  END IF;

  IF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.clock_timestamp(), request_count = 1
    WHERE user_id = p_uid AND action_type = p_action;
    RETURN TRUE;
  END IF;

  IF v_count >= p_max THEN
    RETURN FALSE;
  END IF;

  UPDATE public.rate_limits
  SET request_count = request_count + 1
  WHERE user_id = p_uid AND action_type = p_action;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_push_hour(p_user UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window TIMESTAMPTZ;
  v_sent   INTEGER;
BEGIN
  IF p_user IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('push-hour'),
    pg_catalog.hashtext(p_user::text)
  );

  SELECT window_start, sent INTO v_window, v_sent
  FROM public.push_hourly
  WHERE user_id = p_user
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.push_hourly (user_id, window_start, sent)
    VALUES (p_user, pg_catalog.clock_timestamp(), 1);
    RETURN TRUE;
  END IF;

  IF v_window < pg_catalog.clock_timestamp() - INTERVAL '1 hour' THEN
    UPDATE public.push_hourly
       SET window_start = pg_catalog.clock_timestamp(), sent = 1
     WHERE user_id = p_user;
    RETURN TRUE;
  END IF;

  IF v_sent >= 10 THEN
    RETURN FALSE;
  END IF;

  UPDATE public.push_hourly
     SET sent = sent + 1
   WHERE user_id = p_user;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_rate_limit(p_action_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_max    INTEGER;
  v_window INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  -- Server-owned limits, keyed on the action. Anything else is rejected
  -- rather than defaulted, so the caller cannot mint new rate_limits rows
  -- or pass its own max and window.
  CASE p_action_type
    WHEN 'checkout'      THEN v_max := 5;  v_window := 60;
    WHEN 'battle_result' THEN v_max := 5;  v_window := 60;
    WHEN 'level_sync'    THEN v_max := 5;  v_window := 60;
    WHEN 'admin_stats'   THEN v_max := 30; v_window := 60;
    WHEN 'activity_ping' THEN v_max := 12; v_window := 60;
    WHEN 'match_log'     THEN v_max := 30; v_window := 60;
    WHEN 'data_export'   THEN v_max := 3;  v_window := 3600;
    WHEN 'data_delete'   THEN v_max := 2;  v_window := 86400;
    WHEN 'pack_open'     THEN v_max := 30; v_window := 60;
    WHEN 'convenience'   THEN v_max := 20; v_window := 60;
    WHEN 'pack_win'      THEN v_max := 12; v_window := 60;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', pg_catalog.left(COALESCE(p_action_type, '<null>'::text), 40);
  END CASE;

  RETURN public.consume_rate_limit(v_uid, p_action_type, v_max, v_window);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_rate_limit(p_action_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_max    INTEGER;
  v_window INTEGER;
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
    WHEN 'social_friend'  THEN v_max := 20; v_window := 3600;
    WHEN 'social_invite_make' THEN v_max := 8;  v_window := 86400;
    WHEN 'social_invite_take' THEN v_max := 10; v_window := 86400;
    WHEN 'social_search'  THEN v_max := 30; v_window := 600;
    WHEN 'social_guilds'  THEN v_max := 6;  v_window := 3600;
    WHEN 'social_challenge' THEN v_max := 12; v_window := 3600;
    WHEN 'social_block'   THEN v_max := 10; v_window := 86400;
    WHEN 'social_presence' THEN v_max := 20; v_window := 3600;
    WHEN 'push_sub'       THEN v_max := 10; v_window := 3600;
    WHEN 'push_pref'      THEN v_max := 30; v_window := 3600;
    WHEN 'push_focus'     THEN v_max := 120; v_window := 3600;
    WHEN 'push_presence'  THEN v_max := 20; v_window := 3600;
    ELSE RAISE EXCEPTION 'Unknown rate limit action: %', pg_catalog.left(COALESCE(p_action_type, '<null>'::text), 40);
  END CASE;

  RETURN public.consume_rate_limit(v_uid, p_action_type, v_max, v_window);
END;
$$;

CREATE OR REPLACE FUNCTION public.pvp_rate(p_uid UUID, p_action TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max    INTEGER;
  v_window INTEGER;
BEGIN
  IF p_uid IS NULL THEN
    RETURN FALSE;
  END IF;
  CASE p_action
    WHEN 'pvp_queue' THEN v_max := 30; v_window := 600;
    WHEN 'pvp_action' THEN v_max := 600; v_window := 60;
    WHEN 'pvp_invite' THEN v_max := 20; v_window := 600;
    ELSE RETURN FALSE;
  END CASE;

  RETURN public.consume_rate_limit(p_uid, p_action, v_max, v_window);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_retention_mark(p_mark TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_mark     TEXT := pg_catalog.btrim(COALESCE(p_mark, ''::text));
  v_inserted TEXT := NULL;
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
  IF NOT public.consume_rate_limit(v_uid, 'retention_mark', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  INSERT INTO public.retention_marks (user_id, mark, claimed_at)
  VALUES (v_uid, v_mark, pg_catalog.now())
  ON CONFLICT (user_id, mark) DO NOTHING
  RETURNING mark INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_party_door()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_today DATE;
  v_open  BOOLEAN;
  v_hit   DATE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'signed_out');
  END IF;

  v_today := (pg_catalog.now() AT TIME ZONE 'Australia/Brisbane')::date;
  SELECT EXISTS (
    SELECT 1 FROM public.card_seasons s
    WHERE s.id = 'naughty-list'
      AND v_today >= (s.starts_at AT TIME ZONE 'Australia/Brisbane')::date
      AND v_today < (s.ends_at AT TIME ZONE 'Australia/Brisbane')::date
  ) INTO v_open;

  IF NOT v_open THEN
    RETURN public.party_door_payload(false);
  END IF;

  -- Eight claims a minute. The action name is fixed here.
  IF NOT public.consume_rate_limit(v_uid, 'party_door', 8, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  INSERT INTO public.party_doors (user_id, season_id, door_date, coins)
  VALUES (v_uid, 'naughty-list', v_today, 40)
  ON CONFLICT (user_id, season_id, door_date) DO NOTHING
  RETURNING door_date INTO v_hit;

  RETURN public.party_door_payload(v_hit IS NOT NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.push_enqueue(
  p_user UUID,
  p_kind TEXT,
  p_actor UUID,
  p_url TEXT,
  p_web BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name  TEXT;
  v_title TEXT;
  v_body  TEXT;
  v_last  TIMESTAMPTZ;
  v_web   BOOLEAN;
BEGIN
  IF p_user IS NULL OR p_actor IS NULL OR p_user = p_actor THEN
    RETURN FALSE;
  END IF;
  IF public.social_blocked(p_user, p_actor) THEN
    RETURN FALSE;
  END IF;
  IF NOT public.push_kind_on(p_user, p_kind) THEN
    RETURN FALSE;
  END IF;

  -- Same lock consume_push_hour takes, so the debounce read cannot race
  -- a second enqueue that has not written last_at yet. Re-locking inside
  -- the helper is a no-op in this transaction.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('push-hour'),
    pg_catalog.hashtext(p_user::text)
  );

  IF p_kind = 'friends_online' THEN
    SELECT last_at INTO v_last FROM public.push_debounce
    WHERE user_id = p_user AND kind = p_kind AND actor = p_actor;
    IF v_last IS NOT NULL AND v_last > pg_catalog.now() - INTERVAL '4 hours' THEN
      RETURN FALSE;
    END IF;
  END IF;

  IF NOT public.consume_push_hour(p_user) THEN
    RETURN FALSE;
  END IF;

  v_name := public.ladder_display_name(p_actor);
  v_title := public.push_title(p_kind);
  v_body := public.push_line(p_kind, v_name);
  v_web := COALESCE(p_web, true) AND NOT public.push_quiet(p_user);

  INSERT INTO public.push_inbox (user_id, kind, title, body, url)
  VALUES (p_user, p_kind, v_title, v_body, COALESCE(NULLIF(p_url, ''), '/'));

  IF v_web THEN
    INSERT INTO public.push_outbox (user_id, kind, title, body, url)
    VALUES (p_user, p_kind, v_title, v_body, COALESCE(NULLIF(p_url, ''), '/'));
  END IF;

  INSERT INTO public.push_debounce (user_id, kind, actor, last_at)
  VALUES (p_user, p_kind, p_actor, pg_catalog.now())
  ON CONFLICT (user_id, kind, actor) DO UPDATE SET last_at = pg_catalog.now();

  RETURN TRUE;
END;
$$;

-- Same empty-row hole, inlined. Ten wears a minute, action name fixed.
CREATE OR REPLACE FUNCTION public.set_house_title(p_title TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_title TEXT := pg_catalog.btrim(COALESCE(p_title, ''::text));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  IF pg_catalog.char_length(v_title) > 24 THEN
    RAISE EXCEPTION 'unknown title' USING ERRCODE = '22023';
  END IF;
  IF v_title <> '' AND v_title NOT IN (
    'lucky', 'counsel', 'connected', 'too_old', 'seven',
    'regular', 'closing', 'upstairs', 'staff', 'last_call'
  ) THEN
    RAISE EXCEPTION 'unknown title' USING ERRCODE = '22023';
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'house_title', 10, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  UPDATE public.players
  SET house_title = NULLIF(v_title, ''::text)
  WHERE user_id = v_uid;

  RETURN NULLIF(v_title, ''::text);
END;
$$;

ALTER FUNCTION public.consume_rate_limit(UUID, TEXT, INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.consume_push_hour(UUID) OWNER TO postgres;
ALTER FUNCTION public.check_rate_limit(TEXT) OWNER TO postgres;
ALTER FUNCTION public.social_rate_limit(TEXT) OWNER TO postgres;
ALTER FUNCTION public.pvp_rate(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_retention_mark(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_party_door() OWNER TO postgres;
ALTER FUNCTION public.push_enqueue(UUID, TEXT, UUID, TEXT, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.set_house_title(TEXT) OWNER TO postgres;

-- Helpers trust the uid their caller passes. Clients must not reach them.
-- A direct anon grant from default privileges survives REVOKE FROM PUBLIC,
-- so anon and authenticated are named. service_role calls pvp_rate, which
-- is the definer that spends the helper; it does not call the helper itself.
REVOKE ALL ON FUNCTION public.consume_rate_limit(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.consume_push_hour(UUID) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.social_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.pvp_rate(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_rate(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.claim_retention_mark(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_retention_mark(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.claim_party_door() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_party_door() TO authenticated;

REVOKE ALL ON FUNCTION public.push_enqueue(UUID, TEXT, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.set_house_title(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_house_title(TEXT) TO authenticated;
