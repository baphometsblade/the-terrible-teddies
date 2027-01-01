-- House Specials and deck throw-downs.
--
-- Weekly specials are counted from reward_tickets this database already
-- replayed (proof_hash set, redeemed). The client sends a special id and
-- nothing else. Coins come from the pool below. A second claim in the same
-- UTC ISO week returns the stored grant and pays nothing.
--
-- A throw-down stores one posted ten. Sitting it pays the sitter and the
-- host once per pair. The fight that follows is not paid here: a client
-- win flag is not a proof, and this file does not change house replay.
--
-- Tables are RLS-on and revoked from anon and authenticated. Functions are
-- SECURITY DEFINER with an empty search_path. Apply before the client that
-- calls them. An old client never calls them and is unchanged.
--
-- players.coins rises by the grant so the save economy can explain the
-- coins the device then holds. Gems are not touched.

CREATE TABLE IF NOT EXISTS public.house_special_claims (
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  week       TEXT NOT NULL,
  special_id TEXT NOT NULL,
  coins      INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, week, special_id),
  CONSTRAINT house_special_claims_week CHECK (week ~ '^[0-9]{4}-W[0-9]{2}$'),
  CONSTRAINT house_special_claims_id CHECK (char_length(special_id) BETWEEN 3 AND 24),
  CONSTRAINT house_special_claims_coins CHECK (coins >= 0 AND coins <= 200)
);

CREATE TABLE IF NOT EXISTS public.throw_downs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code       TEXT NOT NULL UNIQUE,
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  deck       INTEGER[] NOT NULL,
  week       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT throw_downs_code CHECK (code ~ '^[0-9a-f]{10}$'),
  CONSTRAINT throw_downs_week CHECK (week ~ '^[0-9]{4}-W[0-9]{2}$'),
  CONSTRAINT throw_downs_deck CHECK (
    pg_catalog.array_length(deck, 1) = 10
  )
);

CREATE INDEX IF NOT EXISTS throw_downs_owner_week
  ON public.throw_downs (user_id, week);

