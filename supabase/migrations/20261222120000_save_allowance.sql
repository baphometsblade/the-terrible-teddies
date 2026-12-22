-- What a player earned stays on their account.
--
-- 20261215200000 keeps an upload down to what the server's ledgers explain:
-- battles, purchases, daily grants, pack receipts. The game pays far more
-- than that. Battle Pass tiles, challenges, level and plaque rewards,
-- achievements, card stars and everything bought with earned gems have no
-- ledger, so the account's copy lost all of them, and a player who opened the
-- game on a second device found them gone.
--
-- Each account now has a daily allowance on top of its ledgers. It is set well
-- above every reward in the game added together (TILL_REACH in
-- src/lib/saveEconomy.js holds the same numbers, and saveEconomySql.test.js
-- fails if the two differ). A balance typed into the browser is cut down to
-- it, and logged. What it gives up is telling a small forgery from a reward:
-- the player's own device never could, a new account's first save is taken as
-- it is, and bought gems are kept in user_gems, which this never writes. A
-- brawl does check a deck against the save's cards, so new cards that no pack
-- receipt explains are held to twenty a day; the rest follow the day after.
--
-- Four more corrections:
--  - The gem books (lastSyncedServerGems, pendingGemCharges, gemDebt) follow
--    the upload. They were frozen at the account's first save, so the next
--    device to read it credited old purchases again.
--  - Reading a save no longer adds coins, packs and gems the server thinks are
--    uncollected. The device that earned them has them already, and they were
--    paid again each time something was bought before the save went up.
--  - Reading a save settles its gems with the purchases made since, by the
--    rules the game itself uses (reconcileServerGems in gameStore.js), and
--    says so (gems_settled), so the game need not work it out with two more
--    requests.
--  - It also names the last write each device made (writes). A page that closes
--    never hears the answer to its last send, and could not tell a send that
--    landed from one that was lost once another device had played.
--
-- Safe to run twice. Clients from before it keep working: the functions take
-- and return what they did.

ALTER TABLE public.economy_wallet
  ADD COLUMN IF NOT EXISTS allow_day  DATE,
  ADD COLUMN IF NOT EXISTS allow_used JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS writes     JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.save_tamper_log DROP CONSTRAINT IF EXISTS save_tamper_log_reason;
ALTER TABLE public.save_tamper_log ADD CONSTRAINT save_tamper_log_reason
  CHECK (reason IN ('economy', 'timestamp', 'integrity', 'replay', 'allowance'));

-- The most an account can gain in one UTC day beyond its ledgers.
CREATE OR REPLACE FUNCTION public.economy_allowance()
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT '{
    "coins": 100000, "gems": 1500, "xp": 25000, "seasonXP": 25000,
    "cardPacks": 500, "premiumPacks": 500, "legendaryPacks": 500,
    "cards": 20, "doublerDays": 60, "passGems": 500
  }'::jsonb
$$;

