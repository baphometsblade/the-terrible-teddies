-- settle_pack_open pays for a repeat of a card the account already holds, and
-- says how much of the coins was the sixth pack's bonus.
--
-- A repeat was a card in pack_owned, and only this function writes there. So
-- the first repeat of every card the account came by another way (the starting
-- deck, the daily login, the Battle Pass, a pack rolled on the device) was
-- answered as new, with no coins. The page knows better: it shows the card
-- without NEW, and it showed it selling for nothing, under a line that says
-- repeats sell back. A new account's first packs are mostly commons, and most
-- of the starting deck is commons.
--
-- A card is a repeat now if the account holds it by any of three records: the
-- ledger as before, the starting deck, or the account's accepted save
-- (economy_wallet.accepted, what get_player_save answers from; the stored save
-- where an account has no wallet row).
--
-- What does not move:
--   * The ledger. A card dealt for the first time is written to pack_owned
--     whether it is kept or sold, under the same binder cap, as it was: Pub
--     Brawl's ownership check, the retention marks and the binder's own count
--     read that table and see what they saw.
--   * Every limit: the nonce lock, the replay, 30 opens a minute, the wallet
--     lock, the binder cap, 1,700 coins a day at the full rate and half past it.
--   * The signature, SECURITY DEFINER with an empty search_path, the grants.
--
-- What a save written by hand can get out of it: the save is only read to turn
-- a card that would have been new into a repeat, so naming a card it does not
-- hold is worth that card's sell-back (15 to 219 coins, inside the day's
-- tally), once, since from then on the ledger has it and any account is paid
-- the same. It never adds a card, a pull or a rarer roll.
--
-- pack_receipts.bonus is NULL on receipts from before this file, and the page
-- works those out itself (splitPackCoins in src/lib/packEconomy.js). The page
-- also works against the function as it was, so this may land before or after
-- it, and no edge function reads any of it.
--
-- Safe to run twice.

ALTER TABLE public.pack_receipts
  ADD COLUMN IF NOT EXISTS bonus INTEGER;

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
  INSERT INTO public.pack_receipts (user_id, nonce, coins, card_ids, kept_ids, pity, receipt_kind, bonus)
  VALUES (v_uid, p_nonce, v_coins, v_ids, v_kept, v_pity, 'pack', v_bonus);
  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'coins', v_coins, 'card_ids', v_ids, 'kept_ids', v_kept,
    'pity', v_pity, 'replay', false, 'bonus', v_bonus
  );
END;
$$;

ALTER FUNCTION public.settle_pack_open(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_pack_open(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_pack_open(TEXT, TEXT) TO authenticated;
