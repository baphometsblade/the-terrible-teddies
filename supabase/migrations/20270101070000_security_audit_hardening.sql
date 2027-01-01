-- Security audit hardening, January 2027.
--
-- Four things the live project still allowed, none of which an honest client
-- needs:
--
--   1. settle_pack_open rolled a pack for any signed-in caller. The page
--      spends a pack from the save first, but the RPC never asked. A script
--      could fill pack_owned (Pub Brawl's ownership ledger) and bank the
--      sell-back the save economy then treats as explained. The page already
--      stops a free player at 10 opens a local day, and Instant Open is the
--      gem unlock that lifts that. Travel can put three local dates inside
--      one rolling 24 hours, so the server allows 30 pack receipts in 24
--      hours unless convenience_unlocks.instant_open is set. Instant Open stays
--      convenience-only: it still cannot buy a better card. A replay of a
--      nonce already rolled is answered before this count, as before.
--
--   2. player_saves still carried INSERT/UPDATE/DELETE policies for the
--      owner. Table grants are already revoked, so PostgREST cannot use
--      them; a later GRANT would have let a client write a save around
--      put_player_save and the economy correction. The SELECT policy stays
--      as defence in depth behind the same revoked grants.
--
--   3. anon held SELECT on players, purchases and user_gems. Own-row RLS
--      meant those reads returned nothing, but the grant was wider than
--      the shop and the profile ever need. authenticated keeps SELECT.
--
--   4. pack_receipts had no open time, so a rolling window could not be
--      counted. opened_at is added; existing rows are stamped far enough
--      in the past that they do not consume today's window.
--
-- Safe to run twice. Old clients that already refuse the 11th local open
-- never meet the new refusal. A caller that asks past the window is refused
-- with the same PT429 'slow down' the minute pace already uses.
--
--   5. Invite preview and accept looked a 10-hex code up with no pace of
--      their own. Create was already 20 in 10 minutes; a signed-in caller
--      could still scan codes. pvp_invite_read is 30 lookups a minute.
--      Apply this before the pvp-invite function that spends it: an action
--      pvp_rate does not know answers FALSE, so until then every preview
--      would read as "slow".
--
--   6. Dare, slip and replay-share lookups are open to anon, because a shared
--      link is opened before anyone signs in. The codes are short hex, and
--      nothing paced a scan. lookup_allowed spends 30 a minute for a signed-in
--      caller and 600 a minute for one address. The higher anon ceiling is
--      because the share pages and the replay function call from one server
--      address: a 180 ceiling would let one visitor spend everyone else's
--      previews. The share pages pace each visitor on the page, and a
--      signed-out tape open is paced by lookup_visitor. A paced preview
--      raises PT429 rather than returning the empty row a missing code
--      returns, so a share page does not cache "gone". A call with no request
--      headers is the migration check itself, and is left alone. Versioned
--      after the migrations already recorded on the live project.
--
-- Does not change Pub Brawl ENGINE_VERSION, house hashes, or
-- sync_battle_result.

ALTER TABLE public.pack_receipts
  ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ;

UPDATE public.pack_receipts
   SET opened_at = TIMESTAMPTZ 'epoch'
 WHERE opened_at IS NULL;

ALTER TABLE public.pack_receipts
  ALTER COLUMN opened_at SET DEFAULT pg_catalog.now();

ALTER TABLE public.pack_receipts
  ALTER COLUMN opened_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS pack_receipts_user_opened_idx
  ON public.pack_receipts (user_id, opened_at DESC);

CREATE OR REPLACE FUNCTION public.settle_pack_open(p_nonce TEXT, p_source TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_coins   INTEGER := 0;
  v_pity    INTEGER;
  v_opens   INTEGER;
  v_sold    INTEGER;
  v_wins    INTEGER;
  v_day     DATE;
  v_size    INTEGER;
  v_total   INTEGER;
  v_roll    INTEGER;
  v_edge    INTEGER;
  v_weight  INTEGER;
  v_rarity  TEXT;
  v_id      TEXT;
  v_full    INTEGER;
  v_room    INTEGER;
  v_pay     INTEGER;
  v_have    INTEGER;
  v_catalog INTEGER;
  v_cap     INTEGER;
  v_steps   INTEGER;
  v_rare    BOOLEAN := FALSE;
  v_kind    TEXT;
  v_ids     TEXT[] := ARRAY[]::TEXT[];
  v_kept    TEXT[] := ARRAY[]::TEXT[];
  v_bonus   INTEGER := 0;
  v_ledger  BOOLEAN;
  v_save    JSONB;
  v_recent  INTEGER;
  -- The deck every account starts with: FRESH_START.cardIds in gameStore.js,
  -- which packEconomy.test.js holds this list to.
  v_held    TEXT[] := ARRAY['1', '2', '3', '4', '5', '6', '30', '31', '40', '41', '42']::TEXT[];
  v_i       INTEGER;
  v_now     TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_nonce IS NULL OR char_length(p_nonce) < 4 OR char_length(p_nonce) > 80 THEN
    RAISE EXCEPTION 'bad nonce' USING ERRCODE = '22023';
  END IF;
  IF p_source NOT IN ('regular', 'premium', 'legendary') THEN
    RAISE EXCEPTION 'bad pack' USING ERRCODE = '22023';
  END IF;

  -- Same key buy_convenience takes, so the two cannot pass the receipt
  -- check together.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('receipt:' || v_uid::text),
    pg_catalog.hashtext(p_nonce)
  );

  SELECT coins, card_ids, kept_ids, pity, receipt_kind, bonus
    INTO v_coins, v_ids, v_kept, v_pity, v_kind, v_bonus
  FROM public.pack_receipts WHERE user_id = v_uid AND nonce = p_nonce;
  IF FOUND THEN
    IF v_kind = 'shortcut' OR (v_kind IS NULL AND v_ids IS NULL) THEN
      RAISE EXCEPTION 'bad nonce' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'coins', v_coins, 'card_ids', COALESCE(v_ids, ARRAY[]::TEXT[]),
      'kept_ids', COALESCE(v_kept, ARRAY[]::TEXT[]), 'pity', v_pity, 'replay', true,
      'bonus', v_bonus
    );
  END IF;

  IF NOT public.check_rate_limit('pack_open') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  -- Distinct nonces take different receipt locks. This account lock is what
  -- makes the rolling count and the receipt insert one step.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('pack-day:' || v_uid::text)
  );

  -- Thirty pack receipts in a rolling day: three local days of the page's
  -- ten, so a timezone jump cannot refuse an honest open. Instant Open
  -- is the sold unlock that lifts the page's cap, and it lifts this one.
  IF NOT EXISTS (
    SELECT 1 FROM public.convenience_unlocks
     WHERE user_id = v_uid AND instant_open
  ) THEN
    SELECT count(*) INTO v_recent
      FROM public.pack_receipts
     WHERE user_id = v_uid
       AND opened_at > v_now - INTERVAL '24 hours'
       AND (receipt_kind = 'pack' OR (receipt_kind IS NULL AND card_ids IS NOT NULL));
    IF v_recent >= 30 THEN
      RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
    END IF;
  END IF;

  v_size := CASE WHEN p_source = 'legendary' THEN 10 ELSE 5 END;
  SELECT COALESCE(SUM(weight), 0) INTO v_total FROM public.pack_odds;
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'odds are empty' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pack_wallet (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  -- Pity, opens and the sell-back day move only while this row is locked.
  SELECT pity, opens, sellback_coins, sellback_day, wins
    INTO v_pity, v_opens, v_sold, v_day, v_wins
  FROM public.pack_wallet WHERE user_id = v_uid FOR UPDATE;

  IF v_day IS DISTINCT FROM (pg_catalog.now() AT TIME ZONE 'utc')::date THEN
    v_sold := 0;
    v_day := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  END IF;

  v_ids := ARRAY[]::TEXT[];
  v_kept := ARRAY[]::TEXT[];
  FOR v_i IN 1..v_size LOOP
    v_roll := pg_catalog.floor(pg_catalog.random() * v_total)::INTEGER;
    v_edge := 0;
    v_rarity := 'common';
    FOR v_rarity, v_weight IN
      SELECT rarity, weight FROM public.pack_odds
      ORDER BY CASE rarity
        WHEN 'legendary' THEN 1 WHEN 'epic' THEN 2 WHEN 'rare' THEN 3
        WHEN 'uncommon' THEN 4 ELSE 5 END
    LOOP
      v_edge := v_edge + v_weight;
      EXIT WHEN v_roll < v_edge;
    END LOOP;
    v_id := public.pack_pick_card(v_rarity, v_now);
    IF v_id IS NULL THEN
      v_id := public.pack_pick_card(NULL, v_now);
    END IF;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'no card of that rarity' USING ERRCODE = '22023';
    END IF;
    v_ids := v_ids || v_id;
    IF v_rarity IN ('rare', 'epic', 'legendary') THEN v_rare := TRUE; END IF;
  END LOOP;

  IF NOT v_rare AND v_pity + 1 >= 10 THEN
    v_id := public.pack_pick_card('rare', v_now);
    IF v_id IS NOT NULL THEN
      v_ids[v_size] := v_id;
      v_pity := 0;
    END IF;
  ELSIF v_rare THEN
    v_pity := 0;
  ELSE
    v_pity := v_pity + 1;
  END IF;

  SELECT count(*) INTO v_catalog FROM public.pack_catalog;
  v_steps := CASE
    WHEN v_wins >= 100 THEN 3
    WHEN v_wins >= 50 THEN 2
    WHEN v_wins >= 20 THEN 1
    ELSE 0
  END;
  v_cap := LEAST(v_catalog, 36 + ((GREATEST(v_catalog - 36, 0) * v_steps) / 3));
  IF EXISTS (
    SELECT 1 FROM public.convenience_unlocks WHERE user_id = v_uid AND storage
  ) THEN
    v_cap := v_catalog;
  END IF;
  SELECT count(*) INTO v_have FROM public.pack_owned WHERE user_id = v_uid;

  -- What the account holds that no pack of the server's dealt it: the starting
  -- deck, and the cards its accepted save names (a login card, a pass card, a
  -- pack rolled on the device). The page shows those as cards already owned.
  SELECT accepted INTO v_save FROM public.economy_wallet WHERE user_id = v_uid;
  IF NOT FOUND THEN
    SELECT save INTO v_save FROM public.player_saves WHERE user_id = v_uid;
  END IF;
  IF pg_catalog.jsonb_typeof(v_save->'ownedCards') = 'array' THEN
    v_held := v_held || ARRAY(
      SELECT pg_catalog.jsonb_array_elements_text(v_save->'ownedCards')
    );
  END IF;

  v_coins := 0;
  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT rarity INTO v_rarity FROM public.pack_catalog WHERE id = v_id;
    v_full := CASE v_rarity
      WHEN 'common' THEN 15
      WHEN 'uncommon' THEN 30
      WHEN 'rare' THEN 59
      WHEN 'epic' THEN 100
      ELSE 219
    END;
    v_ledger := NOT EXISTS (
      SELECT 1 FROM public.pack_owned WHERE user_id = v_uid AND card_id = v_id
    ) AND v_have < v_cap;
    -- The ledger takes every card a pack deals for the first time, held or
    -- not: Pub Brawl reads it as proof, and the binder is counted from it.
    IF v_ledger THEN
      INSERT INTO public.pack_owned (user_id, card_id) VALUES (v_uid, v_id);
      v_have := v_have + 1;
    END IF;
    IF NOT v_ledger OR v_id = ANY(v_held) THEN
      v_room := CASE WHEN 1700 - v_sold > 0 THEN 1700 - v_sold ELSE 0 END;
      IF v_full <= v_room THEN
        v_pay := v_full;
      ELSE
        v_pay := v_room + ((v_full - v_room) / 2);
      END IF;
      v_coins := v_coins + v_pay;
      v_sold := v_sold + v_full;
    ELSE
      v_kept := v_kept || v_id;
    END IF;
  END LOOP;

  v_opens := v_opens + 1;
  v_bonus := CASE WHEN v_opens % 6 = 0 THEN 72 ELSE 0 END;
  v_coins := v_coins + v_bonus;

  UPDATE public.pack_wallet
     SET pity = v_pity, opens = v_opens, sellback_coins = v_sold, sellback_day = v_day
   WHERE user_id = v_uid;
  INSERT INTO public.pack_receipts (user_id, nonce, coins, card_ids, kept_ids, pity, receipt_kind, bonus, opened_at)
  VALUES (v_uid, p_nonce, v_coins, v_ids, v_kept, v_pity, 'pack', v_bonus, v_now);
  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'coins', v_coins, 'card_ids', v_ids, 'kept_ids', v_kept,
    'pity', v_pity, 'replay', false, 'bonus', v_bonus
  );
