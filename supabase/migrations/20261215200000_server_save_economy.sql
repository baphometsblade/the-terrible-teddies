-- The cloud save stops trusting the browser for the economy.
--
-- put_player_save used to store the JSON it was given. A edited local save
-- could raise coins, gems, cards, XP, level, packs and claim dates, and the
-- next device would adopt them. This file makes the server the authority
-- for those fields.
--
-- Grandfathering. Rows already in player_saves are copied once into
-- economy_wallet. That snapshot is the baseline: coins the account had
-- already uploaded are kept, and the ledger cursors are set to the ledgers
-- as they stand now, so those same grants are not paid a second time.
-- A brand-new account's first upload is that baseline too (there is no
-- older server save to prefer). After the baseline, an increase has to be
-- one the ledgers can explain. A decrease is a spend: it sticks, and a
-- later upload cannot put it back. Two devices therefore cannot silently
-- roll a granted coin balance backwards; a stale upload that does not know
-- about a grant leaves the grant pending, and get_player_save shows it.
--
-- What the ledgers explain:
--   coins  — growth in players.coins (battles, verified fights, and the
--            daily / morning grants this file now credits there), party
--            doors, pack-receipt sell-back, level-up bonuses for XP the
--            battle count allows, and coins bought with a gem drop at the
--            large-bag rate (60 a gem)
--   gems   — growth in user_gems.total_purchased, daily gem banks, minus a
--            fall in total_purchased (a reversal)
--   cards  — ids already accepted, ids named on pack receipts, and a slot
--            count the daily grant banked
--   XP     — 50 per server-counted battle since the cursor, the win amount
--   packs  — the daily pack bank, plus packs a coin or gem drop can pay for
--   unlocks — convenience_unlocks, a gem purchase for the bonus deck slot,
--            and a 500-gem drop for the premium pass
--
-- Timestamps. Claim dates cannot move backwards and cannot sit more than a
-- day past the server's UTC date. Epoch times cannot sit more than ten
-- minutes past the allowance (a sold doubler window, or 24h for a gate).
-- A future stamp that was already stored does not survive being sent again.
--
-- Integrity. economy_mac_key holds one random secret. Nothing grants it to
-- a client role, and no function returns it. Each accepted economy is stored
-- with an HMAC of its canonical text. A client-supplied economyMac that is
-- not that HMAC is logged. The secret is never compared in the browser.
-- economyRev is the server's counter. An older one on an upload is a replay
-- and is logged. An old save revision (put_player_save's base rev) is still
-- the compare-and-swap: a stale rev writes nothing.
--
-- Tamper log. save_tamper_log records economy, timestamp, integrity and
-- replay. The save is clamped, not deleted, so a cosmetic field on an
-- honest upload is kept and a bad coin number is put back to the ledger.
--
-- Rate limit. put_player_save derives the user from auth.uid() and passes
-- that id to consume_rate_limit. The helper is not client-callable. Over
-- the cap the write does not happen (PT429).
--
-- Daily and morning coins. Those grants were written to timed_coin_grants
-- and added on the device. The deferred trigger below also adds them to
-- players.coins, once, on insert. A replay inserts nothing, so it does not
-- pay twice. Fight and night rows are ignored here; those paths already
-- credit players.coins.
--
-- Old clients. They do not send economyMac or economyRev. Absence is not
-- tamper. A missing economy key keeps the accepted value. The response may
-- carry `clamped` and `notice`; a client that ignores unknown fields still
-- has a save the server clamped, so the account is not corrupted.
--
-- Residual. The first upload of an account that has never had a server save
-- is the baseline, including its coin balance. Challenge XP, plaque coins
-- and a card the daily grant paid as coins instead of a card are not a
-- ledger line. A gem drop in one upload can fund packs and coins at the
-- posted rates, which a cheat can aim at the best rate and still has to
-- spend the gems to do. Star steps are budgeted from new pack receipts.
-- Ranked rating is not a save field: rating, pvpRating, ladderRating and
-- mmr are stripped and ladder_players is never written from this path.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.economy_mac_key (
  id     SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  secret BYTEA NOT NULL
);

-- pgcrypto lands in public or extensions, depending on the host.
DO $$
DECLARE
  v_schema TEXT;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE p.proname = 'gen_random_bytes'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'integer'
  ORDER BY CASE n.nspname WHEN 'extensions' THEN 0 WHEN 'public' THEN 1 ELSE 2 END
  LIMIT 1;
  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'pgcrypto gen_random_bytes is not installed';
  END IF;
  EXECUTE format(
    'INSERT INTO public.economy_mac_key (id, secret) SELECT 1, %I.gen_random_bytes(32) WHERE NOT EXISTS (SELECT 1 FROM public.economy_mac_key WHERE id = 1)',
    v_schema
  );
END $$;

CREATE TABLE IF NOT EXISTS public.economy_wallet (
  user_id              UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  accepted             JSONB NOT NULL,
  players_coins_mark   INTEGER NOT NULL DEFAULT 0,
  purchased_gems_mark  INTEGER NOT NULL DEFAULT 0,
  party_mark           INTEGER NOT NULL DEFAULT 0,
  pack_coins_mark      INTEGER NOT NULL DEFAULT 0,
  battles_mark         INTEGER NOT NULL DEFAULT 0,
  pack_rows_mark       INTEGER NOT NULL DEFAULT 0,
  gem_bank             INTEGER NOT NULL DEFAULT 0,
  card_slots           INTEGER NOT NULL DEFAULT 0,
  pack_bank            INTEGER NOT NULL DEFAULT 0,
  bonus_bank           INTEGER NOT NULL DEFAULT 0,
  economy_rev          INTEGER NOT NULL DEFAULT 1,
  mac                  TEXT NOT NULL DEFAULT '',
  anchored_at          TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT economy_wallet_marks CHECK (
    players_coins_mark >= 0 AND purchased_gems_mark >= 0 AND party_mark >= 0
    AND pack_coins_mark >= 0 AND battles_mark >= 0 AND pack_rows_mark >= 0
    AND gem_bank >= 0 AND card_slots >= 0 AND pack_bank >= 0 AND bonus_bank >= 0
    AND economy_rev >= 1
  )
);

CREATE TABLE IF NOT EXISTS public.save_tamper_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  detail     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT save_tamper_log_reason CHECK (reason IN ('economy', 'timestamp', 'integrity', 'replay'))
);

