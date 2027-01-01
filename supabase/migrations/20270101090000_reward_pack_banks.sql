-- Premium and legendary packs a reward claim pays are banked on the wallet,
-- the same way ordinary packs sit in pack_bank. The next upload may take them
-- without spending gems. A reader sees the bank on top of the accepted save.

CREATE OR REPLACE FUNCTION public.reconcile_uploaded_save(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wallet   public.economy_wallet%ROWTYPE;
  v_marks    JSONB;
  v_acc      JSONB;
  v_save     JSONB;
  v_now      TIMESTAMPTZ := pg_catalog.now();
  v_now_ms   BIGINT;
  v_day_ms   BIGINT;
  v_player   INTEGER;
  v_battles  INTEGER;
  v_purchased INTEGER;
  v_party    INTEGER;
  v_pack_coins INTEGER;
  v_pack_rows INTEGER;
  v_base_coins BIGINT;
  v_base_gems  BIGINT;
  v_base_level INTEGER;
  v_base_xp    INTEGER;
  v_base_life  BIGINT;
  v_claimed_level INTEGER;
  v_claimed_xp INTEGER;
  v_life       BIGINT;
  v_room       BIGINT;
  v_progress   JSONB;
  v_level      INTEGER;
  v_xp         INTEGER;
  v_bonus      INTEGER;
  v_gem_bank   INTEGER;
  v_reversal   INTEGER;
  v_gem_avail  BIGINT;
  v_gems       BIGINT;
  v_gem_spend  BIGINT;
  v_gem_left   BIGINT;
  v_pending    BIGINT;
  v_ceiling    BIGINT;
  v_coins      BIGINT;
  v_taken      BIGINT;
  v_pack_bank  INTEGER;
  v_card_packs INTEGER;
  v_pack_room  INTEGER;
  v_from_bank  INTEGER;
  v_slots      INTEGER;
  v_owned      TEXT[];
  v_allowed    TEXT[];
  v_incoming   TEXT[];
  v_kept       TEXT[] := ARRAY[]::TEXT[];
  v_kept_json  JSONB;
  v_id         INTEGER;
  v_key_id     TEXT;
  v_dropped    BOOLEAN := false;
  v_economy    BOOLEAN := false;
  v_timestamp  BOOLEAN := false;
  v_integrity  BOOLEAN := false;
  v_replay     BOOLEAN := false;
  v_notice     TEXT := 'The house corrected the till. What you keep is what this account has earned.';
  v_key        TEXT;
  v_prev       TEXT;
  v_claimed_s  TEXT;
  v_prev_ms    BIGINT;
  v_claim_ms   BIGINT;
  v_stamps     TEXT[] := ARRAY[
    'lastLoginDate', 'lastBattleDate', 'morningAfterDate', 'firstSeenDate',
    'dailyKey', 'sellbackDay', 'earnedOpensDay', 'packStreakDay',
    'skipDay', 'shieldBoughtDay', 'paidRerollDay',
    'dailyStatsDate', 'weeklyStatsDate', 'crawlClaimedWeek', 'catchUpWeek'
  ];
  v_season_now INTEGER;
  v_season_prev INTEGER;
  v_season_next INTEGER;
  v_doubler_cap BIGINT;
  v_doubler     BIGINT;
  v_mac         TEXT;
  v_supplied    TEXT;
  v_econ_rev    INTEGER;
BEGIN
  IF p_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  SELECT * INTO v_wallet FROM public.economy_wallet WHERE user_id = p_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN public.anchor_economy_wallet(p_uid, p_save);
  END IF;

  v_acc := v_wallet.accepted;
  v_marks := public.economy_ledger_marks(p_uid);
  v_player := COALESCE((v_marks->>'playerCoins')::integer, 0);
  v_battles := COALESCE((v_marks->>'battles')::integer, 0);
  v_purchased := COALESCE((v_marks->>'purchased')::integer, 0);
  v_party := COALESCE((v_marks->>'party')::integer, 0);
  v_pack_coins := COALESCE((v_marks->>'packCoins')::integer, 0);
  v_pack_rows := COALESCE((v_marks->>'packRows')::integer, 0);
  v_now_ms := floor(pg_catalog.date_part('epoch', v_now) * 1000)::bigint;
  v_day_ms := floor(pg_catalog.date_part('epoch', pg_catalog.date_trunc('day', v_now AT TIME ZONE 'utc')) * 1000)::bigint;

  v_supplied := p_save->>'economyMac';
  IF v_supplied IS NOT NULL AND v_supplied IS DISTINCT FROM v_wallet.mac THEN
    v_integrity := true;
  END IF;
  IF p_save ? 'economyRev' AND (p_save->>'economyRev') ~ '^[0-9]+$' THEN
    IF (p_save->>'economyRev')::integer < v_wallet.economy_rev THEN
      v_replay := true;
    END IF;
  ELSIF p_save ? 'economyRev' THEN
    v_replay := true;
  END IF;

  v_base_coins := COALESCE(public.economy_int(v_acc, 'coins', 0, 2000000000), 0);
  v_base_gems := COALESCE(public.economy_int(v_acc, 'gems', 0, 2000000000), 0);
  v_base_level := COALESCE(public.economy_int(v_acc, 'level', 1, 200), 1)::integer;
  v_base_xp := COALESCE(public.economy_int(v_acc, 'xp', 0, 100000000), 0)::integer;
  v_base_life := public.economy_lifetime(v_base_level, v_base_xp);
  v_room := GREATEST(0, v_battles - v_wallet.battles_mark) * 50;

  IF p_save ? 'level' THEN
    v_claimed_level := COALESCE(public.economy_int(p_save, 'level', 1, 200), v_base_level)::integer;
    IF public.economy_int(p_save, 'level', 1, 200) IS NULL THEN v_economy := true; END IF;
  ELSE
    v_claimed_level := v_base_level;
  END IF;
  IF p_save ? 'xp' THEN
    v_claimed_xp := COALESCE(public.economy_int(p_save, 'xp', 0, 100000000), v_base_xp)::integer;
    IF public.economy_int(p_save, 'xp', 0, 100000000) IS NULL THEN v_economy := true; END IF;
  ELSE
    v_claimed_xp := v_base_xp;
  END IF;
  v_life := public.economy_lifetime(v_claimed_level, v_claimed_xp);
  IF v_life > v_base_life + v_room THEN
    v_life := v_base_life + v_room;
    v_economy := true;
  END IF;
  v_progress := public.economy_progress(v_life);
  v_level := (v_progress->>'level')::integer;
  v_xp := (v_progress->>'xp')::integer;
  v_bonus := public.economy_level_bonus(v_base_level, v_level);

  v_gem_bank := v_wallet.gem_bank + GREATEST(0, v_purchased - v_wallet.purchased_gems_mark);
  v_reversal := GREATEST(0, v_wallet.purchased_gems_mark - v_purchased);
  v_gem_avail := GREATEST(0, v_base_gems + v_gem_bank - v_reversal);
  IF p_save ? 'gems' THEN
    v_gems := COALESCE(public.economy_int(p_save, 'gems', 0, 2000000000), v_base_gems);
    IF public.economy_int(p_save, 'gems', 0, 2000000000) IS NULL THEN v_economy := true; END IF;
  ELSE
    v_gems := v_base_gems;
  END IF;
  IF v_gems > v_gem_avail THEN
    v_gems := v_gem_avail;
    v_economy := true;
  END IF;
  v_gem_spend := GREATEST(0, v_gem_avail - v_gems);
  v_gem_left := v_gem_spend;

  v_pending := GREATEST(0, v_player - v_wallet.players_coins_mark)
    + GREATEST(0, v_party - v_wallet.party_mark)
    + GREATEST(0, v_pack_coins - v_wallet.pack_coins_mark)
    + v_wallet.bonus_bank + v_bonus;

  -- Gems already spent in this upload pay for the pass and gem packs first.
  -- What is left converts at the large coin-bag rate. A flag the convenience
  -- table already sold is allowed without spending again.
  IF p_save ? 'hasBattlePassPremium' AND (p_save->>'hasBattlePassPremium') = 'true'
     AND COALESCE(v_acc->>'hasBattlePassPremium', 'false') <> 'true' THEN
    IF v_gem_left >= 500 THEN
      v_gem_left := v_gem_left - 500;
      v_acc := pg_catalog.jsonb_set(v_acc, '{hasBattlePassPremium}', 'true'::jsonb);
    ELSE
      v_economy := true;
    END IF;
  ELSIF p_save ? 'hasBattlePassPremium' AND (p_save->>'hasBattlePassPremium') <> 'true' THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{hasBattlePassPremium}', 'false'::jsonb);
  END IF;

  IF p_save ? 'legendaryPacks' THEN
    v_card_packs := COALESCE(public.economy_int(v_acc, 'legendaryPacks', 0, 100000), 0)::integer;
    v_pack_room := floor(v_gem_left / 8.0)::integer + COALESCE(v_wallet.legendary_bank, 0);
    v_id := COALESCE(public.economy_int(p_save, 'legendaryPacks', 0, 100000), v_card_packs)::integer;
    IF v_id > v_card_packs + v_pack_room THEN
      v_id := v_card_packs + v_pack_room;
      v_economy := true;
    END IF;
    v_from_bank := LEAST(GREATEST(0, v_id - v_card_packs), COALESCE(v_wallet.legendary_bank, 0));
    v_wallet.legendary_bank := COALESCE(v_wallet.legendary_bank, 0) - v_from_bank;
    v_gem_left := v_gem_left - GREATEST(0, v_id - v_card_packs - v_from_bank) * 8;
    v_acc := pg_catalog.jsonb_set(v_acc, '{legendaryPacks}', pg_catalog.to_jsonb(v_id));
  END IF;
  IF p_save ? 'premiumPacks' THEN
    v_card_packs := COALESCE(public.economy_int(v_acc, 'premiumPacks', 0, 100000), 0)::integer;
    v_pack_room := floor(v_gem_left / 4.0)::integer + COALESCE(v_wallet.premium_bank, 0);
    v_id := COALESCE(public.economy_int(p_save, 'premiumPacks', 0, 100000), v_card_packs)::integer;
    IF v_id > v_card_packs + v_pack_room THEN
      v_id := v_card_packs + v_pack_room;
      v_economy := true;
    END IF;
    v_from_bank := LEAST(GREATEST(0, v_id - v_card_packs), COALESCE(v_wallet.premium_bank, 0));
    v_wallet.premium_bank := COALESCE(v_wallet.premium_bank, 0) - v_from_bank;
    v_gem_left := v_gem_left - GREATEST(0, v_id - v_card_packs - v_from_bank) * 4;
    v_acc := pg_catalog.jsonb_set(v_acc, '{premiumPacks}', pg_catalog.to_jsonb(v_id));
  END IF;

  IF EXISTS (SELECT 1 FROM public.convenience_unlocks u WHERE u.user_id = p_uid AND u.deck_slots) THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{decksUnlocked}', 'true'::jsonb);
  ELSIF (p_save->>'decksUnlocked') = 'true' AND COALESCE(v_acc->>'decksUnlocked', 'false') <> 'true' THEN
    v_economy := true;
  END IF;
  IF EXISTS (SELECT 1 FROM public.convenience_unlocks u WHERE u.user_id = p_uid AND u.storage) THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{storageUnlocked}', 'true'::jsonb);
  ELSIF (p_save->>'storageUnlocked') = 'true' AND COALESCE(v_acc->>'storageUnlocked', 'false') <> 'true' THEN
    v_economy := true;
  END IF;
  IF EXISTS (SELECT 1 FROM public.convenience_unlocks u WHERE u.user_id = p_uid AND u.instant_open) THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{instantOpen}', 'true'::jsonb);
  ELSIF (p_save->>'instantOpen') = 'true' AND COALESCE(v_acc->>'instantOpen', 'false') <> 'true' THEN
    v_economy := true;
  END IF;
  IF v_purchased > 0 OR COALESCE(v_acc->>'bonusDeckSlot', 'false') = 'true' THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{bonusDeckSlot}', 'true'::jsonb);
  ELSIF (p_save->>'bonusDeckSlot') = 'true' THEN
    v_economy := true;
  END IF;
  IF COALESCE(v_acc->>'hasBattlePassPremium', 'false') = 'true'
     AND p_save ? 'unlockedCosmetics'
     AND pg_catalog.jsonb_typeof(p_save->'unlockedCosmetics') = 'array' THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{unlockedCosmetics}', p_save->'unlockedCosmetics');
  ELSIF p_save ? 'unlockedCosmetics'
     AND (p_save->'unlockedCosmetics')::text IS DISTINCT FROM COALESCE(v_acc->'unlockedCosmetics', '[]'::jsonb)::text THEN
    v_economy := true;
  END IF;

  v_card_packs := COALESCE(public.economy_int(v_acc, 'seasonXP', 0, 100000000), 0)::integer;
  IF p_save ? 'seasonXP' THEN
    v_id := COALESCE(public.economy_int(p_save, 'seasonXP', 0, 100000000), v_card_packs)::integer;
    v_pack_room := GREATEST(0, v_life - v_base_life)::integer;
    IF v_id > v_card_packs + v_pack_room THEN
      v_id := v_card_packs + v_pack_room;
      v_economy := true;
    END IF;
    v_acc := pg_catalog.jsonb_set(v_acc, '{seasonXP}', pg_catalog.to_jsonb(v_id));
  END IF;

  v_ceiling := v_base_coins + v_pending + v_gem_left * 60;
  IF p_save ? 'coins' THEN
    v_coins := COALESCE(public.economy_int(p_save, 'coins', 0, 2000000000), v_base_coins);
    IF public.economy_int(p_save, 'coins', 0, 2000000000) IS NULL THEN v_economy := true; END IF;
  ELSE
    v_coins := v_base_coins;
  END IF;
  IF v_coins > v_ceiling THEN
    v_coins := v_ceiling;
    v_economy := true;
  END IF;
  -- Fold the grant cursors by what this upload actually took. Untaken
  -- grants stay pending so another device still receives them.
  v_taken := GREATEST(0, v_coins - v_base_coins);
  v_wallet.bonus_bank := v_wallet.bonus_bank + v_bonus;
  IF v_taken > 0 THEN
    IF v_taken >= v_wallet.bonus_bank THEN
      v_taken := v_taken - v_wallet.bonus_bank;
      v_wallet.bonus_bank := 0;
    ELSE
      v_wallet.bonus_bank := v_wallet.bonus_bank - v_taken::integer;
      v_taken := 0;
    END IF;
  END IF;
  IF v_taken > 0 THEN
    IF v_taken >= GREATEST(0, v_player - v_wallet.players_coins_mark) THEN
      v_taken := v_taken - GREATEST(0, v_player - v_wallet.players_coins_mark);
      v_wallet.players_coins_mark := v_player;
    ELSE
      v_wallet.players_coins_mark := v_wallet.players_coins_mark + v_taken::integer;
      v_taken := 0;
    END IF;
  END IF;
  IF v_taken > 0 THEN
    IF v_taken >= GREATEST(0, v_party - v_wallet.party_mark) THEN
      v_taken := v_taken - GREATEST(0, v_party - v_wallet.party_mark);
      v_wallet.party_mark := v_party;
    ELSE
      v_wallet.party_mark := v_wallet.party_mark + v_taken::integer;
      v_taken := 0;
    END IF;
  END IF;
  IF v_taken > 0 THEN
    v_wallet.pack_coins_mark := LEAST(
      v_pack_coins,
      v_wallet.pack_coins_mark + v_taken::integer
    );
  END IF;

  v_pack_bank := v_wallet.pack_bank;
  IF p_save ? 'cardPacks' THEN
    v_card_packs := COALESCE(public.economy_int(p_save, 'cardPacks', 0, 100000), public.economy_int(v_acc, 'cardPacks', 0, 100000))::integer;
  ELSE
    v_card_packs := COALESCE(public.economy_int(v_acc, 'cardPacks', 0, 100000), 0)::integer;
  END IF;
  v_pack_room := v_pack_bank + floor(GREATEST(0, v_ceiling - v_coins) / 160.0)::integer;
  IF v_card_packs > COALESCE(public.economy_int(v_acc, 'cardPacks', 0, 100000), 0) + v_pack_room THEN
    v_card_packs := COALESCE(public.economy_int(v_acc, 'cardPacks', 0, 100000), 0)::integer + v_pack_room;
    v_economy := true;
  END IF;
  v_wallet.pack_bank := GREATEST(0, v_pack_bank - GREATEST(0, v_card_packs - COALESCE(public.economy_int(v_acc, 'cardPacks', 0, 100000), 0)::integer));

  SELECT COALESCE(array_agg(DISTINCT k), ARRAY[]::TEXT[]) INTO v_owned
  FROM (
    SELECT public.economy_card_key(value) AS k
    FROM pg_catalog.jsonb_array_elements(
      CASE WHEN pg_catalog.jsonb_typeof(v_acc->'ownedCards') = 'array' THEN v_acc->'ownedCards' ELSE '[]'::jsonb END
    )
  ) s WHERE k IS NOT NULL;

  SELECT COALESCE(array_agg(DISTINCT k), ARRAY[]::TEXT[]) INTO v_allowed
  FROM (
    SELECT public.economy_card_key(pg_catalog.to_jsonb(x)) AS k
    FROM public.pack_receipts r
    CROSS JOIN LATERAL pg_catalog.unnest(COALESCE(r.card_ids, ARRAY[]::text[]) || COALESCE(r.kept_ids, ARRAY[]::text[])) AS x
    WHERE r.user_id = p_uid
  ) s WHERE k IS NOT NULL;

  v_slots := v_wallet.card_slots;
  IF p_save ? 'ownedCards' AND pg_catalog.jsonb_typeof(p_save->'ownedCards') = 'array' THEN
    SELECT COALESCE(array_agg(k ORDER BY ord), ARRAY[]::TEXT[]) INTO v_incoming
    FROM (
      SELECT public.economy_card_key(value) AS k, ord
      FROM pg_catalog.jsonb_array_elements(p_save->'ownedCards') WITH ORDINALITY AS e(value, ord)
    ) s WHERE k IS NOT NULL;
  ELSE
    v_incoming := v_owned;
  END IF;

  IF v_incoming IS NULL THEN v_incoming := ARRAY[]::TEXT[]; END IF;
  IF v_owned IS NULL THEN v_owned := ARRAY[]::TEXT[]; END IF;
  IF v_allowed IS NULL THEN v_allowed := ARRAY[]::TEXT[]; END IF;
  FOREACH v_key_id IN ARRAY v_incoming LOOP
    IF v_key_id = ANY (v_kept) THEN CONTINUE; END IF;
    IF v_key_id = ANY (v_owned) OR v_key_id = ANY (v_allowed) THEN
      v_kept := v_kept || v_key_id;
    ELSIF v_slots > 0 THEN
      v_slots := v_slots - 1;
      v_kept := v_kept || v_key_id;
    ELSE
      v_dropped := true;
    END IF;
  END LOOP;
  -- Write numbers back as numbers and slugs back as strings.
  SELECT COALESCE(pg_catalog.jsonb_agg(
    CASE WHEN k ~ '^[0-9]+$' THEN pg_catalog.to_jsonb(k::integer) ELSE pg_catalog.to_jsonb(k) END
    ORDER BY ord), '[]'::jsonb) INTO v_kept_json
  FROM pg_catalog.unnest(v_kept) WITH ORDINALITY AS u(k, ord);
  IF v_dropped THEN v_economy := true; END IF;
  v_wallet.card_slots := v_slots;

  -- Stamps. Missing keeps the accepted value. Future and backdated do too.
  FOREACH v_key IN ARRAY v_stamps LOOP
    v_prev := v_acc ->> v_key;
    IF NOT (p_save ? v_key) THEN CONTINUE; END IF;
    v_claimed_s := p_save ->> v_key;
    v_prev_ms := public.economy_stamp_ms(v_prev);
    v_claim_ms := public.economy_stamp_ms(v_claimed_s);
    IF v_claimed_s IS NULL OR v_claimed_s = '' THEN
      IF v_prev IS NOT NULL THEN v_timestamp := true; END IF;
      CONTINUE;
    END IF;
    IF v_claim_ms IS NULL
       OR v_claim_ms > v_day_ms + 86400000
       OR (v_prev_ms IS NOT NULL AND v_claim_ms < v_prev_ms) THEN
      v_timestamp := true;
      CONTINUE;
    END IF;
    v_acc := pg_catalog.jsonb_set(v_acc, ARRAY[v_key], pg_catalog.to_jsonb(v_claimed_s));
  END LOOP;

  v_season_now := public.economy_season_number(v_now);
  v_season_prev := NULLIF(substring(COALESCE(v_acc->>'seasonKey', '') FROM '^season-([0-9]+)$'), '')::integer;
  IF p_save ? 'seasonKey' THEN
    v_season_next := NULLIF(substring(COALESCE(p_save->>'seasonKey', '') FROM '^season-([0-9]+)$'), '')::integer;
    IF v_season_next IS NULL
       OR (v_season_prev IS NOT NULL AND v_season_next < v_season_prev)
       OR v_season_next > GREATEST(COALESCE(v_season_prev, 1), v_season_now) THEN
      v_timestamp := true;
    ELSE
      v_acc := pg_catalog.jsonb_set(v_acc, '{seasonKey}', pg_catalog.to_jsonb('season-' || v_season_next));
    END IF;
  END IF;

  v_doubler_cap := GREATEST(
    COALESCE(public.economy_int(v_acc, 'coinDoublerExpiresAt', 0, 9000000000000), 0),
    COALESCE((
      SELECT floor(pg_catalog.date_part('epoch', max(ends_at)) * 1000)::bigint
      FROM public.coin_doubler_spans WHERE user_id = p_uid
    ), 0)
  );
  IF p_save ? 'coinDoublerExpiresAt' THEN
    IF pg_catalog.jsonb_typeof(p_save->'coinDoublerExpiresAt') = 'null' THEN
      v_acc := pg_catalog.jsonb_set(v_acc, '{coinDoublerExpiresAt}', 'null'::jsonb);
    ELSE
      v_doubler := public.economy_int(p_save, 'coinDoublerExpiresAt', 0, 9000000000000);
      IF v_doubler IS NULL THEN
        v_timestamp := true;
      ELSIF v_doubler_cap <= 0 AND v_doubler > v_now_ms + 600000 THEN
        v_acc := pg_catalog.jsonb_set(v_acc, '{coinDoublerExpiresAt}', 'null'::jsonb);
        v_timestamp := true;
      ELSIF v_doubler_cap > 0 AND v_doubler > v_doubler_cap + 600000 THEN
        v_acc := pg_catalog.jsonb_set(v_acc, '{coinDoublerExpiresAt}', pg_catalog.to_jsonb(v_doubler_cap));
        v_timestamp := true;
      ELSE
        v_acc := pg_catalog.jsonb_set(v_acc, '{coinDoublerExpiresAt}', pg_catalog.to_jsonb(v_doubler));
      END IF;
    END IF;
  END IF;

  IF p_save ? 'crawlGateUntil' AND pg_catalog.jsonb_typeof(p_save->'crawlGateUntil') = 'number' THEN
    IF public.economy_int(p_save, 'crawlGateUntil', 0, 9000000000000) > v_now_ms + 86400000 + 600000 THEN
      v_timestamp := true;
    ELSE
      v_acc := pg_catalog.jsonb_set(
        v_acc, '{crawlGateUntil}',
        pg_catalog.to_jsonb(public.economy_int(p_save, 'crawlGateUntil', 0, 9000000000000))
      );
    END IF;
  END IF;

  v_wallet.gem_bank := GREATEST(0, v_gem_bank - GREATEST(0, v_gems - v_base_gems))::integer;
  v_wallet.purchased_gems_mark := v_purchased;
  v_wallet.battles_mark := v_wallet.battles_mark + LEAST(
    GREATEST(0, v_battles - v_wallet.battles_mark),
    ceil(GREATEST(0, v_life - v_base_life) / 50.0)
  )::integer;
  v_wallet.pack_rows_mark := v_pack_rows;

  v_acc := pg_catalog.jsonb_set(v_acc, '{coins}', pg_catalog.to_jsonb(v_coins));
  v_acc := pg_catalog.jsonb_set(v_acc, '{gems}', pg_catalog.to_jsonb(v_gems));
  v_acc := pg_catalog.jsonb_set(v_acc, '{level}', pg_catalog.to_jsonb(v_level));
  v_acc := pg_catalog.jsonb_set(v_acc, '{xp}', pg_catalog.to_jsonb(v_xp));
  v_acc := pg_catalog.jsonb_set(v_acc, '{cardPacks}', pg_catalog.to_jsonb(v_card_packs));
  v_acc := pg_catalog.jsonb_set(v_acc, '{ownedCards}', v_kept_json);

  IF v_level <> v_base_level OR v_xp <> v_base_xp OR v_coins <> v_base_coins OR v_gems <> v_base_gems OR v_dropped THEN
    v_wallet.economy_rev := v_wallet.economy_rev + 1;
  END IF;
  v_mac := public.economy_hmac(public.economy_canonical(v_acc, v_wallet.economy_rev));
  UPDATE public.economy_wallet SET
    accepted = v_acc,
    players_coins_mark = v_wallet.players_coins_mark,
    purchased_gems_mark = v_wallet.purchased_gems_mark,
    party_mark = v_wallet.party_mark,
    pack_coins_mark = v_wallet.pack_coins_mark,
    battles_mark = v_wallet.battles_mark,
    pack_rows_mark = v_wallet.pack_rows_mark,
    gem_bank = v_wallet.gem_bank,
    card_slots = v_wallet.card_slots,
    pack_bank = v_wallet.pack_bank,
    premium_bank = COALESCE(v_wallet.premium_bank, 0),
    legendary_bank = COALESCE(v_wallet.legendary_bank, 0),
    bonus_bank = v_wallet.bonus_bank,
    economy_rev = v_wallet.economy_rev,
    mac = v_mac
  WHERE user_id = p_uid;

  IF v_economy THEN
    PERFORM public.economy_log(p_uid, 'economy', pg_catalog.jsonb_build_object(
      'coins', v_coins, 'gems', v_gems, 'level', v_level, 'cards', pg_catalog.cardinality(v_kept)
    ));
  END IF;
  IF v_timestamp THEN
    PERFORM public.economy_log(p_uid, 'timestamp', '{}'::jsonb);
  END IF;
  IF v_integrity THEN
    PERFORM public.economy_log(p_uid, 'integrity', '{}'::jsonb);
  END IF;
  IF v_replay THEN
    PERFORM public.economy_log(p_uid, 'replay', pg_catalog.jsonb_build_object('economyRev', v_wallet.economy_rev));
  END IF;

  v_save := COALESCE(p_save, '{}'::jsonb)
    - 'rating' - 'pvpRating' - 'ladderRating' - 'mmr' - 'economyMac';
  v_save := v_save || v_acc;
  RETURN pg_catalog.jsonb_build_object(
    'save', v_save,
    'clamped', (v_economy OR v_timestamp OR v_integrity OR v_replay),
    'notice', CASE
      WHEN v_economy OR v_timestamp OR v_integrity OR v_replay THEN v_notice
      ELSE NULL
    END
  );
END;
$$;

ALTER FUNCTION public.reconcile_uploaded_save(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reconcile_uploaded_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.economy_take_upload(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wallet  public.economy_wallet%ROWTYPE;
  v_before  JSONB;
  v_balance BIGINT;
  v_bought  INTEGER;
  v_applied JSONB;
  v_marks   JSONB := public.economy_ledger_marks(p_uid);
  v_caps    JSONB := public.economy_allowance();
  v_today   DATE := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  v_now_ms  BIGINT := floor(pg_catalog.date_part('epoch', pg_catalog.now()) * 1000)::bigint;
  v_acc     JSONB;
  v_used    JSONB;
  v_refused TEXT[] := ARRAY[]::TEXT[];
  v_key     TEXT;
  v_claim   BIGINT;
  v_got     BIGINT;
  v_cap     BIGINT;
  v_spent   BIGINT;
  v_take    BIGINT;
  v_debt    BIGINT;
  v_level   INTEGER;
  v_owned   TEXT[];
  v_cards   JSONB;
  v_sold    public.convenience_unlocks%ROWTYPE;
  v_short   BOOLEAN := false;
BEGIN
  SELECT * INTO v_wallet FROM public.economy_wallet WHERE user_id = p_uid FOR UPDATE;
  IF NOT FOUND THEN
    -- The account's first upload is what the next ones are measured from.
    RETURN public.reconcile_uploaded_save(p_uid, p_save);
  END IF;
  v_before := v_wallet.accepted;

  -- The ledger rules take a fall in gems for a spend, and pay for it in coins
  -- and packs. So they are shown what each save can spend today, purchases and
  -- all, and not a balance that a mark or a debt beside it can make up.
  SELECT gems, total_purchased INTO v_balance, v_bought FROM public.user_gems WHERE user_id = p_uid;
  v_balance := GREATEST(0, COALESCE(v_balance, 0));
  UPDATE public.economy_wallet SET
    accepted = v_before || pg_catalog.jsonb_build_object(
      'gems', GREATEST(0, public.economy_gems_earned(v_before) + v_balance)),
    purchased_gems_mark = COALESCE(v_bought, 0),
    gem_bank = 0
  WHERE user_id = p_uid;
  v_applied := public.reconcile_uploaded_save(p_uid, CASE
    WHEN public.economy_int(p_save, 'gems', 0, 2000000000) IS NULL THEN p_save
    ELSE p_save || pg_catalog.jsonb_build_object(
      'gems', GREATEST(0, public.economy_gems_earned(p_save) + v_balance)) END);

  SELECT * INTO v_wallet FROM public.economy_wallet WHERE user_id = p_uid;
  v_acc := v_wallet.accepted || pg_catalog.jsonb_build_object('gems', COALESCE(v_before->'gems', '0'::jsonb));
  v_used := CASE WHEN v_wallet.allow_day = v_today THEN v_wallet.allow_used ELSE '{}'::jsonb END;

  -- Amounts. XP is judged as one number, the lifetime behind level and xp.
  FOREACH v_key IN ARRAY ARRAY['coins', 'xp', 'seasonXP', 'cardPacks', 'premiumPacks', 'legendaryPacks'] LOOP
    IF v_key = 'xp' THEN
      CONTINUE WHEN public.economy_int(p_save, 'level', 1, 200) IS NULL
        OR public.economy_int(p_save, 'xp', 0, 100000000) IS NULL;
      v_claim := public.economy_lifetime(
        public.economy_int(p_save, 'level', 1, 200)::integer, public.economy_int(p_save, 'xp', 0, 100000000)::integer);
      v_got := public.economy_lifetime(
        COALESCE(public.economy_int(v_acc, 'level', 1, 200), 1)::integer,
        COALESCE(public.economy_int(v_acc, 'xp', 0, 100000000), 0)::integer);
    ELSE
      v_claim := public.economy_int(p_save, v_key, 0, 2000000000);
      v_got := COALESCE(public.economy_int(v_acc, v_key, 0, 2000000000), 0);
    END IF;
    CONTINUE WHEN v_claim IS NULL OR v_claim <= v_got;
    v_cap := (v_caps->>v_key)::bigint;
    v_spent := COALESCE((v_used->>v_key)::bigint, 0);
    v_take := LEAST(v_claim - v_got, GREATEST(0, v_cap - v_spent));
    IF v_take < v_claim - v_got THEN
      v_refused := v_refused || v_key;
    END IF;
    CONTINUE WHEN v_take = 0;
    v_used := v_used || pg_catalog.jsonb_build_object(v_key, v_spent + v_take);
    v_acc := v_acc || CASE WHEN v_key = 'xp' THEN public.economy_progress(v_got + v_take)
      ELSE pg_catalog.jsonb_build_object(v_key, v_got + v_take) END;
  END LOOP;
  v_level := COALESCE(public.economy_int(v_acc, 'level', 1, 200), 1)::integer;

  -- Gems, with the save's own books. Judged by what was earned: how many were
  -- bought is user_gems' to say, and each reader is given that by the mark.
  v_claim := public.economy_int(p_save, 'gems', 0, 2000000000);
  IF v_claim IS NOT NULL THEN
    v_debt := COALESCE(public.economy_int(p_save, 'gemDebt', 0, 2000000000), 0);
    v_acc := v_acc || pg_catalog.jsonb_build_object(
      'gems', v_claim,
      'gemDebt', v_debt,
      'lastSyncedServerGems', COALESCE(public.economy_int(p_save, 'lastSyncedServerGems', 0, 2000000000), 0),
      'pendingGemCharges', pg_catalog.to_jsonb(public.economy_charges(p_save))
    );
    v_got := GREATEST(0, public.economy_gems_earned(v_acc) - public.economy_gems_earned(v_before));
    v_spent := COALESCE((v_used->>'gems')::bigint, 0);
    v_take := LEAST(v_got, GREATEST(0, (v_caps->>'gems')::bigint - v_spent));
    IF v_take > 0 THEN
      v_used := v_used || pg_catalog.jsonb_build_object('gems', v_spent + v_take);
    END IF;
    IF v_take < v_got THEN
      v_refused := v_refused || 'gems'::text;
      v_claim := v_claim - (v_got - v_take);
      v_acc := v_acc || pg_catalog.jsonb_build_object(
        'gems', GREATEST(0, v_claim), 'gemDebt', v_debt + GREATEST(0, -v_claim));
    END IF;
  END IF;

  -- The Premium Pass, when the gems that paid for it were earned ones the
  -- account had not heard of.
  IF p_save->'hasBattlePassPremium' = 'true'::jsonb AND v_acc->'hasBattlePassPremium' IS DISTINCT FROM 'true'::jsonb THEN
    v_spent := COALESCE((v_used->>'gems')::bigint, 0);
    v_cap := (v_caps->>'passGems')::bigint;
    IF v_spent + v_cap <= (v_caps->>'gems')::bigint THEN
      v_used := v_used || pg_catalog.jsonb_build_object('gems', v_spent + v_cap);
      v_acc := v_acc || '{"hasBattlePassPremium": true}'::jsonb;
    ELSE
      v_refused := v_refused || 'hasBattlePassPremium'::text;
    END IF;
  END IF;

  -- Cards paid as rewards. The upload's order, without what is no card.
  IF pg_catalog.jsonb_typeof(p_save->'ownedCards') = 'array' THEN
    SELECT COALESCE(pg_catalog.array_agg(public.economy_card_key(e.value)), ARRAY[]::TEXT[]) INTO v_owned
    FROM pg_catalog.jsonb_array_elements(COALESCE(v_acc->'ownedCards', '[]'::jsonb)) AS e(value);
    v_cap := (v_caps->>'cards')::bigint;
    v_spent := COALESCE((v_used->>'cards')::bigint, 0);
    WITH claimed AS (
      SELECT k, min(ord) AS ord
      FROM (
        SELECT public.economy_card_key(e.value) AS k, e.ord
        FROM pg_catalog.jsonb_array_elements(p_save->'ownedCards') WITH ORDINALITY AS e(value, ord)
      ) AS c
      WHERE k IS NOT NULL
      GROUP BY k
    ), judged AS (
      SELECT k, ord, k = ANY (v_owned) AS held,
        pg_catalog.count(*) FILTER (WHERE NOT (k = ANY (v_owned))) OVER (ORDER BY ord) AS nth
      FROM claimed
    )
    SELECT
      COALESCE(pg_catalog.jsonb_agg(
        CASE WHEN k ~ '^[0-9]+$' THEN pg_catalog.to_jsonb(k::integer) ELSE pg_catalog.to_jsonb(k) END ORDER BY ord
      ) FILTER (WHERE held OR nth <= v_cap - v_spent), '[]'::jsonb),
      pg_catalog.count(*) FILTER (WHERE NOT held AND nth <= v_cap - v_spent),
      pg_catalog.count(*) FILTER (WHERE NOT held)
      INTO v_cards, v_take, v_claim
    FROM judged;
    v_acc := v_acc || pg_catalog.jsonb_build_object('ownedCards', v_cards);
    IF v_take > 0 THEN
      v_used := v_used || pg_catalog.jsonb_build_object('cards', v_spent + v_take);
    END IF;
    IF v_take < v_claim THEN
      v_refused := v_refused || 'ownedCards'::text;
    END IF;
  END IF;

  -- Stars, cosmetics and plaques have no price of their own: well-formed is
  -- all that is asked. As claimed rather than added to, so a reset empties them.
  IF pg_catalog.jsonb_typeof(p_save->'cardStars') = 'object' THEN
    SELECT COALESCE(pg_catalog.jsonb_object_agg(s.key, s.value), '{}'::jsonb) INTO v_cards
    FROM pg_catalog.jsonb_each(p_save->'cardStars') AS s
    WHERE s.value IN ('1'::jsonb, '2'::jsonb, '3'::jsonb)
      AND EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(v_acc->'ownedCards') AS c(id)
        WHERE public.economy_card_key(c.id) = s.key
      );
    v_acc := v_acc || pg_catalog.jsonb_build_object('cardStars', v_cards);
  END IF;
  IF pg_catalog.jsonb_typeof(p_save->'unlockedCosmetics') = 'array' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(c.id ORDER BY c.ord), '[]'::jsonb) INTO v_cards
    FROM (
      SELECT e.id, e.ord FROM pg_catalog.jsonb_array_elements_text(p_save->'unlockedCosmetics') WITH ORDINALITY AS e(id, ord)
      WHERE e.id ~ '^[a-z0-9-]{1,40}$' ORDER BY e.ord LIMIT 60
    ) AS c;
    v_acc := v_acc || pg_catalog.jsonb_build_object('unlockedCosmetics', v_cards);
  END IF;
  IF pg_catalog.jsonb_typeof(p_save->'claimedPlaques') = 'array' THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(e.id ORDER BY e.ord), '[]'::jsonb) INTO v_cards
    FROM pg_catalog.jsonb_array_elements_text(p_save->'claimedPlaques') WITH ORDINALITY AS e(id, ord)
    WHERE (e.id = 'plaque_10' AND v_level >= 10) OR (e.id = 'plaque_25' AND v_level >= 25)
      OR (e.id = 'plaque_50' AND v_level >= 50);
    v_acc := v_acc || pg_catalog.jsonb_build_object('claimedPlaques', v_cards);
  END IF;

  -- Shortcuts bought with earned gems. One sold on the server stays sold.
  SELECT * INTO v_sold FROM public.convenience_unlocks WHERE user_id = p_uid;
  FOREACH v_key IN ARRAY ARRAY['decksUnlocked', 'storageUnlocked', 'instantOpen', 'bonusDeckSlot'] LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(p_save->v_key) IS DISTINCT FROM 'boolean';
    v_acc := v_acc || pg_catalog.jsonb_build_object(v_key, (p_save->>v_key)::boolean OR COALESCE(CASE v_key
      WHEN 'decksUnlocked' THEN v_sold.deck_slots
      WHEN 'storageUnlocked' THEN v_sold.storage
      WHEN 'instantOpen' THEN v_sold.instant_open
      ELSE (v_marks->>'purchased')::bigint > 0
    END, false));
  END LOOP;

  v_claim := public.economy_int(p_save, 'coinDoublerExpiresAt', 0, 9000000000000);
  IF v_claim > COALESCE(public.economy_int(v_acc, 'coinDoublerExpiresAt', 0, 9000000000000), 0) THEN
    IF v_claim <= v_now_ms + (v_caps->>'doublerDays')::bigint * 86400000 THEN
      v_acc := v_acc || pg_catalog.jsonb_build_object('coinDoublerExpiresAt', v_claim);
    ELSE
      v_refused := v_refused || 'coinDoublerExpiresAt'::text;
    END IF;
  END IF;

  -- The ledgers up to now are in this save: what the device did not claim, it
  -- has spent. Left pending, they were paid to the next device to read it.
  UPDATE public.economy_wallet SET
    accepted = v_acc,
    allow_day = v_today,
    allow_used = v_used,
    players_coins_mark = GREATEST(0, COALESCE((v_marks->>'playerCoins')::integer, 0)),
    party_mark = GREATEST(0, COALESCE((v_marks->>'party')::integer, 0)),
    pack_coins_mark = GREATEST(0, COALESCE((v_marks->>'packCoins')::integer, 0)),
    bonus_bank = 0,
    gem_bank = 0,
    pack_bank = 0,
    premium_bank = 0,
    legendary_bank = 0,
    card_slots = 0,
    -- With the write this one goes over: an account's first save, and one from
    -- before there was a list, are in no list yet.
    writes = public.economy_note_write(
      public.economy_note_write(v_wallet.writes,
        (SELECT s.save->>'writeId' FROM public.player_saves s WHERE s.user_id = p_uid)),
      p_save->>'writeId'),
    mac = public.economy_hmac(public.economy_canonical(v_acc, v_wallet.economy_rev))
  WHERE user_id = p_uid;

  IF pg_catalog.cardinality(v_refused) > 0 THEN
    PERFORM public.economy_log(p_uid, 'allowance', pg_catalog.jsonb_build_object('refused', pg_catalog.to_jsonb(v_refused)));
  END IF;

  -- Say so only when something claimed was not kept, not when a shortcut the
  -- server sold was missing from the claim.
  SELECT pg_catalog.bool_or(p_save->a.key IS DISTINCT FROM a.value) INTO v_short
  FROM pg_catalog.jsonb_each(v_acc) AS a
  WHERE p_save ? a.key AND a.value <> 'true'::jsonb;
  v_short := COALESCE(v_short, false);
  RETURN v_applied || pg_catalog.jsonb_build_object(
    'save', (v_applied->'save') || v_acc,
    'clamped', v_short,
    'notice', CASE WHEN v_short
      THEN 'The house corrected the till. What you keep is what this account has earned.' ELSE NULL END
  );
