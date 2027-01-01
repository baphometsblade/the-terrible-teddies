-- Remaining client-granted rewards move onto the server.
--
-- The client sends a claim id and nothing else. Eligibility comes from
-- verified fights, pack receipts, the pack ledger, login state and the
-- server clock. A second claim returns the stored receipt and pays nothing.
-- An older client never calls these functions and still grants locally.
--
-- Grandfathering. A claim the accepted save already lists is recorded and
-- not paid again. Coins and items the player already holds are left alone.
-- Level-up bonuses already reached are marked paid without a second grant.
--
-- Fight facts. Damage, healing, cards played and ending health are written
-- on the ticket after a replay. The receipt apply_verified_house_reward
-- returns is unchanged.
--
-- Versioned after the live project's latest recorded migration.

ALTER TABLE public.reward_tickets
  ADD COLUMN IF NOT EXISTS damage INTEGER,
  ADD COLUMN IF NOT EXISTS healing INTEGER,
  ADD COLUMN IF NOT EXISTS cards_played INTEGER,
  ADD COLUMN IF NOT EXISTS end_hp INTEGER,
  ADD COLUMN IF NOT EXISTS clean_win BOOLEAN,
  ADD COLUMN IF NOT EXISTS hard_win BOOLEAN,
  ADD COLUMN IF NOT EXISTS last_call BOOLEAN,
  ADD COLUMN IF NOT EXISTS damage_taken INTEGER;

CREATE TABLE IF NOT EXISTS public.reward_claims (
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  claim_key  TEXT NOT NULL,
  coins      INTEGER NOT NULL DEFAULT 0,
  gems       INTEGER NOT NULL DEFAULT 0,
  packs      INTEGER NOT NULL DEFAULT 0,
  premium    INTEGER NOT NULL DEFAULT 0,
  legendary  INTEGER NOT NULL DEFAULT 0,
  xp         INTEGER NOT NULL DEFAULT 0,
  card_id    TEXT,
  cosmetic   TEXT,
  grandfathered BOOLEAN NOT NULL DEFAULT FALSE,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, claim_key),
  CONSTRAINT reward_claims_key CHECK (char_length(claim_key) BETWEEN 2 AND 80),
  CONSTRAINT reward_claims_coins CHECK (coins >= 0 AND coins <= 20000),
  CONSTRAINT reward_claims_gems CHECK (gems >= 0 AND gems <= 500),
  CONSTRAINT reward_claims_packs CHECK (packs >= 0 AND packs <= 20),
  CONSTRAINT reward_claims_premium CHECK (premium >= 0 AND premium <= 5),
  CONSTRAINT reward_claims_legendary CHECK (legendary >= 0 AND legendary <= 5),
  CONSTRAINT reward_claims_xp CHECK (xp >= 0 AND xp <= 5000)
);

ALTER TABLE public.reward_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reward_claims FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.reward_progress (
  user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  premium_season TEXT,
  level_bonus_through INTEGER NOT NULL DEFAULT 1,
  nightly_paid INTEGER NOT NULL DEFAULT 0,
  daily_reroll_key TEXT,
  weekly_reroll_key TEXT,
  daily_swaps JSONB NOT NULL DEFAULT '[]'::jsonb,
  weekly_swaps JSONB NOT NULL DEFAULT '[]'::jsonb
);

ALTER TABLE public.reward_progress
  ADD COLUMN IF NOT EXISTS daily_reroll_key TEXT,
  ADD COLUMN IF NOT EXISTS weekly_reroll_key TEXT,
  ADD COLUMN IF NOT EXISTS daily_swaps JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS weekly_swaps JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.economy_wallet
  ADD COLUMN IF NOT EXISTS premium_bank INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS legendary_bank INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.reward_progress ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reward_progress FROM PUBLIC, anon, authenticated;