CREATE INDEX IF NOT EXISTS save_tamper_log_user_idx
  ON public.save_tamper_log (user_id, created_at DESC);

ALTER TABLE public.economy_mac_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.economy_wallet ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.save_tamper_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.economy_mac_key FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.economy_wallet FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.save_tamper_log FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.economy_hmac(p_canonical TEXT)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_secret BYTEA;
  v_schema TEXT;
  v_out    TEXT;
BEGIN
  SELECT secret INTO v_secret FROM public.economy_mac_key WHERE id = 1;
  IF v_secret IS NULL THEN
    RETURN pg_catalog.md5(COALESCE(p_canonical, ''));
  END IF;

  SELECT n.nspname INTO v_schema
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE p.proname = 'hmac'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'bytea, bytea, text'
  ORDER BY CASE n.nspname WHEN 'extensions' THEN 0 WHEN 'public' THEN 1 ELSE 2 END
  LIMIT 1;

  IF v_schema IS NULL THEN
    RETURN pg_catalog.md5(pg_catalog.encode(v_secret, 'hex') || ':' || COALESCE(p_canonical, ''));
  END IF;

  EXECUTE format(
    'SELECT pg_catalog.encode(%I.hmac(pg_catalog.convert_to($1, ''UTF8''), $2, ''sha256''), ''hex'')',
    v_schema
  ) INTO v_out USING COALESCE(p_canonical, ''), v_secret;
  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_int(p_obj JSONB, p_key TEXT, p_lo BIGINT, p_hi BIGINT)