-- The save's list of gem charges the server has not been seen to take yet.
CREATE OR REPLACE FUNCTION public.economy_charges(p_save JSONB)
RETURNS BIGINT[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(c.gems ORDER BY c.ord), ARRAY[]::BIGINT[])
  FROM (
    SELECT (e.value #>> '{}')::bigint AS gems, e.ord
    FROM pg_catalog.jsonb_array_elements(
      CASE WHEN pg_catalog.jsonb_typeof(p_save->'pendingGemCharges') = 'array'
        THEN p_save->'pendingGemCharges' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS e(value, ord)
    WHERE pg_catalog.jsonb_typeof(e.value) = 'number' AND (e.value #>> '{}') ~ '^[1-9][0-9]{0,4}$'
    ORDER BY e.ord LIMIT 20
  ) AS c
$$;

-- What a save holds in gems that were earned, less what it has spent. A
-- purchase, a refund and a charge arriving move the balance and its mark
-- together, so this changes only when the player earns or spends.
CREATE OR REPLACE FUNCTION public.economy_gems_earned(p_save JSONB)
RETURNS BIGINT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(public.economy_int(p_save, 'gems', 0, 2000000000), 0)
    - COALESCE(public.economy_int(p_save, 'gemDebt', 0, 2000000000), 0)
    - COALESCE(public.economy_int(p_save, 'lastSyncedServerGems', 0, 2000000000), 0)
    + COALESCE((SELECT sum(c) FROM pg_catalog.unnest(public.economy_charges(p_save)) AS c), 0)::bigint
$$;

-- A save's gems and their books once the purchases, refunds and charges since
-- are counted: reconcileServerGems, on the server.
CREATE OR REPLACE FUNCTION public.economy_settle_gems(p_save JSONB, p_balance BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_gems  BIGINT := COALESCE(public.economy_int(p_save, 'gems', 0, 2000000000), 0);
  v_debt  BIGINT := COALESCE(public.economy_int(p_save, 'gemDebt', 0, 2000000000), 0);
  v_mark  BIGINT := COALESCE(public.economy_int(p_save, 'lastSyncedServerGems', 0, 2000000000), 0);
  v_due   BIGINT[] := public.economy_charges(p_save);
  v_moved BIGINT := GREATEST(0, COALESCE(p_balance, 0)) - v_mark;
  v_sums  BIGINT[] := ARRAY[0]::BIGINT[];
  v_masks INTEGER[] := ARRAY[0];
  v_next  BIGINT;
  v_at    INTEGER;
BEGIN
  IF v_moved = 0 THEN
    RETURN '{}'::jsonb;
  END IF;
  IF v_moved > 0 THEN
    -- What an earlier refund left owed is paid first.
    v_next := LEAST(v_debt, v_moved);
    v_debt := v_debt - v_next;
    v_gems := v_gems + v_moved - v_next;
  ELSE
    -- A fall that some of the pending charges add up to is those charges
    -- arriving: the save paid them when it bought. The prices are few, so the
    -- sums are; a list made up to have more is not looked through.
    FOR i IN 1 .. pg_catalog.cardinality(v_due) LOOP
      FOR j IN 1 .. pg_catalog.cardinality(v_sums) LOOP
        v_next := v_sums[j] + v_due[i];
        CONTINUE WHEN v_next > -v_moved OR v_next = ANY (v_sums);
        v_sums := v_sums || v_next;
        v_masks := v_masks || (v_masks[j] | (1 << (i - 1)));
      END LOOP;
      EXIT WHEN pg_catalog.cardinality(v_sums) > 1000;
    END LOOP;
    v_at := pg_catalog.array_position(v_sums, -v_moved);
    IF v_at IS NOT NULL THEN
      SELECT COALESCE(pg_catalog.array_agg(v_due[i] ORDER BY i), ARRAY[]::BIGINT[]) INTO v_due
      FROM pg_catalog.generate_subscripts(v_due, 1) AS i
      WHERE v_masks[v_at] & (1 << (i - 1)) = 0;
    ELSE
      v_next := v_gems + v_moved;
      v_gems := GREATEST(0, v_next);
      v_debt := v_debt + GREATEST(0, -v_next);
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'gems', v_gems,
    'gemDebt', v_debt,
    'lastSyncedServerGems', v_mark + v_moved,
    'pendingGemCharges', pg_catalog.to_jsonb(v_due)
  );
END;
$$;

-- The list of writes with one more: the newest of each page's, by the part of
-- the id the page gave itself.
CREATE OR REPLACE FUNCTION public.economy_note_write(p_writes JSONB, p_id TEXT)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN COALESCE(p_id, '') ~ '^[a-z0-9]{4,16}-[a-z0-9]{1,10}$' THEN COALESCE((
    SELECT pg_catalog.jsonb_agg(l.id ORDER BY l.ord) FROM (
      SELECT e.id, e.ord
      FROM pg_catalog.jsonb_array_elements_text(p_writes) WITH ORDINALITY AS e(id, ord)
      WHERE split_part(e.id, '-', 1) <> split_part(p_id, '-', 1)
      ORDER BY e.ord DESC LIMIT 19
    ) AS l
  ), '[]'::jsonb) || pg_catalog.jsonb_build_array(p_id) ELSE p_writes END
$$;

-- One upload: reconcile_uploaded_save cuts it down to the ledgers, then the
-- day's allowance gives back what it covers, and the save keeps its own books.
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

-- The save as another device should take it.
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
  RETURN v_save;
END;
$$;

-- As in 20261215200000, with gems_settled and writes.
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
  RETURN pg_catalog.jsonb_build_object(
    'rev', v_row.rev,
    'save', public.project_uploaded_save(v_uid, v_row.save),
    'updated_at', v_row.updated_at,
    'gems_settled', true,
    'writes', COALESCE((SELECT w.writes FROM public.economy_wallet w WHERE w.user_id = v_uid), '[]'::jsonb)
  );
END;
$$;

-- As in 20261215200000, with economy_take_upload where it called the clamp.
CREATE OR REPLACE FUNCTION public.put_player_save(p_save JSONB, p_base_rev BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_rev     BIGINT;
  v_at      TIMESTAMPTZ;
  v_applied JSONB;
  v_have    BIGINT;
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
  IF pg_catalog.octet_length(p_save::text) > 65536 THEN
    RAISE EXCEPTION 'save is larger than 64 KiB' USING ERRCODE = 'PT413';
  END IF;

  -- The id comes from the session. consume_rate_limit does not read auth.uid().
  IF NOT public.consume_rate_limit(v_uid, 'player_save', 30, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  IF p_base_rev = 0 THEN
    INSERT INTO public.player_saves (user_id, save, rev)
    VALUES (v_uid, p_save, 1)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING rev, updated_at INTO v_rev, v_at;
    IF v_rev IS NULL THEN
      SELECT rev, updated_at INTO v_rev, v_at FROM public.player_saves WHERE user_id = v_uid;
      RETURN pg_catalog.jsonb_build_object('ok', false, 'rev', COALESCE(v_rev, 0), 'updated_at', v_at);
    END IF;
    v_applied := public.anchor_economy_wallet(v_uid, p_save);
    UPDATE public.player_saves
       SET save = v_applied->'save'
     WHERE user_id = v_uid AND rev = 1
    RETURNING rev, updated_at INTO v_rev, v_at;
    RETURN v_applied || pg_catalog.jsonb_build_object('ok', true, 'rev', v_rev, 'updated_at', v_at);
  END IF;

  SELECT rev INTO v_have
  FROM public.player_saves
  WHERE user_id = v_uid AND rev = p_base_rev
  FOR UPDATE;
  IF NOT FOUND THEN
    SELECT rev, updated_at INTO v_rev, v_at FROM public.player_saves WHERE user_id = v_uid;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'rev', COALESCE(v_rev, 0), 'updated_at', v_at);
  END IF;

  v_applied := public.economy_take_upload(v_uid, p_save);
  UPDATE public.player_saves
     SET save = v_applied->'save', rev = rev + 1, updated_at = pg_catalog.now()
   WHERE user_id = v_uid AND rev = p_base_rev
  RETURNING rev, updated_at INTO v_rev, v_at;
  IF v_rev IS NULL THEN
    SELECT rev, updated_at INTO v_rev, v_at FROM public.player_saves WHERE user_id = v_uid;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'rev', COALESCE(v_rev, 0), 'updated_at', v_at);
  END IF;
  RETURN v_applied || pg_catalog.jsonb_build_object('ok', true, 'rev', v_rev, 'updated_at', v_at);
END;
$$;

-- The saves already here have the mark of their first upload beside gems that
-- count, or are still owed, every purchase since. Bring the two together, once:
-- a wallet that has been through economy_take_upload has books of its own.
-- A refund from before this is not taken here, since nothing says whether the
-- save had counted it and twice would be worse: the device that spent the gems
-- books it when it returns. The gem shop had never opened when this was
-- written; DEPLOYMENT.md says how to make sure nobody has bought any.
WITH books AS (
  SELECT w.user_id, w.economy_rev,
    w.accepted || pg_catalog.jsonb_build_object(
      'gems', GREATEST(0, COALESCE(public.economy_int(w.accepted, 'gems', 0, 2000000000), 0)
        + w.gem_bank + COALESCE(g.total_purchased, 0) - w.purchased_gems_mark),
      'lastSyncedServerGems', GREATEST(0, COALESCE(g.gems, 0)),
      'pendingGemCharges', '[]'::jsonb
    ) AS accepted,
    COALESCE(g.total_purchased, 0) AS purchased
  FROM public.economy_wallet w
  JOIN public.user_gems g ON g.user_id = w.user_id
  WHERE w.allow_day IS NULL
)
UPDATE public.economy_wallet w SET
  accepted = b.accepted,
  purchased_gems_mark = b.purchased,
  gem_bank = 0,
  mac = public.economy_hmac(public.economy_canonical(b.accepted, b.economy_rev))
FROM books b
WHERE w.user_id = b.user_id;

ALTER FUNCTION public.economy_allowance() OWNER TO postgres;
ALTER FUNCTION public.economy_charges(JSONB) OWNER TO postgres;
ALTER FUNCTION public.economy_gems_earned(JSONB) OWNER TO postgres;
ALTER FUNCTION public.economy_settle_gems(JSONB, BIGINT) OWNER TO postgres;
ALTER FUNCTION public.economy_note_write(JSONB, TEXT) OWNER TO postgres;
ALTER FUNCTION public.economy_take_upload(UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.project_uploaded_save(UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.get_player_save() OWNER TO postgres;
ALTER FUNCTION public.put_player_save(JSONB, BIGINT) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.economy_allowance() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_charges(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_gems_earned(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_settle_gems(JSONB, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_note_write(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_take_upload(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.project_uploaded_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_player_save() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_player_save() TO authenticated;
REVOKE ALL ON FUNCTION public.put_player_save(JSONB, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.put_player_save(JSONB, BIGINT) TO authenticated;