-- The replay already computed these. Storing them does not change the pay.
CREATE OR REPLACE FUNCTION public.apply_verified_house_reward(
  p_user UUID,
  p_ticket UUID,
  p_hash TEXT,
  p_won BOOLEAN,
  p_damage INTEGER,
  p_healing INTEGER,
  p_cards INTEGER DEFAULT 0,
  p_hp INTEGER DEFAULT NULL,
  p_taken INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket public.reward_tickets%ROWTYPE;
  v_wallet public.pack_wallet%ROWTYPE;
  v_player public.players%ROWTYPE;
  v_today  DATE;
  v_used   INTEGER;
  v_count  BOOLEAN;
  v_streak INTEGER;
  v_coins  INTEGER;
  v_xp     INTEGER;
  v_damage INTEGER;
  v_heal   INTEGER;
  v_life   INTEGER;
  v_board  INTEGER;
  v_match  UUID;
  v_book   JSONB;
  v_kind   TEXT;
  v_match_text TEXT;
  v_cards  INTEGER;
  v_hp     INTEGER;
  v_taken  INTEGER;
  v_hard   BOOLEAN;
BEGIN
  IF p_user IS NULL OR p_ticket IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{1,64}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'hash');
  END IF;

  SELECT kind, deal->>'match_id' INTO v_kind, v_match_text
  FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = p_user;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_kind = 'ladder' THEN
    IF COALESCE(v_match_text, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'match');
    END IF;
    v_match := v_match_text::uuid;
    PERFORM 1 FROM public.ladder_matches
    WHERE id = v_match AND challenger_id = p_user
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'match');
    END IF;
  END IF;

  SELECT * INTO v_ticket FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = p_user
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_ticket.deal IS NULL OR NOT (v_ticket.deal ? 'opponent_ids') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unlocked');
  END IF;

  v_damage := LEAST(GREATEST(COALESCE(p_damage, 0), 0), 10000);
  v_heal := LEAST(GREATEST(COALESCE(p_healing, 0), 0), 10000);
  v_cards := LEAST(GREATEST(COALESCE(p_cards, 0), 0), 200);
  v_hp := CASE WHEN p_hp IS NULL THEN NULL ELSE LEAST(GREATEST(p_hp, 0), 99) END;
  v_taken := CASE WHEN p_taken IS NULL THEN NULL ELSE LEAST(GREATEST(p_taken, 0), 10000) END;
  v_hard := COALESCE(v_ticket.deal->>'difficulty', '') = 'hard';

  IF v_ticket.kind = 'ladder' THEN
    v_match := (v_ticket.deal->>'match_id')::uuid;
    IF v_ticket.proof_hash IS NOT NULL OR v_ticket.redeemed_at IS NOT NULL THEN
      RETURN public.ladder_receipt(v_match) || pg_catalog.jsonb_build_object(
        'replay', true,
        'mismatch', (v_ticket.proof_hash IS NOT NULL AND v_ticket.proof_hash IS DISTINCT FROM p_hash)
          OR (v_ticket.proof_hash IS NULL AND p_won IS TRUE AND v_ticket.won IS NOT TRUE)
      );
    END IF;
    IF v_ticket.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
    END IF;
    v_book := public.ladder_book_result(p_user, v_match, p_won IS TRUE, false);
    IF COALESCE(v_book->>'ok', 'false') <> 'true' AND COALESCE(v_book->>'replay', 'false') <> 'true' THEN
      RETURN v_book;
    END IF;
    UPDATE public.reward_tickets
       SET redeemed_at = pg_catalog.now(),
           won = COALESCE((v_book->>'won')::boolean, false),
           counted = false,
           proof_hash = p_hash,
           damage = v_damage,
           healing = v_heal,
           cards_played = v_cards,
           end_hp = v_hp,
           damage_taken = v_taken,
           clean_win = (p_won IS TRUE AND COALESCE(v_taken, -1) = 0),
           hard_win = (COALESCE((v_book->>'won')::boolean, false) AND v_hard),
           last_call = (COALESCE((v_book->>'won')::boolean, false) AND v_hp IS NOT NULL AND v_hp <= 5)
     WHERE id = v_ticket.id AND proof_hash IS NULL AND redeemed_at IS NULL;
    RETURN v_book;
  END IF;

  IF v_ticket.proof_hash IS NOT NULL OR v_ticket.redeemed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', v_ticket.won IS TRUE,
      'replay', true,
      'mismatch', v_ticket.proof_hash IS DISTINCT FROM p_hash,
      'counted', COALESCE(v_ticket.counted, false),
      'coins', v_ticket.coins,
      'xp', v_ticket.xp,
      'won', v_ticket.won IS TRUE
    );
  END IF;

  IF v_ticket.created_at > pg_catalog.now() - INTERVAL '15 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'early');
  END IF;

  INSERT INTO public.players (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_player FROM public.players WHERE user_id = p_user FOR UPDATE;

  INSERT INTO public.pack_wallet (user_id) VALUES (p_user) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_wallet FROM public.pack_wallet WHERE user_id = p_user FOR UPDATE;

  IF p_won IS TRUE
     AND v_wallet.win_marked_at IS NOT NULL
     AND v_wallet.win_marked_at > pg_catalog.clock_timestamp() - INTERVAL '2 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'repeat');
  END IF;

  IF NOT public.consume_rate_limit(p_user, 'pack_win', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_streak := COALESCE(v_player.current_win_streak, 0);
  IF p_won IS TRUE THEN
    v_streak := v_streak + 1;
    v_coins := 25 + 5 * v_streak;
    v_xp := 50;
  ELSE
    v_streak := 0;
    v_coins := 5;
    v_xp := 20;
  END IF;
  v_coins := LEAST(v_coins, 1000);

  v_today := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  IF v_wallet.reward_wins_day IS DISTINCT FROM v_today THEN
    v_used := 0;
  ELSE
    v_used := COALESCE(v_wallet.reward_wins_today, 0);
  END IF;
  v_count := p_won IS TRUE AND v_used < 48;

  UPDATE public.reward_tickets
     SET redeemed_at = pg_catalog.now(),
         won = p_won IS TRUE,
         counted = v_count,
         proof_hash = p_hash,
         coins = v_coins,
         xp = v_xp,
         damage = v_damage,
         healing = v_heal,
         cards_played = v_cards,
         end_hp = v_hp,
         damage_taken = v_taken,
         clean_win = (p_won IS TRUE AND (CASE WHEN v_taken IS NULL THEN v_hp IS NOT NULL AND v_hp >= 30 ELSE v_taken = 0 END)),
         hard_win = (p_won IS TRUE AND v_hard),
         last_call = (p_won IS TRUE AND v_hp IS NOT NULL AND v_hp <= 5)
   WHERE id = v_ticket.id AND proof_hash IS NULL;

  IF v_count THEN
    UPDATE public.pack_wallet
       SET wins = wins + 1,
           win_marked_at = pg_catalog.clock_timestamp(),
           reward_wins_day = v_today,
           reward_wins_today = v_used + 1
     WHERE user_id = p_user;
  END IF;

  v_life := LEAST(2000000000, GREATEST(
    COALESCE(v_player.battle_xp, 0),
    public.board_lifetime(v_player.experience)
  ) + v_xp);
  v_board := public.board_experience(v_life);

  UPDATE public.players SET
    total_wins = COALESCE(total_wins, 0) + (CASE WHEN p_won IS TRUE THEN 1 ELSE 0 END),
    total_losses = COALESCE(total_losses, 0) + (CASE WHEN p_won IS TRUE THEN 0 ELSE 1 END),
    total_battles = COALESCE(total_battles, 0) + 1,
    wins = COALESCE(wins, 0) + (CASE WHEN p_won IS TRUE THEN 1 ELSE 0 END),
    losses = COALESCE(losses, 0) + (CASE WHEN p_won IS TRUE THEN 0 ELSE 1 END),
    current_win_streak = v_streak,
    best_win_streak = GREATEST(COALESCE(best_win_streak, 0), v_streak),
    total_damage_dealt = COALESCE(total_damage_dealt, 0) + v_damage,
    total_healing_done = COALESCE(total_healing_done, 0) + v_heal,
    coins = COALESCE(coins, 0) + v_coins,
    experience = GREATEST(COALESCE(experience, 0), v_board),
    battle_xp = v_life,
    xp = GREATEST(COALESCE(experience, 0), v_board),
    level = LEAST(100, GREATEST(COALESCE(level, 1), 1 + v_board / 100))
  WHERE user_id = p_user;

  RETURN pg_catalog.jsonb_build_object(
    'ok', p_won IS TRUE,
    'won', p_won IS TRUE,
    'counted', v_count,
    'replay', false,
    'coins', v_coins,
    'xp', v_xp,
    'reason', CASE WHEN p_won IS TRUE AND NOT v_count THEN 'capped' ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_utc_day(p_at TIMESTAMPTZ DEFAULT pg_catalog.now())
RETURNS DATE
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (pg_catalog.timezone('utc', p_at))::date;
$$;

CREATE OR REPLACE FUNCTION public.reward_season_key(p_at TIMESTAMPTZ DEFAULT pg_catalog.now())
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT 'season-' || (
    pg_catalog.floor((
      (EXTRACT(YEAR FROM pg_catalog.timezone('utc', p_at))::integer - 2026) * 12
      + EXTRACT(MONTH FROM pg_catalog.timezone('utc', p_at))::integer - 1
      - 3
    ) / 3.0) + 1
  )::integer::text;
$$;

CREATE OR REPLACE FUNCTION public.reward_week_start(p_at TIMESTAMPTZ DEFAULT pg_catalog.now())
RETURNS DATE
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (public.reward_utc_day(p_at) - ((EXTRACT(ISODOW FROM public.reward_utc_day(p_at))::integer) - 1));
$$;

CREATE OR REPLACE FUNCTION public.reward_save(p_uid UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT save FROM public.player_saves WHERE user_id = p_uid),
    (SELECT accepted FROM public.economy_wallet WHERE user_id = p_uid),
    '{}'::jsonb
  );
$$;

CREATE OR REPLACE FUNCTION public.reward_level_of(p_uid UUID)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_life BIGINT := 0;
  v_level INTEGER := 1;
  v_left BIGINT;
  v_need BIGINT;
BEGIN
  SELECT GREATEST(
    COALESCE(p.battle_xp, 0),
    COALESCE(public.board_lifetime(p.experience), 0)
  ) INTO v_life
  FROM public.players p WHERE p.user_id = p_uid;
  v_life := COALESCE(v_life, 0);
  v_left := v_life;
  WHILE v_level < 40 LOOP
    v_need := pg_catalog.floor(100 * pg_catalog.power(1.5, v_level - 1));
    EXIT WHEN v_left < v_need;
    v_left := v_left - v_need;
    v_level := v_level + 1;
  END LOOP;
  RETURN v_level;
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_pay(
  p_uid UUID,
  p_coins INTEGER,
  p_gems INTEGER,
  p_packs INTEGER,
  p_premium INTEGER,
  p_legendary INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.players (user_id) VALUES (p_uid) ON CONFLICT (user_id) DO NOTHING;
  PERFORM 1 FROM public.players WHERE user_id = p_uid FOR UPDATE;
  IF COALESCE(p_coins, 0) > 0 THEN
    UPDATE public.players
       SET coins = LEAST(2000000000, COALESCE(coins, 0) + p_coins)
     WHERE user_id = p_uid;
  END IF;
  -- A claim before the first save still needs a wallet, or the packs vanish
  -- while the claim row says they were paid.
  IF NOT EXISTS (SELECT 1 FROM public.economy_wallet WHERE user_id = p_uid) THEN
    PERFORM public.anchor_economy_wallet(p_uid, public.reward_save(p_uid));
  END IF;
  UPDATE public.economy_wallet
     SET gem_bank = gem_bank + GREATEST(COALESCE(p_gems, 0), 0),
         pack_bank = pack_bank + GREATEST(COALESCE(p_packs, 0), 0),
         premium_bank = premium_bank + GREATEST(COALESCE(p_premium, 0), 0),
         legendary_bank = legendary_bank + GREATEST(COALESCE(p_legendary, 0), 0)
   WHERE user_id = p_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reward wallet missing' USING ERRCODE = 'PT500';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_receipt(p_row public.reward_claims)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'ok', true,
    'replay', true,
    'key', p_row.claim_key,
    'coins', p_row.coins,
    'gems', p_row.gems,
    'packs', p_row.packs,
    'premium', p_row.premium,
    'legendary', p_row.legendary,
    'xp', p_row.xp,
    'card', p_row.card_id,
    'cosmetic', p_row.cosmetic,
    'grandfathered', p_row.grandfathered
  );
$$;

CREATE OR REPLACE FUNCTION public.reward_held(p_uid UUID, p_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_save JSONB := public.reward_save(p_uid);
  v_id TEXT;
BEGIN
  IF p_key LIKE 'ach:%' THEN
    v_id := substr(p_key, 5);
    RETURN COALESCE(v_save->'completedAchievements', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'ch:%' THEN
    v_id := split_part(p_key, ':', 3);
    RETURN COALESCE(v_save->'claimedChallenges', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'set:%' THEN
    RETURN COALESCE(v_save->'claimedSets', '[]'::jsonb) ? substr(p_key, 5);
  END IF;
  IF p_key LIKE 'star:%' THEN
    RETURN COALESCE(v_save->'claimedStarSets', '[]'::jsonb) ? substr(p_key, 6);
  END IF;
  IF p_key LIKE 'story:%' THEN
    v_id := substr(p_key, 7);
    RETURN COALESCE(v_save->'claimedChapters', '[]'::jsonb) ? v_id
        OR COALESCE(v_save->'shutChapters', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'level:%' THEN
    v_id := substr(p_key, 7);
    RETURN COALESCE(v_save->'claimedLevelRewards', '[]'::jsonb) @> pg_catalog.to_jsonb(v_id::integer)
        OR COALESCE(v_save->'claimedLevelRewards', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'plaque:%' THEN
    v_id := substr(p_key, 8);
    RETURN COALESCE(v_save->'claimedPlaques', '[]'::jsonb) ? v_id
        OR COALESCE(v_save->'nailedPlaques', '[]'::jsonb) ? v_id;
  END IF;
  IF p_key LIKE 'bp:%' THEN
    RETURN COALESCE(v_save->'claimedBattlePassRewards'->split_part(p_key, ':', 3), '[]'::jsonb)
      @> pg_catalog.to_jsonb(split_part(p_key, ':', 4)::integer);
  END IF;
  IF p_key LIKE 'crawl:%' THEN
    -- The save keeps last week's stamp after the week turns. Only this
    -- week's key means the crawl was already paid.
    RETURN COALESCE(v_save->>'crawlClaimedWeek', '') <> ''
      AND (
        v_save->>'crawlClaimedWeek' = substr(p_key, 7)
        OR v_save->>'crawlClaimedWeek' = pg_catalog.to_char(
          pg_catalog.to_date(substr(p_key, 7), 'YYYY-MM-DD'),
          'Dy Mon DD YYYY'
        )
      );
  END IF;
  IF p_key LIKE 'catch:%' THEN
    RETURN COALESCE(v_save->>'catchUpWeek', '') <> ''
      AND (
        v_save->>'catchUpWeek' = substr(p_key, 7)
        OR v_save->>'catchUpWeek' = pg_catalog.to_char(
          pg_catalog.to_date(substr(p_key, 7), 'YYYY-MM-DD'),
          'Dy Mon DD YYYY'
        )
      );
  END IF;
  IF p_key LIKE 'quest:%' THEN
    RETURN COALESCE(v_save->'seasonQuest'->'claimed', '[]'::jsonb) ? substr(p_key, 7);
  END IF;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_take(
  p_uid UUID,
  p_key TEXT,
  p_coins INTEGER,
  p_gems INTEGER,
  p_packs INTEGER,
  p_premium INTEGER,
  p_legendary INTEGER,
  p_xp INTEGER,
  p_card TEXT,
  p_cosmetic TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.reward_claims%ROWTYPE;
  v_held BOOLEAN;
BEGIN
  SELECT * INTO v_row FROM public.reward_claims
  WHERE user_id = p_uid AND claim_key = p_key
  FOR UPDATE;
  IF FOUND THEN
    RETURN public.reward_receipt(v_row);
  END IF;

  v_held := public.reward_held(p_uid, p_key);
  INSERT INTO public.reward_claims (
    user_id, claim_key, coins, gems, packs, premium, legendary, xp, card_id, cosmetic, grandfathered
  ) VALUES (
    p_uid, p_key,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_coins, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_gems, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_packs, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_premium, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_legendary, 0), 0) END,
    CASE WHEN v_held THEN 0 ELSE GREATEST(COALESCE(p_xp, 0), 0) END,
    CASE WHEN v_held THEN NULL ELSE p_card END,
    CASE WHEN v_held THEN NULL ELSE p_cosmetic END,
    v_held
  )
  ON CONFLICT (user_id, claim_key) DO NOTHING
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    SELECT * INTO v_row FROM public.reward_claims
    WHERE user_id = p_uid AND claim_key = p_key;
    RETURN public.reward_receipt(v_row);
  END IF;

  IF NOT v_row.grandfathered THEN
    PERFORM public.reward_pay(p_uid, v_row.coins, v_row.gems, v_row.packs, v_row.premium, v_row.legendary);
    IF v_row.xp > 0 THEN
      UPDATE public.players
         SET battle_xp = LEAST(2000000000, COALESCE(battle_xp, 0) + v_row.xp)
       WHERE user_id = p_uid;
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'replay', v_row.grandfathered,
    'key', v_row.claim_key,
    'coins', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.coins END,
    'gems', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.gems END,
    'packs', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.packs END,
    'premium', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.premium END,
    'legendary', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.legendary END,
    'xp', CASE WHEN v_row.grandfathered THEN 0 ELSE v_row.xp END,
    'card', v_row.card_id,
    'cosmetic', v_row.cosmetic,
    'grandfathered', v_row.grandfathered
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_day_facts(p_uid UUID, p_day DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wins INTEGER := 0;
  v_fights INTEGER := 0;
  v_damage INTEGER := 0;
  v_cards INTEGER := 0;
BEGIN
  SELECT
    COALESCE(count(*) FILTER (WHERE won IS TRUE), 0),
    COALESCE(count(*), 0),
    COALESCE(sum(COALESCE(damage, 0)), 0),
    COALESCE(sum(COALESCE(cards_played, 0)), 0)
  INTO v_wins, v_fights, v_damage, v_cards
  FROM public.reward_tickets
  WHERE user_id = p_uid
    AND proof_hash IS NOT NULL
    AND redeemed_at IS NOT NULL
    AND public.reward_utc_day(redeemed_at) = p_day;
  RETURN pg_catalog.jsonb_build_object(
    'dailyWins', v_wins, 'dailyGames', v_fights,
    'dailyDamage', v_damage, 'dailyCardsPlayed', v_cards
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_week_facts(p_uid UUID, p_week DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wins INTEGER := 0;
  v_coins INTEGER := 0;
  v_streak INTEGER := 0;
  v_best INTEGER := 0;
  v_new INTEGER := 0;
  v_pvp INTEGER := 0;
  v_won BOOLEAN;
BEGIN
  SELECT COALESCE(count(*) FILTER (WHERE won IS TRUE), 0),
         COALESCE(sum(COALESCE(coins, 0)), 0)
    INTO v_wins, v_coins
  FROM public.reward_tickets
  WHERE user_id = p_uid
    AND proof_hash IS NOT NULL
    AND redeemed_at IS NOT NULL
    AND public.reward_utc_day(redeemed_at) >= p_week
    AND public.reward_utc_day(redeemed_at) < p_week + 7;

  FOR v_won IN
    SELECT won IS TRUE
    FROM public.reward_tickets
    WHERE user_id = p_uid
      AND proof_hash IS NOT NULL
      AND redeemed_at IS NOT NULL
      AND public.reward_utc_day(redeemed_at) >= p_week
      AND public.reward_utc_day(redeemed_at) < p_week + 7
    ORDER BY redeemed_at
  LOOP
    IF v_won THEN
      v_streak := v_streak + 1;
      v_best := GREATEST(v_best, v_streak);
    ELSE
      v_streak := 0;
    END IF;
  END LOOP;

  SELECT COALESCE(count(DISTINCT card), 0) INTO v_new
  FROM (
    SELECT x.card
    FROM public.pack_receipts r
    CROSS JOIN LATERAL pg_catalog.unnest(COALESCE(r.kept_ids, r.card_ids, ARRAY[]::text[])) AS x(card)
    WHERE r.user_id = p_uid
      AND r.opened_at >= p_week::timestamptz
      AND r.opened_at < (p_week + 7)::timestamptz
    UNION
    SELECT c.card_id
    FROM public.reward_claims c
    WHERE c.user_id = p_uid
      AND c.card_id IS NOT NULL
      AND c.grandfathered IS NOT TRUE
      AND c.claimed_at >= p_week::timestamptz
      AND c.claimed_at < (p_week + 7)::timestamptz
  ) cards;

  SELECT COALESCE(count(*), 0) INTO v_pvp
  FROM public.pvp_matches m
  JOIN public.pvp_players pl ON pl.match_id = m.id AND pl.user_id = p_uid
  WHERE m.status = 'finished'
    AND m.winner_seat IS NOT NULL
    AND m.winner_seat = pl.seat
    AND m.finished_at >= p_week::timestamptz
    AND m.finished_at < (p_week + 7)::timestamptz;

  RETURN pg_catalog.jsonb_build_object(
    'weeklyWins', v_wins,
    'weeklyBestStreak', v_best,
    'weeklyNewCards', v_new,
    'weeklyCoinsEarned', v_coins,
    'weeklyPvpWins', v_pvp
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.challenge_pool_row(p_id TEXT DEFAULT NULL)
RETURNS TABLE (id TEXT, stat TEXT, target INTEGER, kind TEXT, amount INTEGER, period TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT * FROM (VALUES
    ('d1', 'dailyWins', 1, 'coins', 60, 'daily'),
    ('d2', 'dailyWins', 3, 'coins', 150, 'daily'),
    ('d3', 'dailyWins', 5, 'pack', 1, 'daily'),
    ('d4', 'dailyGames', 3, 'coins', 80, 'daily'),
    ('d5', 'dailyGames', 5, 'xp', 100, 'daily'),
    ('d6', 'dailyGames', 8, 'pack', 1, 'daily'),
    ('d7', 'dailyDamage', 25, 'coins', 60, 'daily'),
    ('d8', 'dailyDamage', 50, 'coins', 100, 'daily'),
    ('d9', 'dailyDamage', 100, 'gems', 20, 'daily'),
    ('d10', 'dailyCardsPlayed', 5, 'coins', 50, 'daily'),
    ('d11', 'dailyCardsPlayed', 10, 'pack', 1, 'daily'),
    ('d12', 'dailyCardsPlayed', 20, 'gems', 25, 'daily'),
    ('d13', 'dailyCardsPlayed', 6, 'coins', 70, 'daily'),
    ('w1', 'weeklyWins', 5, 'coins', 300, 'weekly'),
    ('w2', 'weeklyWins', 15, 'gems', 50, 'weekly'),
    ('w3', 'weeklyWins', 25, 'legendaryPack', 1, 'weekly'),
    ('w4', 'weeklyBestStreak', 3, 'pack', 2, 'weekly'),
    ('w5', 'weeklyBestStreak', 5, 'pack', 3, 'weekly'),
    ('w6', 'weeklyNewCards', 3, 'gems', 20, 'weekly'),
    ('w7', 'weeklyNewCards', 5, 'gems', 30, 'weekly'),
    ('w11', 'weeklyNewCards', 2, 'gems', 15, 'weekly'),
    ('w8', 'weeklyCoinsEarned', 250, 'pack', 1, 'weekly'),
    ('w9', 'weeklyCoinsEarned', 500, 'legendaryPack', 1, 'weekly'),
    ('w10', 'weeklyCoinsEarned', 1000, 'gems', 75, 'weekly'),
    ('w12', 'weeklyPvpWins', 3, 'coins', 200, 'weekly')
  ) AS pool(id, stat, target, kind, amount, period)
  WHERE p_id IS NULL OR pool.id = p_id;
$$;

-- Same mulberry32 shuffle the client uses (challenges.js). Seed is the UTC
-- day index, or that Monday plus 104729 for the weekly board.
CREATE OR REPLACE FUNCTION public.reward_imul(p_a BIGINT, p_b BIGINT)
RETURNS BIGINT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.mod(
    ((p_a & 4294967295)::numeric * (p_b & 4294967295)::numeric),
    4294967296
  )::bigint;
$$;

CREATE OR REPLACE FUNCTION public.challenge_shuffle(p_n INTEGER, p_seed BIGINT)
RETURNS INTEGER[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  t BIGINT := p_seed & 4294967295;
  arr INTEGER[];
  i INTEGER;
  j INTEGER;
  r BIGINT;
  tmp INTEGER;
  rnd DOUBLE PRECISION;
BEGIN
  arr := ARRAY(SELECT pg_catalog.generate_series(0, p_n - 1));
  FOR i IN REVERSE p_n - 1 .. 1 LOOP
    t := (t + 1831565813) & 4294967295;
    r := public.reward_imul(t # ((t >> 15)), (1 | t));
    r := ((r + public.reward_imul(r # ((r >> 7)), (61 | r))) & 4294967295) # r;
    r := (r # (r >> 14)) & 4294967295;
    rnd := r::double precision / 4294967296.0;
    j := pg_catalog.floor(rnd * (i + 1))::integer;
    tmp := arr[i + 1];
    arr[i + 1] := arr[j + 1];
    arr[j + 1] := tmp;
  END LOOP;
  RETURN arr;
END;
$$;

CREATE OR REPLACE FUNCTION public.challenge_dealt(p_period TEXT, p_stamp TEXT)
RETURNS TABLE (id TEXT)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_ids TEXT[];
  v_seed BIGINT;
  v_order INTEGER[];
  v_i INTEGER;
BEGIN
  IF p_period = 'daily' THEN
    v_ids := ARRAY['d1','d2','d3','d4','d5','d6','d7','d8','d9','d10','d11','d12','d13'];
  ELSIF p_period = 'weekly' THEN
    v_ids := ARRAY['w1','w2','w3','w4','w5','w6','w11','w8','w9','w10','w12'];
  ELSE
    RETURN;
  END IF;
  v_seed := (pg_catalog.to_date(p_stamp, 'YYYY-MM-DD') - DATE '1970-01-01');
  IF p_period = 'weekly' THEN
    v_seed := v_seed + 104729;
  END IF;
  v_order := public.challenge_shuffle(pg_catalog.array_length(v_ids, 1), v_seed);
  FOR v_i IN 1..LEAST(4, pg_catalog.array_length(v_order, 1)) LOOP
    id := v_ids[v_order[v_i] + 1];
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_fnv(p_text TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_hash BIGINT := 2166136261;
  v_i INTEGER;
BEGIN
  FOR v_i IN 1..pg_catalog.char_length(p_text) LOOP
    v_hash := (v_hash # pg_catalog.ascii(pg_catalog.substr(p_text, v_i, 1))) & 4294967295;
    v_hash := public.reward_imul(v_hash, 16777619);
  END LOOP;
  RETURN v_hash;
END;
$$;

CREATE OR REPLACE FUNCTION public.challenge_visible(p_uid UUID, p_period TEXT)
RETURNS TABLE (id TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_stamp TEXT;
  v_ids TEXT[];
  v_swaps JSONB;
  v_swap JSONB;
  v_from TEXT;
  v_to TEXT;
  v_key TEXT;
BEGIN
  IF p_period = 'daily' THEN
    v_stamp := pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD');
  ELSE
    v_stamp := pg_catalog.to_char(public.reward_week_start(), 'YYYY-MM-DD');
  END IF;
  SELECT pg_catalog.array_agg(d.id) INTO v_ids
  FROM public.challenge_dealt(p_period, v_stamp) d;
  SELECT CASE WHEN p_period = 'daily' THEN daily_swaps ELSE weekly_swaps END,
         CASE WHEN p_period = 'daily' THEN daily_reroll_key ELSE weekly_reroll_key END
    INTO v_swaps, v_key
  FROM public.reward_progress WHERE user_id = p_uid;
  IF v_key IS NOT DISTINCT FROM v_stamp AND v_swaps IS NOT NULL THEN
    FOR v_swap IN SELECT value FROM pg_catalog.jsonb_array_elements(v_swaps)
    LOOP
      v_from := v_swap->>'from';
      v_to := v_swap->>'to';
      IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_ids @> ARRAY[v_from] AND NOT (v_ids @> ARRAY[v_to]) THEN
        SELECT pg_catalog.array_agg(CASE WHEN x = v_from THEN v_to ELSE x END)
          INTO v_ids
        FROM pg_catalog.unnest(v_ids) AS x;
      END IF;
    END LOOP;
  END IF;
  RETURN QUERY SELECT pg_catalog.unnest(COALESCE(v_ids, ARRAY[]::text[]));
END;
$$;

CREATE OR REPLACE FUNCTION public.challenge_board()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'day', pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD'),
    'week', pg_catalog.to_char(public.reward_week_start(), 'YYYY-MM-DD'),
    'daily', COALESCE((SELECT pg_catalog.jsonb_agg(id) FROM public.challenge_visible(v_uid, 'daily')), '[]'::jsonb),
    'weekly', COALESCE((SELECT pg_catalog.jsonb_agg(id) FROM public.challenge_visible(v_uid, 'weekly')), '[]'::jsonb),
    'facts', public.reward_day_facts(v_uid, public.reward_utc_day())
      || public.reward_week_facts(v_uid, public.reward_week_start())
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reroll_challenge(p_period TEXT, p_from TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_stamp TEXT;
  v_ids TEXT[];
  v_pool TEXT[];
  v_gone TEXT[] := ARRAY[]::text[];
  v_swaps JSONB;
  v_key TEXT;
  v_options TEXT[];
  v_to TEXT;
  v_seed TEXT;
  v_swap JSONB;
  v_row RECORD;
  v_facts JSONB;
  v_paid INTEGER := 0;
  v_claim TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_period NOT IN ('daily', 'weekly') OR p_from IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.reward_progress WHERE user_id = v_uid FOR UPDATE;
  v_stamp := CASE WHEN p_period = 'daily'
    THEN pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD')
    ELSE pg_catalog.to_char(public.reward_week_start(), 'YYYY-MM-DD') END;
  SELECT pg_catalog.array_agg(id) INTO v_ids FROM public.challenge_visible(v_uid, p_period);
  IF v_ids IS NULL OR NOT (v_ids @> ARRAY[p_from]) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  v_claim := 'ch:' || v_stamp || ':' || p_from;
  IF EXISTS (SELECT 1 FROM public.reward_claims WHERE user_id = v_uid AND claim_key = v_claim)
     OR public.reward_held(v_uid, v_claim) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'claimed');
  END IF;
  SELECT * INTO v_row FROM public.challenge_pool_row(p_from);
  IF FOUND THEN
    v_facts := CASE WHEN p_period = 'daily'
      THEN public.reward_day_facts(v_uid, public.reward_utc_day())
      ELSE public.reward_week_facts(v_uid, public.reward_week_start()) END;
    IF COALESCE((v_facts->>v_row.stat)::integer, 0) >= v_row.target THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'finished');
    END IF;
  END IF;
  SELECT CASE WHEN p_period = 'daily' THEN daily_swaps ELSE weekly_swaps END,
         CASE WHEN p_period = 'daily' THEN daily_reroll_key ELSE weekly_reroll_key END
    INTO v_swaps, v_key
  FROM public.reward_progress WHERE user_id = v_uid;
  IF v_key IS DISTINCT FROM v_stamp THEN
    v_swaps := '[]'::jsonb;
  END IF;
  IF pg_catalog.jsonb_array_length(COALESCE(v_swaps, '[]'::jsonb)) >= 8 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'cap');
  END IF;
  -- The first swap of the period is free. Each later one needs a quest_reroll
  -- the account has already charged today.
  IF pg_catalog.jsonb_array_length(COALESCE(v_swaps, '[]'::jsonb)) >= 1 THEN
    SELECT COALESCE(used, 0) INTO v_paid
    FROM public.convenience_uses
    WHERE user_id = v_uid AND day = public.reward_utc_day() AND sku = 'quest_reroll';
    IF COALESCE(v_paid, 0) < pg_catalog.jsonb_array_length(v_swaps) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unpaid');
    END IF;
  END IF;
  SELECT pg_catalog.array_agg(p.id) INTO v_pool
  FROM public.challenge_pool_row(NULL) p WHERE p.period = p_period;
  SELECT COALESCE(pg_catalog.array_agg(s->>'from'), ARRAY[]::text[]) INTO v_gone
  FROM pg_catalog.jsonb_array_elements(COALESCE(v_swaps, '[]'::jsonb)) s;
  SELECT pg_catalog.array_agg(x) INTO v_options
  FROM pg_catalog.unnest(v_pool) x
  WHERE NOT (v_ids @> ARRAY[x]) AND NOT (v_gone @> ARRAY[x]);
  IF v_options IS NULL OR pg_catalog.array_length(v_options, 1) IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  -- Signed-in boards use the UTC stamp. The first swap is the free seed;
  -- later swaps use the paid seed and how many paid swaps this period already has.
  IF pg_catalog.jsonb_array_length(COALESCE(v_swaps, '[]'::jsonb)) = 0 THEN
    v_seed := CASE WHEN p_period = 'daily' THEN 'd|' ELSE 'w|' END || v_stamp;
  ELSE
    v_seed := 'paid|' || v_stamp || '|' || (pg_catalog.jsonb_array_length(v_swaps) - 1)::text;
  END IF;
  v_to := v_options[(public.reward_fnv(v_seed || '|' || p_from) % pg_catalog.array_length(v_options, 1)) + 1];
  v_swap := pg_catalog.jsonb_build_object('from', p_from, 'to', v_to);
  v_swaps := COALESCE(v_swaps, '[]'::jsonb) || pg_catalog.jsonb_build_array(v_swap);
  IF p_period = 'daily' THEN
    UPDATE public.reward_progress
       SET daily_reroll_key = v_stamp, daily_swaps = v_swaps
     WHERE user_id = v_uid;
  ELSE
    UPDATE public.reward_progress
       SET weekly_reroll_key = v_stamp, weekly_swaps = v_swaps
     WHERE user_id = v_uid;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'from', p_from, 'to', v_to, 'period', p_period);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_challenge(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row RECORD;
  v_facts JSONB;
  v_prog INTEGER;
  v_day DATE := public.reward_utc_day();
  v_week DATE := public.reward_week_start();
  v_key TEXT;
  v_coins INTEGER := 0;
  v_gems INTEGER := 0;
  v_packs INTEGER := 0;
  v_leg INTEGER := 0;
  v_xp INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_id IS NULL OR p_id !~ '^[dw][0-9_]{1,16}$' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  PERFORM 1 FROM public.players WHERE user_id = v_uid FOR UPDATE;

  IF p_id = 'd_all_bonus' THEN
    IF (
      SELECT count(*) FROM public.challenge_visible(v_uid, 'daily') d
      WHERE EXISTS (
        SELECT 1 FROM public.reward_claims c
        WHERE c.user_id = v_uid
          AND c.claim_key = 'ch:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || d.id
      )
    ) < 4 THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
    END IF;
    v_key := 'ch:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':d_all_bonus';
    RETURN public.reward_take(v_uid, v_key, 200, 25, 0, 0, 0, 0, NULL, NULL);
  END IF;
  IF p_id = 'w_all_bonus' THEN
    IF (
      SELECT count(*) FROM public.challenge_visible(v_uid, 'weekly') d
      WHERE EXISTS (
        SELECT 1 FROM public.reward_claims c
        WHERE c.user_id = v_uid
          AND c.claim_key = 'ch:' || pg_catalog.to_char(v_week, 'YYYY-MM-DD') || ':' || d.id
      )
    ) < 4 THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
    END IF;
    v_key := 'ch:' || pg_catalog.to_char(v_week, 'YYYY-MM-DD') || ':w_all_bonus';
    RETURN public.reward_take(v_uid, v_key, 1000, 100, 0, 0, 0, 0, NULL, NULL);
  END IF;

  SELECT * INTO v_row FROM public.challenge_pool_row(p_id);
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_row.period = 'daily' AND NOT EXISTS (
    SELECT 1 FROM public.challenge_visible(v_uid, 'daily') d WHERE d.id = p_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF v_row.period = 'weekly' AND NOT EXISTS (
    SELECT 1 FROM public.challenge_visible(v_uid, 'weekly') d WHERE d.id = p_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  IF v_row.period = 'daily' THEN
    v_facts := public.reward_day_facts(v_uid, v_day);
    v_key := 'ch:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD') || ':' || p_id;
  ELSE
    v_facts := public.reward_week_facts(v_uid, v_week);
    v_key := 'ch:' || pg_catalog.to_char(v_week, 'YYYY-MM-DD') || ':' || p_id;
  END IF;
  v_prog := COALESCE((v_facts->>v_row.stat)::integer, 0);
  IF v_prog < v_row.target THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short', 'progress', v_prog);
  END IF;

  IF v_row.kind = 'coins' THEN v_coins := v_row.amount;
  ELSIF v_row.kind = 'gems' THEN v_gems := v_row.amount;
  ELSIF v_row.kind = 'pack' THEN v_packs := v_row.amount;
  ELSIF v_row.kind = 'legendaryPack' THEN v_leg := v_row.amount;
  ELSIF v_row.kind = 'xp' THEN v_xp := v_row.amount;
  END IF;

  RETURN public.reward_take(v_uid, v_key, v_coins, v_gems, v_packs, 0, v_leg, v_xp, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.battle_pass_row(p_tier INTEGER, p_track TEXT)
RETURNS TABLE (xp_required INTEGER, kind TEXT, amount INTEGER, card_id TEXT, cosmetic TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT r.xp_required, r.kind, r.amount, r.card_id, r.cosmetic
  FROM (VALUES
    (1, 'free', 0, 'coins', 100, NULL, NULL),
    (1, 'premium', 0, 'card', 0, '7', NULL),
    (2, 'free', 100, 'pack', 1, NULL, NULL),
    (2, 'premium', 100, 'coins', 500, NULL, NULL),
    (3, 'free', 250, 'coins', 150, NULL, NULL),
    (3, 'premium', 250, 'gems', 25, NULL, NULL),
    (4, 'free', 450, 'gems', 10, NULL, NULL),
    (4, 'premium', 450, 'card', 0, '62', NULL),
    (5, 'free', 700, 'pack', 1, NULL, NULL),
    (5, 'premium', 700, 'exclusive', 0, NULL, 'Gold Border'),
    (6, 'free', 1000, 'coins', 200, NULL, NULL),
    (6, 'premium', 1000, 'pack', 3, NULL, NULL),
    (7, 'free', 1350, 'gems', 15, NULL, NULL),
    (7, 'premium', 1350, 'card', 0, '66', NULL),
    (8, 'free', 1750, 'pack', 2, NULL, NULL),
    (8, 'premium', 1750, 'gems', 50, NULL, NULL),
    (9, 'free', 2200, 'coins', 300, NULL, NULL),
    (9, 'premium', 2200, 'exclusive', 0, NULL, 'Teddy Emote'),
    (10, 'free', 2700, 'pack', 2, NULL, NULL),
    (10, 'premium', 2700, 'card', 0, '69', NULL),
    (11, 'free', 3250, 'coins', 350, NULL, NULL),
    (11, 'premium', 3250, 'gems', 60, NULL, NULL),
    (12, 'free', 3850, 'pack', 2, NULL, NULL),
    (12, 'premium', 3850, 'pack', 3, NULL, NULL),
    (13, 'free', 4500, 'gems', 20, NULL, NULL),
    (13, 'premium', 4500, 'card', 0, '65', NULL),
    (14, 'free', 5200, 'coins', 400, NULL, NULL),
    (14, 'premium', 5200, 'gems', 70, NULL, NULL),
    (15, 'free', 5950, 'pack', 3, NULL, NULL),
    (15, 'premium', 5950, 'exclusive', 0, NULL, 'Diamond Border'),
    (16, 'free', 6750, 'gems', 25, NULL, NULL),
    (16, 'premium', 6750, 'card', 0, '68', NULL),
    (17, 'free', 7600, 'coins', 450, NULL, NULL),
    (17, 'premium', 7600, 'coins', 800, NULL, NULL),
    (18, 'free', 8500, 'pack', 3, NULL, NULL),
    (18, 'premium', 8500, 'pack', 4, NULL, NULL),
    (19, 'free', 9450, 'gems', 30, NULL, NULL),
    (19, 'premium', 9450, 'card', 0, '19', NULL),
    (20, 'free', 10450, 'coins', 500, NULL, NULL),
    (20, 'premium', 10450, 'gems', 90, NULL, NULL),
    (21, 'free', 11500, 'pack', 4, NULL, NULL),
    (21, 'premium', 11500, 'exclusive', 0, NULL, 'Confetti Cannon Emote'),
    (22, 'free', 12600, 'gems', 35, NULL, NULL),
    (22, 'premium', 12600, 'card', 0, '20', NULL),
    (23, 'free', 13750, 'coins', 550, NULL, NULL),
    (23, 'premium', 13750, 'coins', 1000, NULL, NULL),
    (24, 'free', 14950, 'pack', 4, NULL, NULL),
    (24, 'premium', 14950, 'pack', 5, NULL, NULL),
    (25, 'free', 16200, 'pack', 5, NULL, NULL),
    (25, 'premium', 16200, 'card', 0, '21', NULL)
  ) AS r(tier, track, xp_required, kind, amount, card_id, cosmetic)
  WHERE r.tier = p_tier AND r.track = p_track;
$$;

CREATE OR REPLACE FUNCTION public.reward_season_xp(p_uid UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(sum(COALESCE(xp, 0)), 0)::integer
  FROM public.reward_tickets
  WHERE user_id = p_uid
    AND proof_hash IS NOT NULL
    AND redeemed_at IS NOT NULL
    AND public.reward_season_key(redeemed_at) = public.reward_season_key();
$$;

CREATE OR REPLACE FUNCTION public.claim_battle_pass(p_tier INTEGER, p_track TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row RECORD;
  v_xp INTEGER;
  v_key TEXT;
  v_save JSONB;
  v_coins INTEGER := 0;
  v_gems INTEGER := 0;
  v_packs INTEGER := 0;
  v_card TEXT;
  v_cos TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_tier IS NULL OR p_tier < 1 OR p_tier > 25 OR p_track NOT IN ('free', 'premium') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT * INTO v_row FROM public.battle_pass_row(p_tier, p_track);
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  v_save := public.reward_save(v_uid);
  -- Season XP is what verified fights and paid challenge claims recorded.
  -- The save's seasonXP is not an accepted economy field.
  v_xp := public.reward_season_xp(v_uid) + COALESCE((
    SELECT sum(xp) FROM public.reward_claims
    WHERE user_id = v_uid AND grandfathered IS NOT TRUE
      AND public.reward_season_key(claimed_at) = public.reward_season_key()
  ), 0);
  IF v_xp < v_row.xp_required THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short', 'progress', v_xp);
  END IF;
  IF p_track = 'premium' THEN
    INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
    IF COALESCE((
      SELECT premium_season FROM public.reward_progress WHERE user_id = v_uid
    ), '') IS DISTINCT FROM public.reward_season_key()
       AND NOT (
         COALESCE((v_save->>'hasBattlePassPremium')::boolean, false)
         AND EXISTS (
           SELECT 1 FROM public.economy_wallet w
           WHERE w.user_id = v_uid
             AND COALESCE(w.accepted->>'hasBattlePassPremium', 'false') = 'true'
         )
       ) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'needs-premium');
    END IF;
  END IF;

  v_key := 'bp:' || public.reward_season_key() || ':' || p_track || ':' || p_tier::text;
  IF COALESCE(v_save->'claimedBattlePassRewards'->p_track, '[]'::jsonb) @> pg_catalog.to_jsonb(p_tier) THEN
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, v_key, TRUE)
    ON CONFLICT DO NOTHING;
  END IF;

  IF v_row.kind = 'coins' THEN v_coins := v_row.amount;
  ELSIF v_row.kind = 'gems' THEN v_gems := v_row.amount;
  ELSIF v_row.kind = 'pack' THEN v_packs := v_row.amount;
  ELSIF v_row.kind = 'card' THEN
    IF EXISTS (SELECT 1 FROM public.pack_owned WHERE user_id = v_uid AND card_id = v_row.card_id) THEN
      v_coins := CASE (SELECT rarity FROM public.pack_catalog WHERE id = v_row.card_id)
        WHEN 'legendary' THEN 150 WHEN 'epic' THEN 75 WHEN 'rare' THEN 40
        WHEN 'uncommon' THEN 20 ELSE 10 END;
    ELSIF NOT public.reward_held(v_uid, v_key)
          AND NOT EXISTS (
            SELECT 1 FROM public.reward_claims
            WHERE user_id = v_uid AND claim_key = v_key
          ) THEN
      v_card := v_row.card_id;
    END IF;
  ELSIF v_row.kind = 'exclusive' THEN
    v_cos := v_row.cosmetic;
  END IF;

  v_save := public.reward_take(v_uid, v_key, v_coins, v_gems, v_packs, 0, 0, 0, v_card, v_cos);
  IF v_card IS NOT NULL
     AND COALESCE((v_save->>'grandfathered')::boolean, false) IS NOT TRUE
     AND COALESCE((v_save->>'replay')::boolean, false) IS NOT TRUE THEN
    INSERT INTO public.pack_owned (user_id, card_id) VALUES (v_uid, v_card)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN v_save;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_premium_pass()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_save JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 8, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  v_save := public.reward_save(v_uid);
  IF COALESCE((v_save->>'hasBattlePassPremium')::boolean, false) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1 FROM public.economy_wallet w
       WHERE w.user_id = v_uid
         AND COALESCE(w.accepted->>'hasBattlePassPremium', 'false') = 'true'
     ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'needs-premium');
  END IF;
  INSERT INTO public.reward_progress (user_id, premium_season)
  VALUES (v_uid, public.reward_season_key())
  ON CONFLICT (user_id) DO UPDATE SET premium_season = EXCLUDED.premium_season;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'season', public.reward_season_key());
END;
$$;

CREATE OR REPLACE FUNCTION public.reward_nightly_best(p_uid UUID)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_day DATE;
  v_run INTEGER := 0;
  v_best INTEGER := 0;
  v_prev DATE;
BEGIN
  FOR v_day IN
    SELECT DISTINCT public.reward_utc_day(redeemed_at)
    FROM public.reward_tickets
    WHERE user_id = p_uid AND proof_hash IS NOT NULL AND won IS TRUE
      AND COALESCE(deal->>'nightly', '') <> ''
    ORDER BY 1
  LOOP
    IF v_prev IS NOT NULL AND v_day = v_prev + 1 THEN
      v_run := v_run + 1;
    ELSE
      v_run := 1;
    END IF;
    v_best := GREATEST(v_best, v_run);
    v_prev := v_day;
  END LOOP;
  RETURN v_best;
END;
$$;

CREATE OR REPLACE FUNCTION public.achievement_need(p_id TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_id
    WHEN 'first_win' THEN 1 WHEN 'win_10' THEN 10 WHEN 'win_50' THEN 50 WHEN 'win_100' THEN 100
    WHEN 'play_100' THEN 100 WHEN 'win_streak_5' THEN 5 WHEN 'win_streak_10' THEN 10
    WHEN 'perfect_win' THEN 1 WHEN 'clean_5' THEN 5 WHEN 'comeback' THEN 1 WHEN 'comeback_3' THEN 3
    WHEN 'hard_1' THEN 1 WHEN 'hard_25' THEN 25
    WHEN 'deal_1000_damage' THEN 1000 WHEN 'heal_500' THEN 500
    WHEN 'nightly_3' THEN 3 WHEN 'nightly_7' THEN 7
    WHEN 'brawl_1' THEN 1 WHEN 'brawl_10' THEN 10
    WHEN 'crawl_3' THEN 3 WHEN 'story_3' THEN 3
    WHEN 'collect_20' THEN 20 WHEN 'collect_40' THEN 40 WHEN 'collect_55' THEN 55
    WHEN 'crew_5' THEN 5 WHEN 'hen_5' THEN 5 WHEN 'naughty_5' THEN 5
    WHEN 'stars_10' THEN 10 WHEN 'packs_50' THEN 50
    WHEN 'level_10' THEN 8 WHEN 'level_25' THEN 12 WHEN 'level_50' THEN 14
    WHEN 'daily_7' THEN 7 WHEN 'daily_30' THEN 30
    WHEN 'collect_all' THEN 1
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.achievement_reward(p_id TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_id
    WHEN 'first_win' THEN 100 WHEN 'win_10' THEN 500 WHEN 'win_50' THEN 2000
    WHEN 'win_streak_5' THEN 300 WHEN 'collect_20' THEN 400 WHEN 'collect_40' THEN 1000
    WHEN 'collect_55' THEN 2500 WHEN 'collect_all' THEN 10000 WHEN 'play_100' THEN 1000
    WHEN 'deal_1000_damage' THEN 500 WHEN 'heal_500' THEN 300 WHEN 'perfect_win' THEN 1000
    WHEN 'comeback' THEN 500 WHEN 'level_10' THEN 500 WHEN 'level_25' THEN 1500
    WHEN 'daily_7' THEN 700 WHEN 'win_100' THEN 4000 WHEN 'win_streak_10' THEN 800
    WHEN 'level_50' THEN 3000 WHEN 'daily_30' THEN 2500 WHEN 'comeback_3' THEN 1200
    WHEN 'clean_5' THEN 200 WHEN 'hard_1' THEN 100 WHEN 'hard_25' THEN 400
    WHEN 'nightly_3' THEN 100 WHEN 'nightly_7' THEN 250
    WHEN 'brawl_1' THEN 100 WHEN 'brawl_10' THEN 250
    WHEN 'crawl_3' THEN 150 WHEN 'story_3' THEN 150
    WHEN 'crew_5' THEN 150 WHEN 'hen_5' THEN 150 WHEN 'naughty_5' THEN 150
    WHEN 'stars_10' THEN 150 WHEN 'packs_50' THEN 200
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.achievement_have(p_uid UUID, p_id TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_player public.players%ROWTYPE;
  v_n INTEGER := 0;
  v_save JSONB := public.reward_save(p_uid);
BEGIN
  SELECT * INTO v_player FROM public.players WHERE user_id = p_uid;
  IF p_id IN ('first_win', 'win_10', 'win_50', 'win_100') THEN
    RETURN COALESCE(v_player.total_wins, 0);
  END IF;
  IF p_id = 'play_100' THEN RETURN COALESCE(v_player.total_battles, 0); END IF;
  IF p_id IN ('win_streak_5', 'win_streak_10') THEN
    RETURN GREATEST(COALESCE(v_player.best_win_streak, 0), COALESCE(v_player.current_win_streak, 0));
  END IF;
  IF p_id = 'deal_1000_damage' THEN RETURN COALESCE(v_player.total_damage_dealt, 0); END IF;
  IF p_id = 'heal_500' THEN RETURN COALESCE(v_player.total_healing_done, 0); END IF;
  IF p_id IN ('perfect_win', 'clean_5') THEN
    SELECT count(*) INTO v_n FROM public.reward_tickets
    WHERE user_id = p_uid AND clean_win IS TRUE;
    RETURN v_n;
  END IF;
  IF p_id IN ('comeback', 'comeback_3') THEN
    SELECT count(*) INTO v_n FROM public.reward_tickets
    WHERE user_id = p_uid AND last_call IS TRUE;
    RETURN v_n;
  END IF;
  IF p_id IN ('hard_1', 'hard_25') THEN
    SELECT count(*) INTO v_n FROM public.reward_tickets
    WHERE user_id = p_uid AND hard_win IS TRUE;
    RETURN v_n;
  END IF;
  IF p_id IN ('collect_20', 'collect_40', 'collect_55', 'collect_all') THEN
    SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = p_uid;
    IF p_id = 'collect_all' THEN
      RETURN CASE WHEN (
        SELECT count(*) FROM public.pack_owned o
        JOIN public.pack_catalog c ON c.id = o.card_id
        WHERE o.user_id = p_uid AND public.pack_card_in_pool(c.id)
      ) >= (SELECT count(*) FROM public.pack_catalog c WHERE public.pack_card_in_pool(c.id)) THEN 1 ELSE 0 END;
    END IF;
    RETURN v_n;
  END IF;
  IF p_id = 'crew_5' THEN
    SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = p_uid AND card_id LIKE 'ck-%';
    RETURN v_n;
  END IF;
  IF p_id = 'hen_5' THEN
    SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = p_uid AND card_id LIKE 'hd-%';
    RETURN v_n;
  END IF;
  IF p_id = 'naughty_5' THEN
    SELECT count(*) INTO v_n FROM public.pack_owned WHERE user_id = p_uid AND card_id LIKE 'xm-%';
    RETURN v_n;
  END IF;
  IF p_id = 'packs_50' THEN
    SELECT COALESCE(opens, 0) INTO v_n FROM public.pack_wallet WHERE user_id = p_uid;
    RETURN COALESCE(v_n, 0);
  END IF;
  IF p_id IN ('level_10', 'level_25', 'level_50') THEN
    RETURN public.reward_level_of(p_uid);
  END IF;
  IF p_id IN ('daily_7', 'daily_30') THEN
    SELECT COALESCE(daily_streak, 0) INTO v_n FROM public.coin_grant_state WHERE user_id = p_uid;
    RETURN COALESCE(v_n, 0);
  END IF;
  IF p_id IN ('brawl_1', 'brawl_10') THEN
    SELECT count(*) INTO v_n
    FROM public.pvp_matches m
    JOIN public.pvp_players pl ON pl.match_id = m.id AND pl.user_id = p_uid
    WHERE m.status = 'finished' AND m.winner_seat = pl.seat;
    RETURN v_n;
  END IF;
  IF p_id = 'crawl_3' THEN
    SELECT count(*) INTO v_n FROM public.reward_claims
    WHERE user_id = p_uid AND claim_key LIKE 'crawl:%';
    RETURN v_n;
  END IF;
  IF p_id = 'story_3' THEN
    SELECT count(*) INTO v_n FROM public.reward_claims
    WHERE user_id = p_uid AND claim_key LIKE 'story:%' AND grandfathered IS NOT TRUE;
    IF v_n < 3 AND COALESCE(v_save->'completedAchievements', '[]'::jsonb) ? 'story_3' THEN
      RETURN 3;
    END IF;
    RETURN v_n;
  END IF;
  IF p_id IN ('nightly_3', 'nightly_7') THEN
    RETURN public.reward_nightly_best(p_uid);
  END IF;
  IF p_id = 'stars_10' THEN
    SELECT COALESCE(sum(LEAST(3, GREATEST(0, value::integer))), 0) INTO v_n
    FROM pg_catalog.jsonb_each_text(COALESCE(v_save->'cardStars', '{}'::jsonb)) s
    WHERE EXISTS (
      SELECT 1 FROM public.pack_owned o
      WHERE o.user_id = p_uid AND o.card_id = s.key
    );
    RETURN COALESCE(v_n, 0);
  END IF;
  RETURN 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_achievements()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_id TEXT;
  v_need INTEGER;
  v_pay INTEGER;
  v_out JSONB := '[]'::jsonb;
  v_one JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  PERFORM 1 FROM public.players WHERE user_id = v_uid FOR UPDATE;

  FOREACH v_id IN ARRAY ARRAY[
    'first_win','win_10','win_50','win_100','play_100','win_streak_5','win_streak_10',
    'perfect_win','clean_5','comeback','comeback_3','hard_1','hard_25',
    'deal_1000_damage','heal_500','nightly_3','nightly_7','brawl_1','brawl_10',
    'crawl_3','story_3','collect_20','collect_40','collect_55','collect_all',
    'crew_5','hen_5','naughty_5','stars_10','packs_50',
    'level_10','level_25','level_50','daily_7','daily_30'
  ]
  LOOP
    v_need := public.achievement_need(v_id);
    v_pay := public.achievement_reward(v_id);
    IF v_need IS NULL OR v_pay IS NULL THEN
      CONTINUE;
    END IF;
    IF public.achievement_have(v_uid, v_id) < v_need
       AND NOT public.reward_held(v_uid, 'ach:' || v_id) THEN
      CONTINUE;
    END IF;
    v_one := public.reward_take(v_uid, 'ach:' || v_id, v_pay, 0, 0, 0, 0, 0, NULL, NULL);
    IF COALESCE((v_one->>'replay')::boolean, false) IS NOT TRUE
       OR COALESCE((v_one->>'grandfathered')::boolean, false) THEN
      v_out := v_out || pg_catalog.jsonb_build_array(v_one || pg_catalog.jsonb_build_object('id', v_id));
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'paid', v_out);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_level_reward(p_mark INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_level INTEGER;
  v_need INTEGER;
  v_coins INTEGER;
  v_packs INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  SELECT level, coins, packs INTO v_need, v_coins, v_packs
  FROM (VALUES
    (2, 2, 40, 0), (3, 3, 0, 1), (5, 5, 80, 0), (8, 8, 0, 1),
    (15, 9, 0, 2), (10, 10, 150, 0), (20, 11, 250, 0),
    (25, 12, 400, 1), (35, 13, 0, 2), (50, 14, 800, 1)
  ) AS t(mark, level, coins, packs)
  WHERE mark = p_mark;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  v_level := public.reward_level_of(v_uid);
  IF v_level < v_need AND NOT public.reward_held(v_uid, 'level:' || p_mark::text) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  RETURN public.reward_take(v_uid, 'level:' || p_mark::text, v_coins, 0, v_packs, 0, 0, 0, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_plaque(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_need INTEGER;
  v_coins INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  SELECT level, coins INTO v_need, v_coins
  FROM (VALUES ('plaque_10', 7, 200), ('plaque_25', 11, 500), ('plaque_50', 14, 1000))
    AS t(id, level, coins)
  WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  IF public.reward_level_of(v_uid) < v_need AND NOT public.reward_held(v_uid, 'plaque:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  RETURN public.reward_take(v_uid, 'plaque:' || p_id, v_coins, 0, 0, 0, 0, 0, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_collection_set(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_need INTEGER;
  v_have INTEGER;
  v_coins INTEGER;
  v_packs INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  SELECT coins, packs INTO v_coins, v_packs
  FROM (VALUES
    ('common', 250, 0), ('uncommon', 400, 1), ('rare', 700, 1),
    ('epic', 1000, 2), ('legendary', 2000, 3)
  ) AS t(id, coins, packs)
  WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  SELECT count(*) INTO v_need FROM public.pack_catalog c
  WHERE c.rarity = p_id AND public.pack_card_in_pool(c.id);
  SELECT count(*) INTO v_have FROM public.pack_owned o
  JOIN public.pack_catalog c ON c.id = o.card_id
  WHERE o.user_id = v_uid AND c.rarity = p_id AND public.pack_card_in_pool(c.id);
  IF v_need <= 0 OR v_have < v_need THEN
    IF NOT public.reward_held(v_uid, 'set:' || p_id) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
    END IF;
  END IF;
  RETURN public.reward_take(v_uid, 'set:' || p_id, v_coins, 0, v_packs, 0, 0, 0, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_star_set(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_id NOT IN ('common', 'uncommon', 'rare', 'epic', 'legendary') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  IF NOT public.retention_earned(v_uid, 'star_' || p_id)
     AND NOT public.reward_held(v_uid, 'star:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  RETURN public.reward_take(v_uid, 'star:' || p_id, 300, 0, 1, 0, 0, 0, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_story(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_coins INTEGER;
  v_packs INTEGER;
  v_prev TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  SELECT coins, packs, prev INTO v_coins, v_packs, v_prev
  FROM (VALUES
    ('story_first_round', 150, 1, NULL),
    ('story_lock_in', 400, 2, 'story_first_round'),
    ('story_chucks_crew', 250, 1, 'story_lock_in'),
    ('story_missing_belt', 300, 1, 'story_chucks_crew'),
    ('story_velvet_curtain', 300, 1, 'story_missing_belt'),
    ('story_slow_confession', 350, 2, 'story_velvet_curtain'),
    ('story_closing_time', 400, 2, 'story_slow_confession'),
    ('story_out_of_order', 600, 3, 'story_closing_time')
  ) AS t(id, coins, packs, prev)
  WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  IF v_prev IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.reward_claims
       WHERE user_id = v_uid AND claim_key = 'story:' || v_prev
     )
     AND NOT public.reward_held(v_uid, 'story:' || v_prev) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'locked');
  END IF;
  IF p_id IN ('story_first_round', 'story_lock_in', 'story_chucks_crew')
     AND NOT public.retention_earned(v_uid, p_id)
     AND NOT public.reward_held(v_uid, 'story:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'story_missing_belt'
     AND (COALESCE((SELECT total_wins FROM public.players WHERE user_id = v_uid), 0) < 50
          OR (SELECT count(*) FROM public.pack_owned WHERE user_id = v_uid) < 28
          OR COALESCE((SELECT opens FROM public.pack_wallet WHERE user_id = v_uid), 0) < 10)
     AND NOT public.reward_held(v_uid, 'story:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'story_velvet_curtain'
     AND (COALESCE((SELECT total_wins FROM public.players WHERE user_id = v_uid), 0) < 65
          OR COALESCE((SELECT best_win_streak FROM public.players WHERE user_id = v_uid), 0) < 4
          OR COALESCE((SELECT total_healing_done FROM public.players WHERE user_id = v_uid), 0) < 150)
     AND NOT public.reward_held(v_uid, 'story:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'story_slow_confession'
     AND (COALESCE((SELECT total_wins FROM public.players WHERE user_id = v_uid), 0) < 80
          OR public.reward_level_of(v_uid) < 9
          OR public.reward_nightly_best(v_uid) < 2)
     AND NOT public.reward_held(v_uid, 'story:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'story_closing_time'
     AND (COALESCE((SELECT total_wins FROM public.players WHERE user_id = v_uid), 0) < 100
          OR COALESCE((SELECT total_damage_dealt FROM public.players WHERE user_id = v_uid), 0) < 3000
          OR public.achievement_have(v_uid, 'stars_10') < 3)
     AND NOT public.reward_held(v_uid, 'story:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'story_out_of_order'
     AND (COALESCE((SELECT total_wins FROM public.players WHERE user_id = v_uid), 0) < 120
          OR public.reward_level_of(v_uid) < 10)
     AND NOT public.reward_held(v_uid, 'story:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  RETURN public.reward_take(v_uid, 'story:' || p_id, v_coins, 0, v_packs, 0, 0, 0, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_bar_crawl()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_week DATE := public.reward_week_start();
  v_facts JSONB;
  v_day JSONB;
  v_cards INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  IF COALESCE((SELECT total_battles FROM public.players WHERE user_id = v_uid), 0) < 3 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  v_facts := public.reward_week_facts(v_uid, v_week);
  SELECT COALESCE(sum(COALESCE(cards_played, 0)), 0),
         COALESCE(sum(COALESCE(damage, 0)), 0)
    INTO v_cards, v_day
  FROM public.reward_tickets
  WHERE user_id = v_uid AND proof_hash IS NOT NULL
    AND public.reward_utc_day(redeemed_at) >= v_week;
  IF COALESCE((v_facts->>'weeklyWins')::integer, 0) < 1
     OR COALESCE((v_day->>'sum')::integer, 0) < 0 THEN
    NULL;
  END IF;
  IF (SELECT count(*) FROM public.reward_tickets
      WHERE user_id = v_uid AND proof_hash IS NOT NULL
        AND public.reward_utc_day(redeemed_at) >= v_week) < 1
     OR COALESCE((v_facts->>'weeklyWins')::integer, 0) < 1
     OR COALESCE((
       SELECT sum(COALESCE(damage, 0)) FROM public.reward_tickets
       WHERE user_id = v_uid AND proof_hash IS NOT NULL
         AND public.reward_utc_day(redeemed_at) >= v_week
     ), 0) < 40
     OR v_cards < 8 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  RETURN public.reward_take(
    v_uid, 'crawl:' || pg_catalog.to_char(v_week, 'YYYY-MM-DD'),
    250, 0, 1, 0, 0, 0, NULL, NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_catch_up()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_week DATE := public.reward_week_start();
  v_seen TIMESTAMPTZ;
  v_days INTEGER;
  v_coins INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  SELECT created_at INTO v_seen FROM auth.users WHERE id = v_uid;
  v_days := GREATEST(0, public.reward_utc_day() - public.reward_utc_day(v_seen));
  IF v_days < 7 OR public.reward_level_of(v_uid) >= pg_catalog.floor(v_days / 3.0) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  v_coins := LEAST(400, v_days * 15);
  RETURN public.reward_take(
    v_uid, 'catch:' || pg_catalog.to_char(v_week, 'YYYY-MM-DD'),
    v_coins, 0, 1, 0, 0, 0, NULL, NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_season_quest(p_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_wins INTEGER;
  v_packs INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_id NOT IN ('nl-stay', 'nl-cards', 'nl-pack') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.card_seasons
    WHERE id = 'naughty-list' AND pg_catalog.now() >= starts_at AND pg_catalog.now() < ends_at
  ) AND NOT public.reward_held(v_uid, 'quest:' || p_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  SELECT COALESCE(count(*) FILTER (WHERE t.won IS TRUE), 0) INTO v_wins
  FROM public.reward_tickets t
  JOIN public.card_seasons s ON s.id = 'naughty-list'
  WHERE t.user_id = v_uid AND t.proof_hash IS NOT NULL
    AND t.redeemed_at >= s.starts_at AND t.redeemed_at < s.ends_at;
  SELECT count(*) INTO v_packs
  FROM public.pack_receipts r
  JOIN public.card_seasons s ON s.id = 'naughty-list'
  WHERE r.user_id = v_uid
    AND r.opened_at >= s.starts_at AND r.opened_at < s.ends_at;
  IF p_id = 'nl-stay' AND v_wins < 1 AND NOT public.reward_held(v_uid, 'quest:nl-stay') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'nl-cards' AND COALESCE((
    SELECT sum(COALESCE(t.cards_played, 0)) FROM public.reward_tickets t
    JOIN public.card_seasons s ON s.id = 'naughty-list'
    WHERE t.user_id = v_uid AND t.proof_hash IS NOT NULL
      AND t.redeemed_at >= s.starts_at AND t.redeemed_at < s.ends_at
  ), 0) < 8 AND NOT public.reward_held(v_uid, 'quest:nl-cards') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'nl-pack' AND COALESCE(v_packs, 0) < 1 AND NOT public.reward_held(v_uid, 'quest:nl-pack') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF p_id = 'nl-stay' THEN
    RETURN public.reward_take(v_uid, 'quest:nl-stay', 80, 0, 0, 0, 0, 0, NULL, NULL);
  END IF;
  IF p_id = 'nl-cards' THEN
    RETURN public.reward_take(v_uid, 'quest:nl-cards', 120, 0, 0, 0, 0, 0, NULL, NULL);
  END IF;
  RETURN public.reward_take(v_uid, 'quest:nl-pack', 0, 0, 1, 0, 0, 0, NULL, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_nightly_milestone()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_save JSONB;
  v_streak INTEGER;
  v_packs INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  v_save := public.reward_save(v_uid);
  SELECT count(*) INTO v_streak
  FROM public.reward_tickets
  WHERE user_id = v_uid AND proof_hash IS NOT NULL AND won IS TRUE
    AND COALESCE(deal->>'nightly', '') <> ''
    AND public.reward_utc_day(redeemed_at) > public.reward_utc_day() - 28;
  -- A run is consecutive nights. Count back from today.
  v_streak := 0;
  WHILE EXISTS (
    SELECT 1 FROM public.reward_tickets
    WHERE user_id = v_uid AND proof_hash IS NOT NULL AND won IS TRUE
      AND COALESCE(deal->>'nightly', '') <> ''
      AND public.reward_utc_day(redeemed_at) = public.reward_utc_day() - v_streak
  ) LOOP
    v_streak := v_streak + 1;
  END LOOP;
  IF v_streak = 3 THEN v_packs := 1;
  ELSIF v_streak = 7 OR (v_streak > 7 AND v_streak % 7 = 0) THEN v_packs := 2;
  END IF;
  IF v_packs = 0 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.reward_tickets
    WHERE user_id = v_uid AND proof_hash IS NOT NULL AND won IS TRUE
      AND COALESCE(deal->>'nightly', '') <> ''
      AND public.reward_utc_day(redeemed_at) = public.reward_utc_day()
  ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  RETURN public.reward_take(
    v_uid, 'night:' || v_streak::text || ':' || pg_catalog.to_char(public.reward_utc_day(), 'YYYY-MM-DD'),
    0, 0, v_packs, 0, 0, 0, NULL, NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_level_bonus()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_level INTEGER;
  v_from INTEGER;
  v_coins INTEGER := 0;
  v_i INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;
  SELECT level_bonus_through INTO v_from FROM public.reward_progress WHERE user_id = v_uid FOR UPDATE;
  v_level := public.reward_level_of(v_uid);
  -- First sight of an existing player: levels already reached were paid locally.
  IF v_from = 1 AND v_level > 1 AND public.reward_save(v_uid) <> '{}'::jsonb THEN
    UPDATE public.reward_progress SET level_bonus_through = v_level WHERE user_id = v_uid;
    RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', true, 'coins', 0, 'grandfathered', true);
  END IF;
  IF v_level <= v_from THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', true, 'coins', 0);
  END IF;
  FOR v_i IN (v_from + 1)..v_level LOOP
    v_coins := v_coins + 100 * v_i;
  END LOOP;
  UPDATE public.reward_progress SET level_bonus_through = v_level WHERE user_id = v_uid;
  PERFORM public.reward_pay(v_uid, v_coins, 0, 0, 0, 0);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'replay', false, 'coins', v_coins, 'level', v_level);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_daily_extras()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_day DATE := public.reward_utc_day();
  v_plaques INTEGER := 0;
  v_save JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.timed_coin_grants
    WHERE user_id = v_uid AND kind = 'daily'
      AND period = pg_catalog.to_char(v_day, 'YYYY-MM-DD')
  ) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'short');
  END IF;
  v_save := public.reward_save(v_uid);
  SELECT LEAST(3, count(DISTINCT plaque)) INTO v_plaques
  FROM (
    SELECT substr(claim_key, 8) AS plaque
    FROM public.reward_claims
    WHERE user_id = v_uid AND claim_key LIKE 'plaque:%'
    UNION
    SELECT mark FROM public.retention_marks
    WHERE user_id = v_uid AND mark LIKE 'plaque_%'
  ) owned
  WHERE plaque IN ('plaque_10', 'plaque_25', 'plaque_50');
  RETURN public.reward_take(
    v_uid, 'dailyx:' || pg_catalog.to_char(v_day, 'YYYY-MM-DD'),
    v_plaques * 10, 0, 0, 0, 0, 0, NULL, NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.grandfather_reward_claims()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_save JSONB;
  v_id TEXT;
  v_n INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.consume_rate_limit(v_uid, 'reward_claim', 8, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;
  v_save := public.reward_save(v_uid);
  INSERT INTO public.reward_progress (user_id) VALUES (v_uid) ON CONFLICT DO NOTHING;

  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'completedAchievements', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'ach:' || v_id, TRUE) ON CONFLICT DO NOTHING;
    v_n := v_n + 1;
  END LOOP;
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedSets', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'set:' || v_id, TRUE) ON CONFLICT DO NOTHING;
  END LOOP;
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedStarSets', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'star:' || v_id, TRUE) ON CONFLICT DO NOTHING;
  END LOOP;
  -- A chapter already on the save stays paid. A forged list still cannot
  -- open a later chapter: claim_story checks the previous claim, and a
  -- grandfathered row does not count toward story_3.
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedChapters', '[]'::jsonb) || COALESCE(v_save->'shutChapters', '[]'::jsonb))
  LOOP
    IF v_id IN (
      'story_first_round', 'story_lock_in', 'story_chucks_crew', 'story_missing_belt',
      'story_velvet_curtain', 'story_slow_confession', 'story_closing_time', 'story_out_of_order'
    ) THEN
      INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
      VALUES (v_uid, 'story:' || v_id, TRUE) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  IF COALESCE((v_save->>'hasBattlePassPremium')::boolean, false)
     AND EXISTS (
       SELECT 1 FROM public.economy_wallet w
       WHERE w.user_id = v_uid
         AND COALESCE(w.accepted->>'hasBattlePassPremium', 'false') = 'true'
     ) THEN
    UPDATE public.reward_progress
       SET premium_season = public.reward_season_key()
     WHERE user_id = v_uid;
  END IF;
  FOR v_id IN SELECT jsonb_array_elements_text(COALESCE(v_save->'claimedPlaques', '[]'::jsonb) || COALESCE(v_save->'nailedPlaques', '[]'::jsonb))
  LOOP
    INSERT INTO public.reward_claims (user_id, claim_key, grandfathered)
    VALUES (v_uid, 'plaque:' || v_id, TRUE) ON CONFLICT DO NOTHING;
  END LOOP;

  UPDATE public.reward_progress
     SET level_bonus_through = GREATEST(level_bonus_through, public.reward_level_of(v_uid))
   WHERE user_id = v_uid;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'seen', v_n);
END;
$$;

-- Drop the old six-argument fight payer so the new defaults are the only body.
DROP FUNCTION IF EXISTS public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER);

ALTER FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_verified_house_reward(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER) TO service_role;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'reward_utc_day(timestamptz)',
    'reward_season_key(timestamptz)',
    'reward_week_start(timestamptz)',
    'reward_save(uuid)',
    'reward_level_of(uuid)',
    'reward_pay(uuid,integer,integer,integer,integer,integer)',
    'reward_receipt(reward_claims)',
    'reward_held(uuid,text)',
    'reward_take(uuid,text,integer,integer,integer,integer,integer,integer,text,text)',
    'reward_day_facts(uuid,date)',
    'reward_week_facts(uuid,date)',
    'challenge_pool_row(text)',
    'reward_imul(bigint,bigint)',
    'challenge_shuffle(integer,bigint)',
    'challenge_dealt(text,text)',
    'reward_fnv(text)',
    'challenge_visible(uuid,text)',
    'reward_nightly_best(uuid)',
    'battle_pass_row(integer,text)',
    'reward_season_xp(uuid)',
    'achievement_need(text)',
    'achievement_reward(text)',
    'achievement_have(uuid,text)'
  ]
  LOOP
    EXECUTE 'ALTER FUNCTION public.' || fn || ' OWNER TO postgres';
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || fn || ' FROM PUBLIC, anon, authenticated';
  END LOOP;
END $$;

ALTER FUNCTION public.claim_challenge(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_battle_pass(INTEGER, TEXT) OWNER TO postgres;
ALTER FUNCTION public.settle_achievements() OWNER TO postgres;
ALTER FUNCTION public.claim_level_reward(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.claim_plaque(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_collection_set(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_star_set(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_story(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_bar_crawl() OWNER TO postgres;
ALTER FUNCTION public.claim_catch_up() OWNER TO postgres;
ALTER FUNCTION public.claim_season_quest(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_nightly_milestone() OWNER TO postgres;
ALTER FUNCTION public.claim_level_bonus() OWNER TO postgres;
ALTER FUNCTION public.claim_daily_extras() OWNER TO postgres;
ALTER FUNCTION public.grandfather_reward_claims() OWNER TO postgres;
ALTER FUNCTION public.challenge_board() OWNER TO postgres;
ALTER FUNCTION public.reroll_challenge(TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.record_premium_pass() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.claim_challenge(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_battle_pass(INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.settle_achievements() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_level_reward(INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_plaque(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_collection_set(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_star_set(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_story(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_bar_crawl() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_catch_up() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_season_quest(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_nightly_milestone() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_level_bonus() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_daily_extras() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.grandfather_reward_claims() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.challenge_board() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reroll_challenge(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_premium_pass() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.claim_challenge(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_battle_pass(INTEGER, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.settle_achievements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_level_reward(INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_plaque(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_collection_set(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_star_set(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_story(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_bar_crawl() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_catch_up() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_season_quest(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_nightly_milestone() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_level_bonus() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_daily_extras() TO authenticated;
GRANT EXECUTE ON FUNCTION public.grandfather_reward_claims() TO authenticated;
GRANT EXECUTE ON FUNCTION public.challenge_board() TO authenticated;
GRANT EXECUTE ON FUNCTION public.reroll_challenge(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_premium_pass() TO authenticated;