RETURNS BIGINT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_obj IS NULL OR NOT (p_obj ? p_key) OR pg_catalog.jsonb_typeof(p_obj -> p_key) <> 'number'
      THEN NULL
    ELSE LEAST(
      p_hi,
      GREATEST(p_lo, trunc((p_obj ->> p_key)::numeric))
    )::bigint
  END
$$;

CREATE OR REPLACE FUNCTION public.economy_lifetime(p_level INTEGER, p_xp INTEGER)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_level INTEGER := LEAST(200, GREATEST(1, COALESCE(p_level, 1)));
  v_life  BIGINT := GREATEST(0, LEAST(COALESCE(p_xp, 0), 100000000));
  v_i     INTEGER;
BEGIN
  IF v_level > 1 THEN
    FOR v_i IN 1 .. (v_level - 1) LOOP
      v_life := v_life + floor(100 * power(1.5::numeric, v_i - 1))::bigint;
    END LOOP;
  END IF;
  RETURN v_life;
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_progress(p_life BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_left  BIGINT := GREATEST(0, COALESCE(p_life, 0));
  v_level INTEGER := 1;
  v_need  BIGINT;
BEGIN
  WHILE v_level < 200 LOOP
    v_need := floor(100 * power(1.5::numeric, v_level - 1))::bigint;
    EXIT WHEN v_left < v_need;
    v_left := v_left - v_need;
    v_level := v_level + 1;
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('level', v_level, 'xp', v_left);
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_level_bonus(p_from INTEGER, p_to INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_from INTEGER := GREATEST(1, COALESCE(p_from, 1));
  v_to   INTEGER := GREATEST(v_from, LEAST(200, COALESCE(p_to, v_from)));
  v_bonus INTEGER := 0;
  v_level INTEGER;
BEGIN
  IF v_to > v_from THEN
    FOR v_level IN (v_from + 1) .. v_to LOOP
      v_bonus := v_bonus + 100 * v_level;
    END LOOP;
  END IF;
  RETURN v_bonus;
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_season_number(p_at TIMESTAMPTZ)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (
    floor((
      (EXTRACT(YEAR FROM (p_at AT TIME ZONE 'utc'))::integer - 2026) * 12
      + EXTRACT(MONTH FROM (p_at AT TIME ZONE 'utc'))::integer
      - 4
    ) / 3.0) + 1
  )::integer
$$;

-- Epoch ms of a JS toDateString ('Tue Dec 15 2026') or an ISO day, else NULL.
CREATE OR REPLACE FUNCTION public.economy_stamp_ms(p_text TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_mon   TEXT;
  v_day   INTEGER;
  v_year  INTEGER;
  v_month INTEGER;
  v_ts    TIMESTAMP;
BEGIN
  IF p_text IS NULL OR pg_catalog.char_length(p_text) > 40 THEN
    RETURN NULL;
  END IF;
  IF p_text ~ '^\d{4}-\d{2}-\d{2}$' THEN
    BEGIN
      v_ts := p_text::timestamp;
    EXCEPTION WHEN OTHERS THEN
      RETURN NULL;
    END;
    IF pg_catalog.to_char(v_ts, 'YYYY-MM-DD') IS DISTINCT FROM p_text THEN
      RETURN NULL;
    END IF;
    RETURN floor(pg_catalog.date_part('epoch', v_ts) * 1000)::bigint;
  END IF;
  IF p_text !~ '^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{1,2} [0-9]{4}$' THEN
    RETURN NULL;
  END IF;
  v_mon := split_part(p_text, ' ', 2);
  v_day := split_part(p_text, ' ', 3)::integer;
  v_year := split_part(p_text, ' ', 4)::integer;
  v_month := CASE v_mon
    WHEN 'Jan' THEN 1 WHEN 'Feb' THEN 2 WHEN 'Mar' THEN 3 WHEN 'Apr' THEN 4
    WHEN 'May' THEN 5 WHEN 'Jun' THEN 6 WHEN 'Jul' THEN 7 WHEN 'Aug' THEN 8
    WHEN 'Sep' THEN 9 WHEN 'Oct' THEN 10 WHEN 'Nov' THEN 11 ELSE 12
  END;
  BEGIN
    v_ts := pg_catalog.make_timestamp(v_year, v_month, v_day, 0, 0, 0);
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
  RETURN floor(pg_catalog.date_part('epoch', v_ts) * 1000)::bigint;
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_log(p_uid UUID, p_reason TEXT, p_detail JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_uid IS NULL OR p_reason IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.save_tamper_log (user_id, reason, detail)
  VALUES (p_uid, p_reason, COALESCE(p_detail, '{}'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_canonical(p_acc JSONB, p_rev INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT concat_ws('|',
    COALESCE(p_acc->>'coins', '0'),
    COALESCE(p_acc->>'gems', '0'),
    COALESCE(p_acc->>'gemDebt', '0'),
    COALESCE(p_acc->>'level', '1'),
    COALESCE(p_acc->>'xp', '0'),
    COALESCE(p_acc->>'seasonXP', '0'),
    COALESCE(p_acc->>'ownedCards', '[]'),
    COALESCE(p_acc->>'cardPacks', '0'),
    COALESCE(p_acc->>'premiumPacks', '0'),
    COALESCE(p_acc->>'legendaryPacks', '0'),
    COALESCE(p_acc->>'seasonKey', ''),
    COALESCE(p_acc->>'lastLoginDate', ''),
    COALESCE(p_acc->>'coinDoublerExpiresAt', ''),
    COALESCE(p_rev, 1)::text
  )
$$;


-- A card id as the save stores it: a number from 1 to 512, or a set card's
-- slug such as 'ck-top-up'. Anything else is not a card id.
CREATE OR REPLACE FUNCTION public.economy_card_key(p_val JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_val IS NULL THEN NULL
    WHEN pg_catalog.jsonb_typeof(p_val) = 'number'
      AND (p_val #>> '{}') ~ '^[0-9]+$'
      AND (p_val #>> '{}')::bigint BETWEEN 1 AND 512
      THEN ((p_val #>> '{}')::bigint)::text
    WHEN pg_catalog.jsonb_typeof(p_val) = 'string'
      AND (p_val #>> '{}') ~ '^[a-z][a-z0-9-]{1,39}$'
      THEN p_val #>> '{}'
    ELSE NULL
  END
$$;

-- Copy a first save's amounts. Stamps that are already in the future are
-- dropped. Ledger cursors are the caller's job.
CREATE OR REPLACE FUNCTION public.economy_slice(p_save JSONB, p_now TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_now_ms BIGINT := floor(pg_catalog.date_part('epoch', p_now) * 1000)::bigint;
  v_day    BIGINT;
  v_acc    JSONB := '{}'::jsonb;
  v_key    TEXT;
  v_stamp  TEXT;
  v_ms     BIGINT;
  v_stamps TEXT[] := ARRAY[
    'lastLoginDate', 'lastBattleDate', 'morningAfterDate', 'firstSeenDate',
    'dailyKey', 'sellbackDay', 'earnedOpensDay', 'packStreakDay',
    'skipDay', 'shieldBoughtDay', 'paidRerollDay',
    'dailyStatsDate', 'weeklyStatsDate', 'crawlClaimedWeek', 'catchUpWeek'
  ];
BEGIN
  v_day := floor(pg_catalog.date_part('epoch', pg_catalog.date_trunc('day', p_now AT TIME ZONE 'utc')) * 1000)::bigint;
  v_acc := pg_catalog.jsonb_build_object(
    'coins', COALESCE(public.economy_int(p_save, 'coins', 0, 2000000000), 0),
    'gems', COALESCE(public.economy_int(p_save, 'gems', 0, 2000000000), 0),
    'gemDebt', COALESCE(public.economy_int(p_save, 'gemDebt', 0, 10000000), 0),
    'lastSyncedServerGems', COALESCE(public.economy_int(p_save, 'lastSyncedServerGems', 0, 2000000000), 0),
    'xp', COALESCE(public.economy_int(p_save, 'xp', 0, 100000000), 0),
    'level', COALESCE(public.economy_int(p_save, 'level', 1, 200), 1),
    'seasonXP', COALESCE(public.economy_int(p_save, 'seasonXP', 0, 100000000), 0),
    'cardPacks', COALESCE(public.economy_int(p_save, 'cardPacks', 0, 100000), 0),
    'premiumPacks', COALESCE(public.economy_int(p_save, 'premiumPacks', 0, 100000), 0),
    'legendaryPacks', COALESCE(public.economy_int(p_save, 'legendaryPacks', 0, 100000), 0),
    'ownedCards', COALESCE(p_save->'ownedCards', '[]'::jsonb),
    'cardStars', COALESCE(p_save->'cardStars', '{}'::jsonb),
    'decksUnlocked', COALESCE(p_save->'decksUnlocked', 'false'::jsonb),
    'storageUnlocked', COALESCE(p_save->'storageUnlocked', 'false'::jsonb),
    'bonusDeckSlot', COALESCE(p_save->'bonusDeckSlot', 'false'::jsonb),
    'instantOpen', COALESCE(p_save->'instantOpen', 'false'::jsonb),
    'hasBattlePassPremium', COALESCE(p_save->'hasBattlePassPremium', 'false'::jsonb),
    'unlockedCosmetics', COALESCE(p_save->'unlockedCosmetics', '[]'::jsonb),
    'claimedPlaques', COALESCE(p_save->'claimedPlaques', '[]'::jsonb),
    'pendingGemCharges', COALESCE(p_save->'pendingGemCharges', '[]'::jsonb),
    'seasonKey', p_save->'seasonKey',
    'coinDoublerExpiresAt', p_save->'coinDoublerExpiresAt',
    'crawlGateUntil', p_save->'crawlGateUntil'
  );
  FOREACH v_key IN ARRAY v_stamps LOOP
    v_stamp := p_save ->> v_key;
    v_ms := public.economy_stamp_ms(v_stamp);
    IF v_stamp IS NULL THEN
      v_acc := v_acc || pg_catalog.jsonb_build_object(v_key, NULL);
    ELSIF v_ms IS NULL OR v_ms > v_day + 86400000 THEN
      v_acc := v_acc || pg_catalog.jsonb_build_object(v_key, NULL);
    ELSE
      v_acc := v_acc || pg_catalog.jsonb_build_object(v_key, v_stamp);
    END IF;
  END LOOP;
  -- A doubler date with no sold window cannot start in the future.
  IF public.economy_int(v_acc, 'coinDoublerExpiresAt', 0, 9000000000000) > v_now_ms + 600000 THEN
    v_acc := pg_catalog.jsonb_set(v_acc, '{coinDoublerExpiresAt}', 'null'::jsonb);
  END IF;
  RETURN v_acc;
END;
$$;

CREATE OR REPLACE FUNCTION public.economy_ledger_marks(p_uid UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_player_coins INTEGER := 0;
  v_battles      INTEGER := 0;
  v_purchased    INTEGER := 0;
  v_party        INTEGER := 0;
  v_pack_coins   INTEGER := 0;
  v_pack_rows    INTEGER := 0;
BEGIN
  SELECT COALESCE(coins, 0), COALESCE(total_battles, 0)
    INTO v_player_coins, v_battles
  FROM public.players WHERE user_id = p_uid;

  SELECT COALESCE(total_purchased, 0) INTO v_purchased
  FROM public.user_gems WHERE user_id = p_uid;

  SELECT COALESCE(sum(coins), 0)::integer INTO v_party
  FROM public.party_doors WHERE user_id = p_uid;

  SELECT COALESCE(sum(coins), 0)::integer, COALESCE(count(*), 0)::integer
    INTO v_pack_coins, v_pack_rows
  FROM public.pack_receipts WHERE user_id = p_uid;

  RETURN pg_catalog.jsonb_build_object(
    'playerCoins', COALESCE(v_player_coins, 0),
    'battles', COALESCE(v_battles, 0),
    'purchased', COALESCE(v_purchased, 0),
    'party', COALESCE(v_party, 0),
    'packCoins', COALESCE(v_pack_coins, 0),
    'packRows', COALESCE(v_pack_rows, 0)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.anchor_economy_wallet(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now    TIMESTAMPTZ := pg_catalog.now();
  v_slice  JSONB;
  v_marks  JSONB;
  v_mac    TEXT;
  v_save   JSONB;
  v_future BOOLEAN := false;
BEGIN
  IF p_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  v_slice := public.economy_slice(p_save, v_now);
  v_marks := public.economy_ledger_marks(p_uid);
  -- The amounts in the slice are the baseline. Cursors match the ledgers
  -- now, so those grants are not added on top of a save that already has them.
  v_mac := public.economy_hmac(public.economy_canonical(v_slice, 1));
  INSERT INTO public.economy_wallet (
    user_id, accepted, players_coins_mark, purchased_gems_mark, party_mark,
    pack_coins_mark, battles_mark, pack_rows_mark, mac
  ) VALUES (
    p_uid, v_slice,
    COALESCE((v_marks->>'playerCoins')::integer, 0),
    COALESCE((v_marks->>'purchased')::integer, 0),
    COALESCE((v_marks->>'party')::integer, 0),
    COALESCE((v_marks->>'packCoins')::integer, 0),
    COALESCE((v_marks->>'battles')::integer, 0),
    COALESCE((v_marks->>'packRows')::integer, 0),
    v_mac
  ) ON CONFLICT (user_id) DO NOTHING;

  v_save := COALESCE(p_save, '{}'::jsonb)
    - 'rating' - 'pvpRating' - 'ladderRating' - 'mmr' - 'economyMac';
  v_save := v_save || v_slice;
  IF p_save ? 'lastLoginDate' AND (v_slice->>'lastLoginDate') IS NULL AND (p_save->>'lastLoginDate') IS NOT NULL THEN
    v_future := true;
    PERFORM public.economy_log(p_uid, 'timestamp', pg_catalog.jsonb_build_object('field', 'lastLoginDate'));
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'save', v_save,
    'clamped', v_future,
    'notice', CASE WHEN v_future THEN 'The house corrected the till. What you keep is what this account has earned.' ELSE NULL END
  );
END;
$$;

-- Clamp one upload against the wallet. p_uid is the signed-in account; this
-- function is not granted to clients. put_player_save passes auth.uid().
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
    v_pack_room := floor(v_gem_left / 8.0)::integer;
    v_id := COALESCE(public.economy_int(p_save, 'legendaryPacks', 0, 100000), v_card_packs)::integer;
    IF v_id > v_card_packs + v_pack_room THEN
      v_id := v_card_packs + v_pack_room;
      v_economy := true;
    END IF;
    v_gem_left := v_gem_left - GREATEST(0, v_id - v_card_packs) * 8;
    v_acc := pg_catalog.jsonb_set(v_acc, '{legendaryPacks}', pg_catalog.to_jsonb(v_id));
  END IF;
  IF p_save ? 'premiumPacks' THEN
    v_card_packs := COALESCE(public.economy_int(v_acc, 'premiumPacks', 0, 100000), 0)::integer;
    v_pack_room := floor(v_gem_left / 4.0)::integer;
    v_id := COALESCE(public.economy_int(p_save, 'premiumPacks', 0, 100000), v_card_packs)::integer;
    IF v_id > v_card_packs + v_pack_room THEN
      v_id := v_card_packs + v_pack_room;
      v_economy := true;
    END IF;
    v_gem_left := v_gem_left - GREATEST(0, v_id - v_card_packs) * 4;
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

-- Reader view: accepted balances plus grants not taken yet. No write.
CREATE OR REPLACE FUNCTION public.project_uploaded_save(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wallet public.economy_wallet%ROWTYPE;
  v_marks  JSONB;
  v_acc    JSONB;
  v_coins  BIGINT;
  v_gems   BIGINT;
  v_player INTEGER;
  v_purchased INTEGER;
  v_party INTEGER;
  v_pack_coins INTEGER;
  v_pending BIGINT;
  v_gem_bank INTEGER;
  v_reversal INTEGER;
BEGIN
  IF p_save IS NULL OR p_uid IS NULL THEN
    RETURN p_save;
  END IF;
  SELECT * INTO v_wallet FROM public.economy_wallet WHERE user_id = p_uid;
  IF NOT FOUND THEN
    RETURN p_save - 'rating' - 'pvpRating' - 'ladderRating' - 'mmr' - 'economyMac';
  END IF;
  v_marks := public.economy_ledger_marks(p_uid);
  v_player := COALESCE((v_marks->>'playerCoins')::integer, 0);
  v_purchased := COALESCE((v_marks->>'purchased')::integer, 0);
  v_party := COALESCE((v_marks->>'party')::integer, 0);
  v_pack_coins := COALESCE((v_marks->>'packCoins')::integer, 0);
  v_acc := v_wallet.accepted;
  v_pending := GREATEST(0, v_player - v_wallet.players_coins_mark)
    + GREATEST(0, v_party - v_wallet.party_mark)
    + GREATEST(0, v_pack_coins - v_wallet.pack_coins_mark)
    + v_wallet.bonus_bank;
  v_coins := COALESCE(public.economy_int(v_acc, 'coins', 0, 2000000000), 0) + v_pending;
  v_gem_bank := v_wallet.gem_bank + GREATEST(0, v_purchased - v_wallet.purchased_gems_mark);
  v_reversal := GREATEST(0, v_wallet.purchased_gems_mark - v_purchased);
  v_gems := GREATEST(0, COALESCE(public.economy_int(v_acc, 'gems', 0, 2000000000), 0) + v_gem_bank - v_reversal);
  RETURN (p_save - 'rating' - 'pvpRating' - 'ladderRating' - 'mmr' - 'economyMac')
    || pg_catalog.jsonb_build_object(
      'coins', v_coins,
      'gems', v_gems,
      'level', COALESCE(public.economy_int(v_acc, 'level', 1, 200), 1),
      'xp', COALESCE(public.economy_int(v_acc, 'xp', 0, 100000000), 0),
      'cardPacks', COALESCE(public.economy_int(v_acc, 'cardPacks', 0, 100000), 0) + v_wallet.pack_bank,
      'ownedCards', COALESCE(v_acc->'ownedCards', '[]'::jsonb)
    );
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
  RETURN pg_catalog.jsonb_build_object(
    'rev', v_row.rev,
    'save', public.project_uploaded_save(v_uid, v_row.save),
    'updated_at', v_row.updated_at
  );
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

  v_applied := public.reconcile_uploaded_save(v_uid, p_save);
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

-- Daily and morning inserts credit players.coins. Deferred so the streak
-- update in the same command is visible, and so a rolled-back claim pays
-- nothing. Fight and night rows already credit players.coins themselves.
CREATE OR REPLACE FUNCTION public.economy_credit_timed_grant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_streak INTEGER := 1;
  v_day    INTEGER;
  v_gems   INTEGER := 0;
  v_cards  INTEGER := 0;
  v_packs  INTEGER := 0;
BEGIN
  IF NEW.kind IS NULL OR NEW.kind NOT IN ('daily', 'morning') THEN
    RETURN NEW;
  END IF;
  IF NEW.user_id IS NULL OR NEW.coins IS NULL OR NEW.coins <= 0 THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.players (user_id) VALUES (NEW.user_id) ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.players
     SET coins = LEAST(2000000000, COALESCE(coins, 0) + LEAST(NEW.coins, 2000))
   WHERE user_id = NEW.user_id;

  IF NEW.kind = 'daily' THEN
    SELECT COALESCE(daily_streak, 1) INTO v_streak
    FROM public.coin_grant_state WHERE user_id = NEW.user_id;
    v_streak := GREATEST(1, COALESCE(v_streak, 1));
    v_day := ((v_streak - 1) % 7) + 1;
    v_gems := CASE v_day WHEN 3 THEN 5 WHEN 6 THEN 10 WHEN 7 THEN 25 ELSE 0 END;
    v_cards := CASE v_day WHEN 2 THEN 1 WHEN 4 THEN 2 WHEN 6 THEN 3 ELSE 0 END;
    v_packs := CASE v_day WHEN 5 THEN 1 WHEN 7 THEN 2 ELSE 0 END;
    UPDATE public.economy_wallet
       SET gem_bank = gem_bank + v_gems,
           card_slots = card_slots + v_cards,
           pack_bank = pack_bank + v_packs
     WHERE user_id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS economy_credit_timed_grant ON public.timed_coin_grants;
CREATE CONSTRAINT TRIGGER economy_credit_timed_grant
  AFTER INSERT ON public.timed_coin_grants
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.economy_credit_timed_grant();

-- Existing saves become the baseline. Cursors match the ledgers today so
-- those grants are not added again on the next upload.
INSERT INTO public.economy_wallet (
  user_id, accepted, players_coins_mark, purchased_gems_mark, party_mark,
  pack_coins_mark, battles_mark, pack_rows_mark, mac
)
SELECT
  s.user_id,
  public.economy_slice(s.save, pg_catalog.now()),
  COALESCE(p.coins, 0),
  COALESCE(g.total_purchased, 0),
  COALESCE((SELECT sum(d.coins)::integer FROM public.party_doors d WHERE d.user_id = s.user_id), 0),
  COALESCE((SELECT sum(r.coins)::integer FROM public.pack_receipts r WHERE r.user_id = s.user_id), 0),
  COALESCE(p.total_battles, 0),
  COALESCE((SELECT count(*)::integer FROM public.pack_receipts r WHERE r.user_id = s.user_id), 0),
  public.economy_hmac(public.economy_canonical(public.economy_slice(s.save, pg_catalog.now()), 1))
FROM public.player_saves s
LEFT JOIN public.players p ON p.user_id = s.user_id
LEFT JOIN public.user_gems g ON g.user_id = s.user_id
ON CONFLICT (user_id) DO NOTHING;

ALTER FUNCTION public.economy_hmac(TEXT) OWNER TO postgres;
ALTER FUNCTION public.economy_int(JSONB, TEXT, BIGINT, BIGINT) OWNER TO postgres;
ALTER FUNCTION public.economy_card_key(JSONB) OWNER TO postgres;
ALTER FUNCTION public.economy_lifetime(INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.economy_progress(BIGINT) OWNER TO postgres;
ALTER FUNCTION public.economy_level_bonus(INTEGER, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.economy_season_number(TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.economy_stamp_ms(TEXT) OWNER TO postgres;
ALTER FUNCTION public.economy_log(UUID, TEXT, JSONB) OWNER TO postgres;
ALTER FUNCTION public.economy_canonical(JSONB, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.economy_slice(JSONB, TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.economy_ledger_marks(UUID) OWNER TO postgres;
ALTER FUNCTION public.anchor_economy_wallet(UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.reconcile_uploaded_save(UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.project_uploaded_save(UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION public.get_player_save() OWNER TO postgres;
ALTER FUNCTION public.put_player_save(JSONB, BIGINT) OWNER TO postgres;
ALTER FUNCTION public.economy_credit_timed_grant() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.economy_hmac(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_int(JSONB, TEXT, BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_card_key(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_lifetime(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_progress(BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_level_bonus(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_season_number(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_stamp_ms(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_log(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_canonical(JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_slice(JSONB, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_ledger_marks(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.anchor_economy_wallet(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_uploaded_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.project_uploaded_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.economy_credit_timed_grant() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.get_player_save() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_player_save() TO authenticated;
REVOKE ALL ON FUNCTION public.put_player_save(JSONB, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.put_player_save(JSONB, BIGINT) TO authenticated;
