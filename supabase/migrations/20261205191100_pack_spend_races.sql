-- Make pack opens, gem spends and the binder win counter race-safe.
--
-- Three holes, all in one transaction so a refusal rolls the charge back:
--
-- 1. buy_convenience read the daily cap and the crawl gate before locking
--    them. Two overlapping streak shields, rerolls or skips both passed the
--    cap and both charged. The gem write was also read-then-subtract. It is
--    now a single UPDATE ... WHERE gems >= price, so a balance cannot go
--    negative even if another statement is holding the row. user_gems.gems
--    already has CHECK (gems >= 0); this is the writer matching that check.
--    There is still no cash-out. A shortcut spends gems on time.
--
-- 2. settle_pack_open and buy_convenience treated a nonce as idempotent
--    only after the first transaction committed. An overlapping retry did
--    not see the receipt, rolled again, and died on the primary key. The
--    caller sees an error and can try a new nonce, which is a second pack
--    or a second charge. An advisory lock on (account, nonce) is held to
--    the end of the transaction, then the receipt is read again, so the
--    waiter gets the stored replay.
--
-- 3. record_pack_win incremented on every call. A retried win, or two
--    calls in flight, raised the binder cap twice. The wallet row is locked
--    and a mark under two seconds old is the same win. The 12-a-minute cap
--    still applies to a win that is actually new. The counter stays
--    client-attested past that: this does not invent a server match id.
--
-- Idempotent. The new column is nullable and has no default rewrite.
-- Existing pity, opens, gems and receipts are not updated. Safe to apply
-- to a live database with rows already in those tables.

ALTER TABLE public.pack_wallet
  ADD COLUMN IF NOT EXISTS win_marked_at TIMESTAMPTZ;

-- A pack open and a shortcut share (user_id, nonce). receipt_kind says which
-- write it was, so one cannot replay as the other. pity is the counter after
-- that open; a replay has to return it or the client keeps a stale bar.
-- Both columns are nullable. Existing receipts stay NULL and still replay
-- as whatever their card_ids already say. No table rewrite.
ALTER TABLE public.pack_receipts
  ADD COLUMN IF NOT EXISTS receipt_kind TEXT,
  ADD COLUMN IF NOT EXISTS pity INTEGER;

ALTER TABLE public.pack_receipts
  DROP CONSTRAINT IF EXISTS pack_receipts_kind;