END;
$$;

ALTER FUNCTION public.economy_take_upload(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.economy_take_upload(UUID, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.project_uploaded_save(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_save    JSONB;
  v_balance BIGINT;
  v_bought  INTEGER;
  v_sold    public.convenience_unlocks%ROWTYPE;
  v_doubler BIGINT;
BEGIN
  IF p_save IS NULL OR p_uid IS NULL THEN
    RETURN p_save;
  END IF;
  v_save := (p_save - 'rating' - 'pvpRating' - 'ladderRating' - 'mmr' - 'economyMac')
    || COALESCE((SELECT w.accepted FROM public.economy_wallet w WHERE w.user_id = p_uid), '{}'::jsonb);
  SELECT gems, total_purchased INTO v_balance, v_bought FROM public.user_gems WHERE user_id = p_uid;
  v_save := v_save || public.economy_settle_gems(v_save, v_balance);
  -- The deck slot a first purchase brings. The game adds it when it counts the
  -- purchase, and here that is done.
  IF v_bought > 0 THEN
    v_save := v_save || '{"bonusDeckSlot": true}'::jsonb;
  END IF;

  SELECT * INTO v_sold FROM public.convenience_unlocks WHERE user_id = p_uid;
  IF v_sold.deck_slots THEN v_save := v_save || '{"decksUnlocked": true}'::jsonb; END IF;
  IF v_sold.storage THEN v_save := v_save || '{"storageUnlocked": true}'::jsonb; END IF;
  IF v_sold.instant_open THEN v_save := v_save || '{"instantOpen": true}'::jsonb; END IF;

  -- A doubler still running, to the later of the two ends. One that has run out
  -- is left as the save has it.
  SELECT floor(pg_catalog.date_part('epoch', max(ends_at)) * 1000)::bigint INTO v_doubler
  FROM public.coin_doubler_spans WHERE user_id = p_uid AND ends_at > pg_catalog.now();
  IF v_doubler > COALESCE(public.economy_int(v_save, 'coinDoublerExpiresAt', 0, 9000000000000), 0) THEN
    v_save := v_save || pg_catalog.jsonb_build_object('coinDoublerExpiresAt', v_doubler);
  END IF;
  -- Packs a reward claim banked and this save has not taken yet.
  v_save := v_save || pg_catalog.jsonb_build_object(
    'premiumPacks', COALESCE(public.economy_int(v_save, 'premiumPacks', 0, 100000), 0)
      + COALESCE((SELECT w.premium_bank FROM public.economy_wallet w WHERE w.user_id = p_uid), 0),
    'legendaryPacks', COALESCE(public.economy_int(v_save, 'legendaryPacks', 0, 100000), 0)
      + COALESCE((SELECT w.legendary_bank FROM public.economy_wallet w WHERE w.user_id = p_uid), 0),
    'cardPacks', COALESCE(public.economy_int(v_save, 'cardPacks', 0, 100000), 0)
      + COALESCE((SELECT w.pack_bank FROM public.economy_wallet w WHERE w.user_id = p_uid), 0)
  );
  RETURN v_save;
END;
$$;

ALTER FUNCTION public.project_uploaded_save(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.project_uploaded_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;