CREATE TABLE IF NOT EXISTS public.throw_sits (
  throw_id   UUID NOT NULL REFERENCES public.throw_downs (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  week       TEXT NOT NULL,
  coins      INTEGER NOT NULL,
  host_coins INTEGER NOT NULL,
  sat_at     TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (throw_id, user_id),
  CONSTRAINT throw_sits_week CHECK (week ~ '^[0-9]{4}-W[0-9]{2}$'),
  CONSTRAINT throw_sits_coins CHECK (coins >= 0 AND coins <= 40),
  CONSTRAINT throw_sits_host CHECK (host_coins >= 0 AND host_coins <= 25)
);

CREATE INDEX IF NOT EXISTS throw_sits_user_week
  ON public.throw_sits (user_id, week);

ALTER TABLE public.house_special_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.throw_downs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.throw_sits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.house_special_claims FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.throw_downs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.throw_sits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.utc_iso_week(p_at TIMESTAMPTZ DEFAULT pg_catalog.now())
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.to_char(pg_catalog.timezone('utc', p_at), 'IYYY"-W"IW');
$$;

CREATE OR REPLACE FUNCTION public.house_special_pool()
RETURNS TABLE (id TEXT, stat TEXT, target INTEGER, coins INTEGER)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT * FROM (VALUES
    ('sits-3', 'sits', 3, 80),
    ('wins-2', 'houseWins', 2, 120),
    ('nightly-1', 'nightlyWins', 1, 100),
    ('ladder-1', 'ladderWins', 1, 90),
    ('sits-5', 'sits', 5, 140),
    ('wins-3', 'wins', 3, 160)
  ) AS pool(id, stat, target, coins);
$$;

CREATE OR REPLACE FUNCTION public.house_specials_for_week(p_week TEXT)
RETURNS TABLE (id TEXT, stat TEXT, target INTEGER, coins INTEGER)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT p.id, p.stat, p.target, p.coins
  FROM public.house_special_pool() p
  ORDER BY pg_catalog.md5(p_week || ':' || p.id)
  LIMIT 3;
$$;

CREATE OR REPLACE FUNCTION public.house_special_counts(p_uid UUID, p_week TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sits INTEGER := 0;
  v_wins INTEGER := 0;
  v_house INTEGER := 0;
  v_nightly INTEGER := 0;
  v_ladder INTEGER := 0;
BEGIN
  SELECT
    pg_catalog.count(*) FILTER (WHERE t.kind IN ('house', 'ladder')),
    pg_catalog.count(*) FILTER (WHERE t.kind IN ('house', 'ladder') AND t.won IS TRUE),
    pg_catalog.count(*) FILTER (WHERE t.kind = 'house' AND t.won IS TRUE),
    pg_catalog.count(*) FILTER (
      WHERE t.kind = 'house' AND t.won IS TRUE AND COALESCE(t.deal->>'nightly', '') <> ''
    ),
    pg_catalog.count(*) FILTER (WHERE t.kind = 'ladder' AND t.won IS TRUE)
  INTO v_sits, v_wins, v_house, v_nightly, v_ladder
  FROM public.reward_tickets t
  WHERE t.user_id = p_uid
    AND t.proof_hash IS NOT NULL
    AND t.redeemed_at IS NOT NULL
    AND public.utc_iso_week(t.redeemed_at) = p_week;

  RETURN pg_catalog.jsonb_build_object(
    'sits', COALESCE(v_sits, 0),
    'wins', COALESCE(v_wins, 0),
    'houseWins', COALESCE(v_house, 0),
    'nightlyWins', COALESCE(v_nightly, 0),
    'ladderWins', COALESCE(v_ladder, 0)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.house_specials_board()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_week  TEXT;
  v_counts JSONB;
  v_rows  JSONB := '[]'::jsonb;
  v_row   RECORD;
  v_prog  INTEGER;
  v_claimed BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'house_special', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_week := public.utc_iso_week(pg_catalog.now());
  v_counts := public.house_special_counts(v_uid, v_week);

  FOR v_row IN SELECT * FROM public.house_specials_for_week(v_week)
  LOOP
    v_prog := COALESCE((v_counts->>v_row.stat)::integer, 0);
    SELECT EXISTS (
      SELECT 1 FROM public.house_special_claims c
      WHERE c.user_id = v_uid AND c.week = v_week AND c.special_id = v_row.id
    ) INTO v_claimed;
    v_rows := v_rows || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'id', v_row.id,
      'stat', v_row.stat,
      'target', v_row.target,
      'coins', v_row.coins,
      'progress', v_prog,
      'claimed', v_claimed
    ));
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'week', v_week, 'rows', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_house_special(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_week   TEXT;
  v_pool   RECORD;
  v_counts JSONB;
  v_prog   INTEGER;
  v_hit    TEXT;
  v_coins  INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_id IS NULL OR p_id !~ '^[a-z0-9-]{3,24}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  v_week := public.utc_iso_week(pg_catalog.now());

  SELECT * INTO v_pool
  FROM public.house_specials_for_week(v_week)
  WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT coins INTO v_coins
  FROM public.house_special_claims
  WHERE user_id = v_uid AND week = v_week AND special_id = p_id;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'id', p_id, 'week', v_week, 'coins', v_coins
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'house_special', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_counts := public.house_special_counts(v_uid, v_week);
  v_prog := COALESCE((v_counts->>v_pool.stat)::integer, 0);
  IF v_prog < v_pool.target THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short', 'progress', v_prog);
  END IF;

  INSERT INTO public.house_special_claims (user_id, week, special_id, coins)
  VALUES (v_uid, v_week, p_id, v_pool.coins)
  ON CONFLICT (user_id, week, special_id) DO NOTHING
  RETURNING special_id INTO v_hit;

  IF v_hit IS NULL THEN
    SELECT coins INTO v_coins
    FROM public.house_special_claims
    WHERE user_id = v_uid AND week = v_week AND special_id = p_id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'id', p_id, 'week', v_week, 'coins', COALESCE(v_coins, 0)
    );
  END IF;

  INSERT INTO public.players (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.players
     SET coins = LEAST(2000000000, COALESCE(coins, 0) + v_pool.coins)
   WHERE user_id = v_uid;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'id', p_id, 'week', v_week, 'coins', v_pool.coins
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.throw_deck_ok(p_deck INTEGER[])
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_id INTEGER;
  v_n  INTEGER;
BEGIN
  IF p_deck IS NULL OR pg_catalog.cardinality(p_deck) IS DISTINCT FROM 10 THEN
    RETURN false;
  END IF;
  FOREACH v_id IN ARRAY p_deck
  LOOP
    IF v_id IS NULL OR v_id < 1 OR v_id > 225 THEN
      RETURN false;
    END IF;
    SELECT pg_catalog.count(*) INTO v_n FROM pg_catalog.unnest(p_deck) AS x(id) WHERE x.id = v_id;
    IF v_n > 2 THEN
      RETURN false;
    END IF;
    -- Catalog ids are text ('1', 'ma-1', 'lg-cuddle'). The posted deck is
    -- the filed integers the ladder already stores, 1-225. Shape is the
    -- check; a card the catalog does not hold cannot be dealt by the board.
    IF v_id < 1 OR v_id > 225 THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.post_throw_down(p_deck INTEGER[])
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_week TEXT;
  v_n    INTEGER;
  v_code TEXT;
  v_try  INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.throw_deck_ok(p_deck) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deck');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'throw_post', 6, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_week := public.utc_iso_week(pg_catalog.now());
  SELECT pg_catalog.count(*) INTO v_n
  FROM public.throw_downs
  WHERE user_id = v_uid AND week = v_week;
  IF v_n >= 3 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped');
  END IF;

  LOOP
    v_try := v_try + 1;
    v_code := pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text || v_uid::text), 1, 10);
    BEGIN
      INSERT INTO public.throw_downs (code, user_id, deck, week)
      VALUES (v_code, v_uid, p_deck, v_week);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_try >= 8 THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'busy');
      END IF;
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'code', v_code, 'deck', pg_catalog.to_jsonb(p_deck)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.read_throw_down(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_code TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, '')));
  v_row  public.throw_downs%ROWTYPE;
  v_host TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'throw_read', 30, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT * INTO v_row FROM public.throw_downs WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'code', v_row.code,
    'deck', pg_catalog.to_jsonb(v_row.deck),
    'mine', v_row.user_id = v_uid,
    'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sit_throw_down(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_code  TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, '')));
  v_row   public.throw_downs%ROWTYPE;
  v_week  TEXT;
  v_n     INTEGER;
  v_sit   public.throw_sits%ROWTYPE;
  v_host  TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF v_code !~ '^[0-9a-f]{10}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT * INTO v_row FROM public.throw_downs WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_row.user_id = v_uid THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self');
  END IF;

  v_week := public.utc_iso_week(pg_catalog.now());

  SELECT * INTO v_sit
  FROM public.throw_sits
  WHERE throw_id = v_row.id AND user_id = v_uid;
  IF FOUND THEN
    SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'code', v_row.code,
      'deck', pg_catalog.to_jsonb(v_row.deck),
      'mine', false,
      'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival'),
      'coins', 0
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'throw_sit', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT pg_catalog.count(*) INTO v_n
  FROM public.throw_sits
  WHERE user_id = v_uid AND week = v_week;
  IF v_n >= 5 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped');
  END IF;

  INSERT INTO public.throw_sits (throw_id, user_id, week, coins, host_coins)
  VALUES (v_row.id, v_uid, v_week, 40, 25);

  INSERT INTO public.players (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  INSERT INTO public.players (user_id) VALUES (v_row.user_id) ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.players
     SET coins = LEAST(2000000000, COALESCE(coins, 0) + 40)
   WHERE user_id = v_uid;
  UPDATE public.players
     SET coins = LEAST(2000000000, COALESCE(coins, 0) + 25)
   WHERE user_id = v_row.user_id;

  SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'code', v_row.code,
    'deck', pg_catalog.to_jsonb(v_row.deck),
    'mine', false,
    'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival'),
    'coins', 40
  );