ALTER TABLE public.pack_receipts
  ADD CONSTRAINT pack_receipts_kind
  CHECK (receipt_kind IS NULL OR receipt_kind IN ('pack', 'shortcut'));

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
  v_seen    TEXT[] := ARRAY[]::TEXT[];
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

  SELECT coins, card_ids, kept_ids, pity, receipt_kind
    INTO v_coins, v_ids, v_kept, v_pity, v_kind
  FROM public.pack_receipts WHERE user_id = v_uid AND nonce = p_nonce;
  IF FOUND THEN
    IF v_kind = 'shortcut' OR (v_kind IS NULL AND v_ids IS NULL) THEN
      RAISE EXCEPTION 'bad nonce' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'coins', v_coins, 'card_ids', COALESCE(v_ids, ARRAY[]::TEXT[]),
      'kept_ids', COALESCE(v_kept, ARRAY[]::TEXT[]), 'pity', v_pity, 'replay', true
    );
  END IF;

  IF NOT public.check_rate_limit('pack_open') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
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
  v_seen := ARRAY[]::TEXT[];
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
    IF v_id = ANY(v_seen) OR EXISTS (
      SELECT 1 FROM public.pack_owned WHERE user_id = v_uid AND card_id = v_id
    ) OR v_have >= v_cap THEN
      v_room := CASE WHEN 1700 - v_sold > 0 THEN 1700 - v_sold ELSE 0 END;
      IF v_full <= v_room THEN
        v_pay := v_full;
      ELSE
        v_pay := v_room + ((v_full - v_room) / 2);
      END IF;
      v_coins := v_coins + v_pay;
      v_sold := v_sold + v_full;
    ELSE
      INSERT INTO public.pack_owned (user_id, card_id) VALUES (v_uid, v_id);
      v_kept := v_kept || v_id;
      v_have := v_have + 1;
    END IF;
    v_seen := v_seen || v_id;
  END LOOP;

  v_opens := v_opens + 1;
  IF v_opens % 6 = 0 THEN v_coins := v_coins + 72; END IF;

  UPDATE public.pack_wallet
     SET pity = v_pity, opens = v_opens, sellback_coins = v_sold, sellback_day = v_day
   WHERE user_id = v_uid;
  INSERT INTO public.pack_receipts (user_id, nonce, coins, card_ids, kept_ids, pity, receipt_kind)
  VALUES (v_uid, p_nonce, v_coins, v_ids, v_kept, v_pity, 'pack');
  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'coins', v_coins, 'card_ids', v_ids, 'kept_ids', v_kept,
    'pity', v_pity, 'replay', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_pack_win()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_marked TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  INSERT INTO public.pack_wallet (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT win_marked_at INTO v_marked
  FROM public.pack_wallet WHERE user_id = v_uid
  FOR UPDATE;

  -- After the row lock. clock_timestamp() is the time we actually hold the
  -- row, not the transaction start, so a caller who waited does not treat
  -- a fresh mark as already two seconds old. The RPC takes no win id; two
  -- calls still in flight are one win, and a later win is two seconds later.
  IF v_marked IS NOT NULL AND v_marked > pg_catalog.clock_timestamp() - INTERVAL '2 seconds' THEN
    RETURN;
  END IF;

  IF NOT public.check_rate_limit('pack_win') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  UPDATE public.pack_wallet
     SET wins = wins + 1, win_marked_at = pg_catalog.clock_timestamp()
   WHERE user_id = v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION public.buy_convenience(p_nonce TEXT, p_sku TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_gems  INTEGER;
  v_price INTEGER;
  v_row   public.convenience_unlocks%ROWTYPE;
  v_gate  TIMESTAMPTZ;
  v_cap   INTEGER;
  v_used  INTEGER;
  v_day   DATE;
  v_ids   TEXT[];
  v_kind  TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_nonce IS NULL OR char_length(p_nonce) < 4 OR char_length(p_nonce) > 80 THEN
    RAISE EXCEPTION 'bad nonce' USING ERRCODE = '22023';
  END IF;

  -- Same key settle_pack_open takes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('receipt:' || v_uid::text),
    pg_catalog.hashtext(p_nonce)
  );

  SELECT card_ids, receipt_kind INTO v_ids, v_kind
  FROM public.pack_receipts WHERE user_id = v_uid AND nonce = p_nonce;
  IF FOUND THEN
    IF v_kind = 'pack' OR v_ids IS NOT NULL THEN
      RAISE EXCEPTION 'bad nonce' USING ERRCODE = '22023';
    END IF;
    SELECT gems INTO v_gems FROM public.user_gems WHERE user_id = v_uid;
    RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', true, 'charged', 0, 'balance', COALESCE(v_gems, 0));
  END IF;

  IF p_sku = 'crawl_skip' THEN
    INSERT INTO public.pack_wallet (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
    SELECT crawl_gate_until INTO v_gate
    FROM public.pack_wallet WHERE user_id = v_uid
    FOR UPDATE;
    IF v_gate IS NULL OR v_gate <= pg_catalog.now() THEN
      RAISE EXCEPTION 'no walk to skip' USING ERRCODE = 'PT403';
    END IF;
    v_price := pg_catalog.ceil(EXTRACT(EPOCH FROM (v_gate - pg_catalog.now())) / 3600.0)::INTEGER;
    IF v_price < 1 THEN v_price := 1; END IF;
  ELSE
    v_price := CASE p_sku
      WHEN 'instant_open' THEN 80
      WHEN 'deck_slots' THEN 40
      WHEN 'storage' THEN 60
      WHEN 'streak_shield' THEN 15
      WHEN 'quest_reroll' THEN 8
      ELSE NULL
    END;
  END IF;
  IF v_price IS NULL THEN
    RAISE EXCEPTION 'unknown shortcut' USING ERRCODE = '22023';
  END IF;

  v_cap := CASE p_sku
    WHEN 'streak_shield' THEN 1
    WHEN 'quest_reroll' THEN 3
    WHEN 'crawl_skip' THEN 3
    ELSE NULL
  END;
  v_day := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  IF v_cap IS NOT NULL THEN
    INSERT INTO public.convenience_uses (user_id, day, sku, used)
    VALUES (v_uid, v_day, p_sku, 0)
    ON CONFLICT (user_id, day, sku) DO NOTHING;
    SELECT used INTO v_used
    FROM public.convenience_uses
    WHERE user_id = v_uid AND day = v_day AND sku = p_sku
    FOR UPDATE;
    IF COALESCE(v_used, 0) >= v_cap THEN
      RAISE EXCEPTION 'daily cap' USING ERRCODE = 'PT429';
    END IF;
  END IF;

  IF NOT public.check_rate_limit('convenience') THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  INSERT INTO public.convenience_unlocks (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_row FROM public.convenience_unlocks WHERE user_id = v_uid FOR UPDATE;
  IF (p_sku = 'instant_open' AND v_row.instant_open)
     OR (p_sku = 'deck_slots' AND v_row.deck_slots)
     OR (p_sku = 'storage' AND v_row.storage) THEN
    RAISE EXCEPTION 'already owned' USING ERRCODE = 'PT403';
  END IF;

  -- One statement. A concurrent debit either waits and then fails this
  -- predicate, or lands first and we see the lower balance. gems cannot
  -- cross below zero here.
  UPDATE public.user_gems
     SET gems = gems - v_price,
         updated_at = pg_catalog.now()
   WHERE user_id = v_uid
     AND gems >= v_price
  RETURNING gems INTO v_gems;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not enough gems' USING ERRCODE = 'PT403';
  END IF;

  UPDATE public.convenience_unlocks SET
    instant_open = instant_open OR p_sku = 'instant_open',
    deck_slots = deck_slots OR p_sku = 'deck_slots',
    storage = storage OR p_sku = 'storage'
  WHERE user_id = v_uid;
  IF p_sku = 'crawl_skip' THEN
    UPDATE public.pack_wallet SET crawl_gate_until = NULL WHERE user_id = v_uid;
  END IF;
  IF v_cap IS NOT NULL THEN
    UPDATE public.convenience_uses
       SET used = used + 1
     WHERE user_id = v_uid AND day = v_day AND sku = p_sku;
  END IF;
  INSERT INTO public.pack_receipts (user_id, nonce, coins, receipt_kind)
  VALUES (v_uid, p_nonce, 0, 'shortcut');
  RETURN pg_catalog.jsonb_build_object('ok', true, 'charged', v_price, 'balance', v_gems, 'replay', false);
END;
$$;

ALTER FUNCTION public.settle_pack_open(TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.record_pack_win() OWNER TO postgres;
ALTER FUNCTION public.buy_convenience(TEXT, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.settle_pack_open(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_pack_open(TEXT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.record_pack_win() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_pack_win() TO authenticated;
REVOKE ALL ON FUNCTION public.buy_convenience(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.buy_convenience(TEXT, TEXT) TO authenticated;
