-- Harden House Specials and throw-downs after 20270101010000.
--
-- The first file is already on the live project, so this one replaces the
-- function bodies. A fresh install applies both, in that order.
--
-- What changes:
--   * sits count house tickets only; nightly wins read deal.modifier
--   * a posted ten must name cards the catalog holds
--   * post and sit serialize the weekly cap, and a concurrent sit replays
--   * the host collects sitting coins onto the device through
--     collect_throw_host_pay, once per sit
--
-- Old clients never call the new function. An old sit still pays; the host
-- coins wait on host_collected until a client that knows the collect call.

ALTER TABLE public.throw_sits
  ADD COLUMN IF NOT EXISTS host_collected BOOLEAN NOT NULL DEFAULT false;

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
    pg_catalog.count(*) FILTER (WHERE t.kind = 'house'),
    pg_catalog.count(*) FILTER (WHERE t.kind IN ('house', 'ladder') AND t.won IS TRUE),
    pg_catalog.count(*) FILTER (WHERE t.kind = 'house' AND t.won IS TRUE),
    pg_catalog.count(*) FILTER (
      WHERE t.kind = 'house' AND t.won IS TRUE AND COALESCE(t.deal->>'modifier', '') <> ''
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

-- Filed ladder integers the catalog can deal. Numeric ids stay themselves;
-- named sets file in the bands the client registry already uses.
CREATE OR REPLACE FUNCTION public.throw_catalog_id(p_id INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_id BETWEEN 151 AND 160 THEN 'ma-' || (p_id - 150)::text
    WHEN p_id = 161 THEN 'lo-velvet-rope'
    WHEN p_id = 162 THEN 'lo-two-for-one'
    WHEN p_id = 163 THEN 'lo-last-pour'
    WHEN p_id = 164 THEN 'lo-on-the-house'
    WHEN p_id = 165 THEN 'lo-firm-hand'
    WHEN p_id = 166 THEN 'lo-sorry-mate'
    WHEN p_id = 167 THEN 'lo-lights-down'
    WHEN p_id = 168 THEN 'lo-cut-the-line'
    WHEN p_id = 169 THEN 'lo-still-standing'
    WHEN p_id = 170 THEN 'lo-owners-round'
    WHEN p_id = 171 THEN 'ck-chuck'
    WHEN p_id = 172 THEN 'ck-closing'
    WHEN p_id = 173 THEN 'ck-offduty'
    WHEN p_id = 174 THEN 'ck-rita'
    WHEN p_id = 175 THEN 'ck-tabitha'
    WHEN p_id = 176 THEN 'ck-last-orders'
    WHEN p_id = 177 THEN 'ck-top-up'
    WHEN p_id = 178 THEN 'ck-cut-off'
    WHEN p_id = 179 THEN 'ck-on-the-tab'
    WHEN p_id = 180 THEN 'ck-quiet-word'
    WHEN p_id = 181 THEN 'xm-desk'
    WHEN p_id = 182 THEN 'xm-reply'
    WHEN p_id = 183 THEN 'xm-ozzy'
    WHEN p_id = 184 THEN 'xm-holly'
    WHEN p_id = 185 THEN 'xm-nog'
    WHEN p_id = 186 THEN 'xm-elf'
    WHEN p_id = 187 THEN 'xm-secret'
    WHEN p_id = 188 THEN 'xm-mistletoe'
    WHEN p_id = 189 THEN 'xm-list'
    WHEN p_id = 190 THEN 'xm-santa'
    WHEN p_id = 191 THEN 'hd-sash'
    WHEN p_id = 192 THEN 'hd-veil'
    WHEN p_id = 193 THEN 'hd-chorus'
    WHEN p_id = 194 THEN 'hd-shot'
    WHEN p_id = 195 THEN 'hd-lap'
    WHEN p_id = 196 THEN 'hd-bree'
    WHEN p_id = 197 THEN 'hd-honour'
    WHEN p_id = 198 THEN 'hd-petra'
    WHEN p_id = 199 THEN 'hd-bride'
    WHEN p_id = 200 THEN 'hd-luxe'
    WHEN p_id = 201 THEN 'lg-cuddle'
    WHEN p_id = 202 THEN 'lg-betrayal'
    WHEN p_id = 204 THEN 'lg-butler'
    WHEN p_id = 207 THEN 'lg-duke'
    WHEN p_id = 209 THEN 'lg-bodyguard'
    WHEN p_id = 210 THEN 'lg-knight'
    WHEN p_id = 213 THEN 'lg-consort'
    WHEN p_id = 215 THEN 'lg-lord'
    WHEN p_id = 216 THEN 'lg-wretch'
    WHEN p_id = 217 THEN 'lg-stiff'
    WHEN p_id = 218 THEN 'lg-remark'
    WHEN p_id = 219 THEN 'lg-hush'
    WHEN p_id = 224 THEN 'lg-dominator'
    WHEN p_id BETWEEN 1 AND 99 THEN p_id::text
    ELSE NULL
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
  v_catalog TEXT;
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
    v_catalog := public.throw_catalog_id(v_id);
    IF v_catalog IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.pack_catalog c WHERE c.id = v_catalog
    ) THEN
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

  PERFORM pg_catalog.pg_advisory_xact_lock(87201401, pg_catalog.hashtext(v_uid::text));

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
  v_hit   UUID;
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
  IF NOT public.throw_deck_ok(v_row.deck) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'deck');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(87201401, pg_catalog.hashtext(v_uid::text));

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

  INSERT INTO public.throw_sits (throw_id, user_id, week, coins, host_coins, host_collected)
  VALUES (v_row.id, v_uid, v_week, 40, 25, false)
  ON CONFLICT (throw_id, user_id) DO NOTHING
  RETURNING throw_id INTO v_hit;

  IF v_hit IS NULL THEN
    SELECT username INTO v_host FROM public.players WHERE user_id = v_row.user_id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'code', v_row.code,
      'deck', pg_catalog.to_jsonb(v_row.deck),
      'mine', false,
      'host', COALESCE(NULLIF(pg_catalog.btrim(v_host), ''), 'A rival'),
      'coins', 0
    );
  END IF;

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