END;
$$;

ALTER FUNCTION public.settle_pack_open(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_pack_open(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_pack_open(TEXT, TEXT) TO authenticated;

DROP POLICY IF EXISTS "player_saves_insert_own" ON public.player_saves;
DROP POLICY IF EXISTS "player_saves_update_own" ON public.player_saves;
DROP POLICY IF EXISTS "player_saves_delete_own" ON public.player_saves;

REVOKE SELECT ON public.players FROM anon;
REVOKE SELECT ON public.purchases FROM anon;
REVOKE SELECT ON public.user_gems FROM anon;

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
    WHEN 'pvp_emote' THEN v_max := 6; v_window := 30;
    WHEN 'pvp_invite_read' THEN v_max := 30; v_window := 60;
    ELSE RETURN FALSE;
  END CASE;

  RETURN public.consume_rate_limit(p_uid, p_action, v_max, v_window);
END;
$$;

ALTER FUNCTION public.pvp_rate(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pvp_rate(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pvp_rate(UUID, TEXT) TO service_role;

-- Pace a code lookup. Signed-in callers are counted on the account. Anyone
-- else is counted on the address PostgREST saw. No request headers means
-- this is not a client call.
CREATE OR REPLACE FUNCTION public.lookup_allowed(p_action TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_max     INTEGER;
  v_window  INTEGER := 60;
  v_raw     TEXT;
  v_headers JSON;
  v_ip      TEXT;
  v_bucket  UUID;
  v_hex     TEXT;
BEGIN
  CASE p_action
    WHEN 'lookup_dare' THEN NULL;
    WHEN 'lookup_slip' THEN NULL;
    WHEN 'lookup_replay' THEN NULL;
    WHEN 'lookup_tape' THEN NULL;
    ELSE RETURN FALSE;
  END CASE;

  IF v_uid IS NOT NULL THEN
    v_max := 30;
    RETURN public.consume_rate_limit(v_uid, p_action, v_max, v_window);
  END IF;

  v_raw := pg_catalog.current_setting('request.headers', true);
  IF v_raw IS NULL OR v_raw = '' THEN
    RETURN TRUE;
  END IF;

  BEGIN
    v_headers := v_raw::json;
  EXCEPTION WHEN others THEN
    v_headers := NULL;
  END;

  v_ip := NULLIF(pg_catalog.btrim(COALESCE(v_headers->>'cf-connecting-ip', '')), '');
  IF v_ip IS NULL THEN
    -- The right-most hop is the one the proxy wrote. The left end is the caller's.
    v_ip := NULLIF(pg_catalog.btrim(pg_catalog.regexp_replace(
      COALESCE(v_headers->>'x-forwarded-for', ''),
      '^.*,',
      ''
    )), '');
  END IF;
  IF v_ip IS NULL OR pg_catalog.char_length(v_ip) > 64 THEN
    v_ip := 'anon';
    v_max := 800;
  ELSE
    v_max := 600;
  END IF;

  v_hex := pg_catalog.md5('lookup:' || v_ip);
  v_bucket := (
    pg_catalog.substr(v_hex, 1, 8) || '-' ||
    pg_catalog.substr(v_hex, 9, 4) || '-4' ||
    pg_catalog.substr(v_hex, 14, 3) || '-8' ||
    pg_catalog.substr(v_hex, 18, 3) || '-' ||
    pg_catalog.substr(v_hex, 21, 12)
  )::uuid;

  RETURN public.consume_rate_limit(v_bucket, p_action, v_max, v_window);
END;
$$;

ALTER FUNCTION public.lookup_allowed(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.lookup_allowed(TEXT) FROM PUBLIC, anon, authenticated;

-- One visitor, named by the server that saw them. The replay function calls
-- this with the service role for a signed-out open, so a crowd behind one
-- server address is still counted person by person.
CREATE OR REPLACE FUNCTION public.lookup_visitor(p_key TEXT, p_action TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key    TEXT := pg_catalog.btrim(COALESCE(p_key, ''));
  v_hex    TEXT;
  v_bucket UUID;
BEGIN
  CASE p_action
    WHEN 'lookup_dare' THEN NULL;
    WHEN 'lookup_slip' THEN NULL;
    WHEN 'lookup_replay' THEN NULL;
    WHEN 'lookup_tape' THEN NULL;
    ELSE RETURN FALSE;
  END CASE;
  IF v_key = '' OR pg_catalog.char_length(v_key) > 80 THEN
    RETURN FALSE;
  END IF;

  v_hex := pg_catalog.md5('visitor:' || v_key);
  v_bucket := (
    pg_catalog.substr(v_hex, 1, 8) || '-' ||
    pg_catalog.substr(v_hex, 9, 4) || '-4' ||
    pg_catalog.substr(v_hex, 14, 3) || '-8' ||
    pg_catalog.substr(v_hex, 18, 3) || '-' ||
    pg_catalog.substr(v_hex, 21, 12)
  )::uuid;

  RETURN public.consume_rate_limit(v_bucket, p_action, 30, 60);
END;
$$;

ALTER FUNCTION public.lookup_visitor(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.lookup_visitor(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_visitor(TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.challenge_preview(p_code TEXT)
RETURNS TABLE (
  username TEXT,
  tier TEXT,
  rating INTEGER
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_code TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_code, ''::text)));
  v_uid  UUID;
BEGIN
  IF NOT public.lookup_allowed('lookup_dare') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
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
    CASE WHEN l.season_id = public.ladder_season_id(pg_catalog.now()) THEN l.rating ELSE public.ladder_soft(l.rating) END
  FROM public.ladder_players l
  WHERE l.user_id = v_uid;
END;
$$;

ALTER FUNCTION public.challenge_preview(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.challenge_preview(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.challenge_preview(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.slip_preview(p_id UUID)
RETURNS TABLE (
  username TEXT,
  rival_name TEXT,
  won BOOLEAN,
  tier TEXT,
  taunt SMALLINT
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.lookup_allowed('lookup_slip') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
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
  IF FOUND THEN RETURN; END IF;
  RETURN QUERY
  SELECT s.username, s.rival_name, s.won, s.tier, s.taunt
  FROM public.pvp_slips s
  WHERE s.match_id = p_id;
END;
$$;

ALTER FUNCTION public.slip_preview(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.slip_preview(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.slip_preview(UUID) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.replay_slip(p_match UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_code TEXT;
BEGIN
  IF NOT public.lookup_allowed('lookup_tape') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'slow');
  END IF;
  SELECT share_code INTO v_code
  FROM public.match_replays
  WHERE match_id = p_match
    AND privacy = 'public'
    AND share_code IS NOT NULL
  ORDER BY created_at DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false);
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'code', v_code);
END;
$$;

ALTER FUNCTION public.replay_slip(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.replay_slip(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.replay_slip(UUID) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.replay_open(p_id UUID, p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.match_replays%ROWTYPE;
  v_uid UUID := auth.uid();
BEGIN
  IF NOT public.lookup_allowed('lookup_replay') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'slow');
  END IF;
  IF p_code IS NOT NULL AND p_code <> '' THEN
    SELECT * INTO v_row FROM public.match_replays WHERE share_code = p_code;
  ELSE
    SELECT * INTO v_row FROM public.match_replays WHERE id = p_id;
  END IF;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  IF NOT public.replay_allowed(v_row, v_uid, NULLIF(p_code, '')) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'private');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'kind', v_row.kind,
    'privacy', v_row.privacy,
    'starred', v_row.starred,
    'mine', COALESCE(v_uid = v_row.owner_id, false),
    'share_code', CASE WHEN v_uid = v_row.owner_id THEN v_row.share_code ELSE NULL END,
    'log', v_row.log
  );
END;
$$;

ALTER FUNCTION public.replay_open(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.replay_open(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_open(UUID, TEXT) TO anon, authenticated;

-- The replay function opens a signed-out tape after it has paced the visitor.
-- This does not spend the shared server-address bucket a second time.
-- Who may watch is the same rule as replay_open.
CREATE OR REPLACE FUNCTION public.replay_open_as(p_viewer UUID, p_id UUID, p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.match_replays%ROWTYPE;
BEGIN
  IF p_code IS NOT NULL AND p_code <> '' THEN
    SELECT * INTO v_row FROM public.match_replays WHERE share_code = p_code;
  ELSE
    SELECT * INTO v_row FROM public.match_replays WHERE id = p_id;
  END IF;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  IF NOT public.replay_allowed(v_row, p_viewer, NULLIF(p_code, '')) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'private');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'kind', v_row.kind,
    'privacy', v_row.privacy,
    'starred', v_row.starred,
    'mine', COALESCE(p_viewer = v_row.owner_id, false),
    'share_code', CASE WHEN p_viewer = v_row.owner_id THEN v_row.share_code ELSE NULL END,
    'log', v_row.log
  );
END;
$$;

ALTER FUNCTION public.replay_open_as(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.replay_open_as(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replay_open_as(UUID, UUID, TEXT) TO service_role;