END;
$$;

ALTER FUNCTION public.utc_iso_week(TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.house_special_pool() OWNER TO postgres;
ALTER FUNCTION public.house_specials_for_week(TEXT) OWNER TO postgres;
ALTER FUNCTION public.house_special_counts(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.house_specials_board() OWNER TO postgres;
ALTER FUNCTION public.claim_house_special(TEXT) OWNER TO postgres;
ALTER FUNCTION public.throw_deck_ok(INTEGER[]) OWNER TO postgres;
ALTER FUNCTION public.post_throw_down(INTEGER[]) OWNER TO postgres;
ALTER FUNCTION public.read_throw_down(TEXT) OWNER TO postgres;
ALTER FUNCTION public.sit_throw_down(TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.utc_iso_week(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.house_special_pool() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.house_specials_for_week(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.house_special_counts(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.throw_deck_ok(INTEGER[]) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.house_specials_board() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_house_special(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.post_throw_down(INTEGER[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.read_throw_down(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sit_throw_down(TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.house_specials_board() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_house_special(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.post_throw_down(INTEGER[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_throw_down(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sit_throw_down(TEXT) TO authenticated;

-- The account export names the new rows. Throw-down codes stay out: a code opens a sitting.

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
  v_account   JSONB;
  v_social    JSONB;
  v_ladder    JSONB;
  v_pvp       JSONB;
  v_replays   JSONB;
  v_alerts    JSONB;
  v_packs     JSONB;
  v_rewards   JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.check_rate_limit('data_export') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  SELECT pg_catalog.to_jsonb(p) - 'user_id' INTO v_player
  FROM public.players p
  WHERE p.user_id = v_uid;

  SELECT save INTO v_save FROM public.player_saves WHERE user_id = v_uid;

  SELECT pg_catalog.to_jsonb(g) - 'user_id' INTO v_gems
  FROM public.user_gems g
  WHERE g.user_id = v_uid;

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

  -- The account itself: when it was last seen, whether it is marked as staff,
  -- the cloud save's revision (the save is under "save") and any checkout
  -- still open, by bundle and time, without the session or the link.
  SELECT pg_catalog.jsonb_build_object(
    'last_seen', (SELECT a.seen_at FROM public.player_activity a WHERE a.user_id = v_uid),
    'staff_since', (SELECT s.created_at FROM public.admins s WHERE s.user_id = v_uid),
    'cloud_save', (
      SELECT pg_catalog.jsonb_build_object('rev', c.rev, 'updated_at', c.updated_at)
      FROM public.player_saves c WHERE c.user_id = v_uid
    ),
    'open_checkouts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'bundle_id', h.bundle_id,
        'started_at', h.created_at,
        'expires_at', h.expires_at
      ) ORDER BY h.created_at), '[]'::JSONB)
      FROM public.checkout_holds h WHERE h.user_id = v_uid
    )
  ) INTO v_account;

  -- Pals, requests, follows, blocks, reports, linked logins, invites,
  -- challenges, the gang, referrals. Other people by display name only.
  SELECT pg_catalog.jsonb_build_object(
    'friends', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(CASE WHEN f.user_low = v_uid THEN f.user_high ELSE f.user_low END),
        'since', f.created_at
      ) ORDER BY f.created_at), '[]'::JSONB)
      FROM public.friendships f
      WHERE f.user_low = v_uid OR f.user_high = v_uid
    ),
    'friend_requests', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'direction', CASE WHEN r.to_user = v_uid THEN 'received' ELSE 'sent' END,
        'name', public.ladder_display_name(CASE WHEN r.to_user = v_uid THEN r.from_user ELSE r.to_user END),
        'status', r.status,
        'at', r.created_at
      ) ORDER BY r.created_at), '[]'::JSONB)
      FROM public.friend_requests r
      WHERE r.to_user = v_uid
         OR (r.from_user = v_uid AND r.status IN ('pending', 'accepted'))
    ),
    'following', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(w.followee),
        'since', w.created_at
      ) ORDER BY w.created_at), '[]'::JSONB)
      FROM public.follows w WHERE w.follower = v_uid
    ),
    'followers', (SELECT pg_catalog.count(*) FROM public.follows w WHERE w.followee = v_uid),
    'blocked', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(b.blocked),
        'since', b.created_at
      ) ORDER BY b.created_at), '[]'::JSONB)
      FROM public.player_blocks b WHERE b.blocker = v_uid
    ),
    'reports_filed', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(x.target),
        'reason', x.reason,
        'day', x.day_key,
        'at', x.created_at
      ) ORDER BY x.created_at), '[]'::JSONB)
      FROM public.player_reports x WHERE x.reporter = v_uid
    ),
    'linked_logins', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'provider', l.provider,
        'display_name', l.display_name,
        'linked_at', l.linked_at
      ) ORDER BY l.linked_at), '[]'::JSONB)
      FROM public.linked_identities l WHERE l.user_id = v_uid
    ),
    'discord_servers', (SELECT pg_catalog.count(*) FROM public.discord_guilds g WHERE g.user_id = v_uid),
    'invites_made', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'created_at', i.created_at,
        'times_used', i.uses
      ) ORDER BY i.created_at), '[]'::JSONB)
      FROM public.friend_invites i WHERE i.inviter = v_uid
    ),
    'invites_taken', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'from', public.ladder_display_name(i.inviter),
        'at', t.created_at
      ) ORDER BY t.created_at), '[]'::JSONB)
      FROM public.friend_invite_redemptions t
      JOIN public.friend_invites i ON i.code = t.code
      WHERE t.redeemer = v_uid
    ),
    'challenges', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'direction', CASE WHEN c.challenger_id = v_uid THEN 'sent' ELSE 'received' END,
        'name', public.ladder_display_name(CASE WHEN c.challenger_id = v_uid THEN c.friend_id ELSE c.challenger_id END),
        'mode', c.mode,
        'status', c.status,
        'at', c.created_at
      ) ORDER BY c.created_at), '[]'::JSONB)
      FROM public.friend_challenges c
      WHERE c.challenger_id = v_uid OR c.friend_id = v_uid
    ),
    'gangs', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', n.name,
        'tag', n.tag,
        'founded_by_you', n.founder = v_uid,
        'joined_at', m.joined_at
      ) ORDER BY n.created_at), '[]'::JSONB)
      FROM public.gangs n
      LEFT JOIN public.gang_members m ON m.gang_id = n.id AND m.user_id = v_uid
      WHERE n.founder = v_uid OR m.user_id IS NOT NULL
    ),
    'referred_by', (
      SELECT pg_catalog.jsonb_build_object(
        'name', public.ladder_display_name(e.referrer),
        'season', e.season_id,
        'at', e.created_at
      )
      FROM public.referrals e WHERE e.referee = v_uid
    ),
    'referrals_made', (SELECT pg_catalog.count(*) FROM public.referrals e WHERE e.referrer = v_uid)
  ) INTO v_social;

  -- The ladder: the rating row, the deck on the bar (without its dare code),
  -- the fights the player started (without the deck they were dealt, which is
  -- the rival's) and the fights against the player's deck (without who). The
  -- rival is a name, the weekly cup entries a season and a time.
  SELECT pg_catalog.jsonb_build_object(
    'rating', (
      SELECT (pg_catalog.to_jsonb(l) - 'user_id' - 'rival_id' - 'referral_code')
        || pg_catalog.jsonb_build_object(
             'rival', CASE WHEN l.rival_id IS NULL THEN NULL ELSE public.ladder_display_name(l.rival_id) END
           )
      FROM public.ladder_players l WHERE l.user_id = v_uid
    ),
    'deck_on_the_bar', (
      SELECT pg_catalog.jsonb_build_object(
        'deck', g.deck,
        'label', g.label,
        'greeting', g.greeting,
        'published_at', g.updated_at
      )
      FROM public.ghost_decks g WHERE g.user_id = v_uid
    ),
    'fights', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', m.kind,
        'against', m.rival_name,
        'deck_label', m.label,
        'your_rating', m.challenger_rating,
        'their_rating', m.ghost_rating,
        'season', m.season_id,
        'status', m.status,
        'won', m.won,
        'delta', m.delta,
        'opened_at', m.created_at,
        'reported_at', m.reported_at
      ) ORDER BY m.created_at), '[]'::JSONB)
      FROM public.ladder_matches m WHERE m.challenger_id = v_uid
    ),
    'fights_against_your_deck', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', m.kind,
        'season', m.season_id,
        'status', m.status,
        'you_won', CASE WHEN m.won IS NULL THEN NULL ELSE NOT m.won END,
        'opened_at', m.created_at,
        'reported_at', m.reported_at
      ) ORDER BY m.created_at), '[]'::JSONB)
      FROM public.ladder_matches m WHERE m.ghost_id = v_uid
    ),
    'cup_entries', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'season', c.season_id,
        'entered_at', c.entered_at
      ) ORDER BY c.entered_at), '[]'::JSONB)
      FROM public.cup_entries c WHERE c.user_id = v_uid
    )
  ) INTO v_ladder;

  -- Live matches: the seats the player took with the result and the opponent's
  -- display name, the queue entry (without its claim token) and the invites
  -- they hosted (without the code that opens them).
  SELECT pg_catalog.jsonb_build_object(
    'matches', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'match_id', m.id,
        'kind', m.kind,
        'status', m.status,
        'seat', me.seat,
        'your_rating', me.rating,
        'against', (
          SELECT o.display_name FROM public.pvp_players o
          WHERE o.match_id = m.id AND o.user_id <> v_uid
          LIMIT 1
        ),
        'result', CASE
          WHEN m.winner_seat IS NULL THEN NULL
          WHEN m.winner_seat = me.seat THEN 'won'
          ELSE 'lost'
        END,
        'finish_reason', m.finish_reason,
        'started_at', m.created_at,
        'finished_at', m.finished_at
      ) ORDER BY m.created_at), '[]'::JSONB)
      FROM public.pvp_players me
      JOIN public.pvp_matches m ON m.id = me.match_id
      WHERE me.user_id = v_uid
    ),
    'queue', (
      SELECT pg_catalog.to_jsonb(q) - 'user_id' - 'claim_token'
      FROM public.pvp_queue q WHERE q.user_id = v_uid
    ),
    'invites_hosted', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
        (pg_catalog.to_jsonb(i) - 'code' - 'host_id' - 'match_id' - 'gang_id') ORDER BY i.created_at
      ), '[]'::JSONB)
      FROM public.pvp_invites i WHERE i.host_id = v_uid
    )
  ) INTO v_pvp;

  -- Replays the player owns, as a record that they exist: no move log (it
  -- holds the other side's play too) and no share code.
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'match_id', y.match_id,
    'kind', y.kind,
    'privacy', y.privacy,
    'starred', y.starred,
    'shared', y.share_code IS NOT NULL,
    'against', CASE WHEN y.opponent_id IS NULL THEN NULL ELSE public.ladder_display_name(y.opponent_id) END,
    'saved_at', y.created_at
  ) ORDER BY y.created_at), '[]'::JSONB)
  INTO v_replays
  FROM public.match_replays y
  WHERE y.owner_id = v_uid;

  -- Alerts and presence. A device is the service that holds it (the host of
  -- its endpoint), never the endpoint or its keys.
  SELECT pg_catalog.jsonb_build_object(
    'preferences', (
      SELECT pg_catalog.to_jsonb(n) - 'user_id'
      FROM public.notification_prefs n WHERE n.user_id = v_uid
    ),
    'devices', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'service', COALESCE(pg_catalog.substring(d.endpoint, '^https?://([^/:?#]+)'), 'unknown'),
        'added_at', d.created_at
      ) ORDER BY d.created_at), '[]'::JSONB)
      FROM public.push_subscriptions d WHERE d.user_id = v_uid
    ),
    'inbox', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', b.kind,
        'title', b.title,
        'body', b.body,
        'at', b.created_at
      ) ORDER BY b.created_at), '[]'::JSONB)
      FROM public.push_inbox b WHERE b.user_id = v_uid
    ),
    'sent', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', o.kind,
        'title', o.title,
        'body', o.body,
        'queued_at', o.created_at,
        'sent_at', o.sent_at
      ) ORDER BY o.created_at), '[]'::JSONB)
      FROM public.push_outbox o WHERE o.user_id = v_uid
    ),
    'presence', pg_catalog.jsonb_build_object(
      'appear_offline', (SELECT pp.appear_offline FROM public.presence_prefs pp WHERE pp.user_id = v_uid),
      'status', (SELECT pr.status FROM public.player_presence pr WHERE pr.user_id = v_uid),
      'status_at', (SELECT pr.updated_at FROM public.player_presence pr WHERE pr.user_id = v_uid),
      'tab_in_view', (SELECT pf.focused FROM public.player_focus pf WHERE pf.user_id = v_uid)
    )
  ) INTO v_alerts;

  -- Packs: the cards the server has booked, the pity and sell-back counters,
  -- the pack and shortcut receipts (without the client's nonce) and the
  -- conveniences bought and used.
  SELECT pg_catalog.jsonb_build_object(
    'owned', (
      SELECT COALESCE(pg_catalog.jsonb_agg(o.card_id ORDER BY o.card_id), '[]'::JSONB)
      FROM public.pack_owned o WHERE o.user_id = v_uid
    ),
    'wallet', (
      SELECT pg_catalog.to_jsonb(w) - 'user_id'
      FROM public.pack_wallet w WHERE w.user_id = v_uid
    ),
    'receipts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) - 'user_id' - 'nonce'), '[]'::JSONB)
      FROM public.pack_receipts r WHERE r.user_id = v_uid
    ),
    'conveniences', pg_catalog.jsonb_build_object(
      'unlocked', (
        SELECT pg_catalog.to_jsonb(k) - 'user_id'
        FROM public.convenience_unlocks k WHERE k.user_id = v_uid
      ),
      'used', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'day', u.day,
          'sku', u.sku,
          'used', u.used
        ) ORDER BY u.day, u.sku), '[]'::JSONB)
        FROM public.convenience_uses u WHERE u.user_id = v_uid
      )
    )
  ) INTO v_packs;

  -- Reward tickets (by kind and outcome, never by id: the id redeems), the
  -- one-off marks the account has claimed and the party doors opened.
  SELECT pg_catalog.jsonb_build_object(
    'tickets', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', t.kind,
        'issued_at', t.created_at,
        'redeemed_at', t.redeemed_at,
        'won', t.won,
        'counted', t.counted
      ) ORDER BY t.created_at), '[]'::JSONB)
      FROM public.reward_tickets t WHERE t.user_id = v_uid
    ),
    'retention_marks', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'mark', k.mark,
        'claimed_at', k.claimed_at
      ) ORDER BY k.claimed_at, k.mark), '[]'::JSONB)
      FROM public.retention_marks k WHERE k.user_id = v_uid
    ),
    'party_doors', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'season', d.season_id,
        'date', d.door_date,
        'coins', d.coins,
        'claimed_at', d.claimed_at
      ) ORDER BY d.door_date), '[]'::JSONB)
      FROM public.party_doors d WHERE d.user_id = v_uid
    ),
    -- The coins the database has paid (daily, morning, night, fight) and the
    -- streak that decides the daily, and the Coin Doubler windows it has run.
    -- A window is its two times: the nonce that made it is the client's
    -- idempotency key and stays out.
    'coin_grants', pg_catalog.jsonb_build_object(
      'state', (
        SELECT pg_catalog.to_jsonb(s) - 'user_id'
        FROM public.coin_grant_state s WHERE s.user_id = v_uid
      ),
      'grants', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
          (pg_catalog.to_jsonb(g) - 'user_id') ORDER BY g.claimed_at, g.kind, g.period
        ), '[]'::JSONB)
        FROM public.timed_coin_grants g WHERE g.user_id = v_uid
      ),
      'doubler', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'starts_at', d.starts_at,
          'ends_at', d.ends_at
        ) ORDER BY d.starts_at), '[]'::JSONB)
        FROM public.coin_doubler_spans d WHERE d.user_id = v_uid
      )
    ),
    -- The amounts the account's own books can explain, which is the copy of
    -- the save's amounts the server keeps. Its integrity mark and the offsets
    -- the clamp reads are the house's bookkeeping and stay out.
    'server_economy', (
      SELECT pg_catalog.jsonb_build_object(
        'accepted', w.accepted,
        'anchored_at', w.anchored_at
      )
      FROM public.economy_wallet w WHERE w.user_id = v_uid
    ),
    'house_specials', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'week', c.week,
        'special_id', c.special_id,
        'coins', c.coins,
        'claimed_at', c.claimed_at
      ) ORDER BY c.claimed_at), '[]'::JSONB)
      FROM public.house_special_claims c WHERE c.user_id = v_uid
    ),
    'throw_downs', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'deck', d.deck,
        'week', d.week,
        'posted_at', d.created_at
      ) ORDER BY d.created_at), '[]'::JSONB)
      FROM public.throw_downs d WHERE d.user_id = v_uid
    ),
    'throw_sits', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'week', s.week,
        'coins', s.coins,
        'sat_at', s.sat_at
      ) ORDER BY s.sat_at), '[]'::JSONB)
      FROM public.throw_sits s WHERE s.user_id = v_uid
    )
  ) INTO v_rewards;

  RETURN pg_catalog.jsonb_build_object(
    'exported_at', pg_catalog.now(),
    'email', v_email,
    'player', v_player,
    'save', v_save,
    'gems', v_gems,
    'purchases', COALESCE(v_purchases, '[]'::JSONB),
    'account', v_account,
    'social', v_social,
    'ladder', v_ladder,
    'pvp', v_pvp,
    'replays', COALESCE(v_replays, '[]'::JSONB),
    'notifications', v_alerts,
    'packs', v_packs,
    'rewards', v_rewards,
    'left_out', 'Other players appear by display name only. Left out on purpose: keys, codes and links that open something (invites, dares, replay shares, referral and reward tickets), payment-processor references, device endpoints beyond their host, move-by-move replay logs, the identity of anyone who blocked, reported or followed you, and the house''s own bookkeeping about the amounts it corrected (integrity marks and its correction log).'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.export_my_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_data() TO authenticated;