-- The host's device learns of sitting coins here. players.coins already rose
-- when the sitter sat. This names the sits still waiting; ack_throw_host_pay
-- marks them only after the device has kept the coins. A sit that lands
-- during the read stays waiting for the next collect.
CREATE OR REPLACE FUNCTION public.collect_throw_host_pay()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_coins INTEGER := 0;
  v_sits  JSONB := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'throw_host', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(87201402, pg_catalog.hashtext(v_uid::text));

  SELECT COALESCE(pg_catalog.sum(s.host_coins), 0),
         COALESCE(pg_catalog.jsonb_agg(s.throw_id::text || ':' || s.user_id::text), '[]'::jsonb)
    INTO v_coins, v_sits
  FROM public.throw_sits s
  JOIN public.throw_downs d ON d.id = s.throw_id
  WHERE d.user_id = v_uid
    AND s.host_collected IS NOT TRUE;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'coins', COALESCE(v_coins, 0),
    'sits', COALESCE(v_sits, '[]'::jsonb),
    'replay', COALESCE(v_coins, 0) = 0
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ack_throw_host_pay(p_sits TEXT[])
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_n   INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_sits IS NULL OR pg_catalog.cardinality(p_sits) IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'acked', 0);
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'throw_host', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(87201402, pg_catalog.hashtext(v_uid::text));

  UPDATE public.throw_sits s
     SET host_collected = true
    FROM public.throw_downs d
   WHERE d.id = s.throw_id
     AND d.user_id = v_uid
     AND s.host_collected IS NOT TRUE
     AND (s.throw_id::text || ':' || s.user_id::text) = ANY (p_sits);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'acked', v_n);
END;
$$;

ALTER FUNCTION public.house_special_counts(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.throw_catalog_id(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.throw_deck_ok(INTEGER[]) OWNER TO postgres;
ALTER FUNCTION public.post_throw_down(INTEGER[]) OWNER TO postgres;
ALTER FUNCTION public.sit_throw_down(TEXT) OWNER TO postgres;
ALTER FUNCTION public.collect_throw_host_pay() OWNER TO postgres;
ALTER FUNCTION public.ack_throw_host_pay(TEXT[]) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.house_special_counts(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.throw_catalog_id(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.throw_deck_ok(INTEGER[]) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.post_throw_down(INTEGER[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sit_throw_down(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.collect_throw_host_pay() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ack_throw_host_pay(TEXT[]) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.post_throw_down(INTEGER[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sit_throw_down(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.collect_throw_host_pay() TO authenticated;
GRANT EXECUTE ON FUNCTION public.ack_throw_host_pay(TEXT[]) TO authenticated;
