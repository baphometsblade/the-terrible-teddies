-- Coin Doubler time and the daily / morning / night coin bonuses are no
-- longer a number the browser sends.
--
-- sync_battle_result still accepts p_coins_earned so a cached client keeps
-- calling the same function. The argument is discarded. Coins are the fight
-- formula, doubled only inside a span this database sold, and scaled by a
-- night only once per player per period. A locked deal still returns before
-- that write, so a verified fight is not paid twice: apply_verified_house_reward
-- paid the base, and claim_verified_fight_bonus adds only the extra.
--
-- claim_daily_bonus and claim_morning_bonus take no amount. The day, the
-- streak, the comeback and the 40-coin morning gift are computed from
-- pg_catalog.now() and this account's row. A second call in the same UTC
-- period returns the stored grant and inserts nothing.
--
-- extend_coin_doubler charges 25 gems from user_gems and appends 24 hours.
-- It does not take an expiry. Earned gems that exist only in the save cannot
-- open a span: the call returns reason 'gems' and writes nothing.
--
-- Fail safe for a cached client: it never receives these functions' coins,
-- and the battle sync no longer adds the amount it asked for. It cannot be
-- paid twice for one period.
--
-- Apply this migration before the client that calls the new functions.
-- search_path is empty. The tables are not readable or writable by anon or
-- authenticated. The helpers are not granted to them either.

CREATE TABLE IF NOT EXISTS public.coin_grant_state (
  user_id        UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  daily_streak   INTEGER NOT NULL DEFAULT 0,
  daily_shields  SMALLINT NOT NULL DEFAULT 0,
  last_daily_on  DATE,
  last_battle_on DATE,
  CONSTRAINT coin_grant_state_streak CHECK (daily_streak >= 0 AND daily_streak <= 10000),
  CONSTRAINT coin_grant_state_shields CHECK (daily_shields >= 0 AND daily_shields <= 1)
);

CREATE TABLE IF NOT EXISTS public.timed_coin_grants (
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  period     TEXT NOT NULL,
  coins      INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, kind, period),
  CONSTRAINT timed_coin_grants_kind CHECK (kind IN ('daily', 'morning', 'night', 'fight')),
  CONSTRAINT timed_coin_grants_coins CHECK (coins >= 0 AND coins <= 2000),
  CONSTRAINT timed_coin_grants_period CHECK (char_length(period) BETWEEN 1 AND 80)
);

CREATE TABLE IF NOT EXISTS public.coin_doubler_spans (
  user_id   UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  nonce     TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, nonce),
  CONSTRAINT coin_doubler_spans_nonce CHECK (char_length(nonce) BETWEEN 4 AND 80),
  CONSTRAINT coin_doubler_spans_window CHECK (
    ends_at > starts_at AND ends_at <= starts_at + INTERVAL '24 hours'
  )
);

CREATE INDEX IF NOT EXISTS coin_doubler_spans_cover
  ON public.coin_doubler_spans (user_id, starts_at, ends_at);

ALTER TABLE public.coin_grant_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timed_coin_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coin_doubler_spans ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.coin_grant_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.timed_coin_grants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.coin_doubler_spans FROM PUBLIC, anon, authenticated;

-- The night that scales coins at p_at, or NULL when this hour pays 1x.
-- UTC, matching nothing on the device clock. A christmas-party season that
-- is open beats the weekly calendar, the way the client does. Happy hour
-- does not change coins, so it is not a period.
CREATE OR REPLACE FUNCTION public.coin_night_terms(p_at TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_dow  INTEGER;
  v_day  TEXT;
  v_num  INTEGER;
  v_den  INTEGER;
  v_key  TEXT;
BEGIN
  IF p_at IS NULL THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.card_seasons s
    WHERE s.theme = 'christmas-party'
      AND s.starts_at <= p_at
      AND p_at < s.ends_at
  ) THEN
    v_num := 3;
    v_den := 2;
    v_key := 'naughty_list';
  ELSE
    v_dow := EXTRACT(DOW FROM (p_at AT TIME ZONE 'utc'))::integer;
    IF v_dow = 6 THEN
      v_num := 3; v_den := 2; v_key := 'stag_do';
    ELSIF v_dow = 4 THEN
      v_num := 2; v_den := 1; v_key := 'ladies_night';
    ELSIF v_dow = 2 THEN
      v_num := 3; v_den := 2; v_key := 'last_orders';
    ELSE
      RETURN NULL;
    END IF;
  END IF;

  v_day := pg_catalog.to_char((p_at AT TIME ZONE 'utc')::date, 'YYYY-MM-DD');
  RETURN pg_catalog.jsonb_build_object(
    'num', v_num,
    'den', v_den,
    'period', v_key || '|' || v_day
  );
END;
$$;

-- A fight this account actually synced or verified. The client cannot pass
-- the day. Called only from the functions below.
CREATE OR REPLACE FUNCTION public.note_coin_battle_day(p_uid UUID)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_today DATE := (pg_catalog.now() AT TIME ZONE 'utc')::date;
BEGIN
  IF p_uid IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.coin_grant_state (user_id)
  VALUES (p_uid)
  ON CONFLICT (user_id) DO NOTHING;
  UPDATE public.coin_grant_state
     SET last_battle_on = v_today
   WHERE user_id = p_uid
     AND (last_battle_on IS NULL OR last_battle_on < v_today);
END;
$$;

CREATE OR REPLACE FUNCTION public.coin_doubler_covers(p_uid UUID, p_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.coin_doubler_spans s
    WHERE s.user_id = p_uid
      AND s.starts_at <= p_at
      AND s.ends_at > p_at
  );
$$;

CREATE OR REPLACE FUNCTION public.coin_grant_purse(p_uid UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.sum(g.coins), 0)::integer
  FROM public.timed_coin_grants g
  WHERE g.user_id = p_uid
    AND g.kind IN ('daily', 'morning');
$$;

-- Authenticated wrapper. No arguments, so a caller cannot name a player.
CREATE OR REPLACE FUNCTION public.my_coin_grant_purse()
RETURNS INTEGER
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN NULL
    ELSE public.coin_grant_purse(auth.uid())
  END;
$$;

CREATE OR REPLACE FUNCTION public.extend_coin_doubler(p_nonce TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_row   public.coin_doubler_spans%ROWTYPE;
  v_end   TIMESTAMPTZ;
  v_start TIMESTAMPTZ;
  v_stop  TIMESTAMPTZ;
  v_gems  INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_nonce IS NULL OR char_length(p_nonce) < 4 OR char_length(p_nonce) > 80 THEN
    RAISE EXCEPTION 'bad nonce' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doubler:' || v_uid::text),
    pg_catalog.hashtext(p_nonce)
  );

  SELECT * INTO v_row
  FROM public.coin_doubler_spans
  WHERE user_id = v_uid AND nonce = p_nonce;
  IF FOUND THEN
    SELECT gems INTO v_gems FROM public.user_gems WHERE user_id = v_uid;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'charged', 0,
      'balance', COALESCE(v_gems, 0),
      'starts_at', v_row.starts_at, 'ends_at', v_row.ends_at
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'coin_grant', 10, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT max(ends_at) INTO v_end
  FROM public.coin_doubler_spans
  WHERE user_id = v_uid;

  IF v_end IS NOT NULL AND v_end > pg_catalog.now() + INTERVAL '30 days' THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'cap');
  END IF;

  UPDATE public.user_gems
     SET gems = gems - 25,
         updated_at = pg_catalog.now()
   WHERE user_id = v_uid
     AND gems >= 25
  RETURNING gems INTO v_gems;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'gems');
  END IF;

  v_start := GREATEST(pg_catalog.now(), COALESCE(v_end, pg_catalog.now()));
  v_stop := v_start + INTERVAL '24 hours';

  INSERT INTO public.coin_doubler_spans (user_id, nonce, starts_at, ends_at)
  VALUES (v_uid, p_nonce, v_start, v_stop);

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'charged', 25, 'balance', v_gems,
    'starts_at', v_start, 'ends_at', v_stop
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_daily_bonus()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_state   public.coin_grant_state%ROWTYPE;
  v_today   DATE;
  v_gap     INTEGER;
  v_streak  INTEGER;
  v_shields SMALLINT;
  v_day     INTEGER;
  v_base    INTEGER;
  v_steps   INTEGER;
  v_coins   INTEGER;
  v_period  TEXT;
  v_hit     TEXT;
  v_purse   INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  INSERT INTO public.coin_grant_state (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_state FROM public.coin_grant_state WHERE user_id = v_uid FOR UPDATE;

  v_today := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  v_period := pg_catalog.to_char(v_today, 'YYYY-MM-DD');
  v_purse := public.coin_grant_purse(v_uid);

  IF v_state.last_daily_on IS NOT NULL AND v_state.last_daily_on >= v_today THEN
    SELECT coins INTO v_coins
    FROM public.timed_coin_grants
    WHERE user_id = v_uid AND kind = 'daily' AND period = v_period;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'kind', 'daily', 'due', true,
      'period', v_period, 'coins', COALESCE(v_coins, 0),
      'purse', v_purse, 'streak', v_state.daily_streak
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'coin_grant', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  IF v_state.last_daily_on IS NULL THEN
    v_gap := NULL;
  ELSE
    v_gap := v_today - v_state.last_daily_on;
  END IF;

  v_shields := v_state.daily_shields;
  IF v_gap IS NULL THEN
    v_streak := 1;
  ELSIF v_gap = 1 THEN
    v_streak := v_state.daily_streak + 1;
  ELSIF v_gap = 2 AND v_shields > 0 THEN
    v_streak := v_state.daily_streak + 1;
    v_shields := v_shields - 1;
  ELSE
    v_streak := 1;
  END IF;
  v_streak := LEAST(10000, GREATEST(1, v_streak));
  IF v_streak % 7 = 0 THEN
    v_shields := 1;
  END IF;

  v_day := ((v_streak - 1) % 7) + 1;
  v_base := CASE v_day
    WHEN 1 THEN 50
    WHEN 2 THEN 75
    WHEN 3 THEN 100
    WHEN 4 THEN 100
    WHEN 5 THEN 150
    WHEN 6 THEN 200
    ELSE 300
  END;
  v_steps := LEAST(4, (v_streak - 1) / 7);
  v_coins := v_base + (v_base * v_steps * 25) / 100;
  IF v_gap IS NOT NULL AND v_gap >= 3 THEN
    v_coins := v_coins + LEAST(14, v_gap) * 40;
  END IF;
  v_coins := LEAST(2000, GREATEST(v_coins, 0));

  INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
  VALUES (v_uid, 'daily', v_period, v_coins)
  ON CONFLICT (user_id, kind, period) DO NOTHING
  RETURNING period INTO v_hit;

  IF v_hit IS NULL THEN
    SELECT coins INTO v_coins
    FROM public.timed_coin_grants
    WHERE user_id = v_uid AND kind = 'daily' AND period = v_period;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'kind', 'daily', 'due', true,
      'period', v_period, 'coins', COALESCE(v_coins, 0),
      'purse', public.coin_grant_purse(v_uid), 'streak', v_state.daily_streak
    );
  END IF;

  UPDATE public.coin_grant_state
     SET daily_streak = v_streak,
         daily_shields = v_shields,
         last_daily_on = v_today
   WHERE user_id = v_uid;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'kind', 'daily', 'due', true,
    'period', v_period, 'coins', v_coins,
    'purse', public.coin_grant_purse(v_uid), 'streak', v_streak
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_morning_bonus()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_state  public.coin_grant_state%ROWTYPE;
  v_today  DATE;
  v_period TEXT;
  v_hit    TEXT;
  v_coins  INTEGER := 40;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  INSERT INTO public.coin_grant_state (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_state FROM public.coin_grant_state WHERE user_id = v_uid FOR UPDATE;

  v_today := (pg_catalog.now() AT TIME ZONE 'utc')::date;
  v_period := pg_catalog.to_char(v_today, 'YYYY-MM-DD');

  IF v_state.last_battle_on IS DISTINCT FROM (v_today - 1) THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'due', false, 'kind', 'morning', 'replay', false,
      'period', v_period, 'coins', 0, 'purse', public.coin_grant_purse(v_uid)
    );
  END IF;

  SELECT coins INTO v_coins
  FROM public.timed_coin_grants
  WHERE user_id = v_uid AND kind = 'morning' AND period = v_period;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'due', true, 'replay', true, 'kind', 'morning',
      'period', v_period, 'coins', v_coins, 'purse', public.coin_grant_purse(v_uid)
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'coin_grant', 12, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  v_coins := 40;
  INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
  VALUES (v_uid, 'morning', v_period, v_coins)
  ON CONFLICT (user_id, kind, period) DO NOTHING
  RETURNING period INTO v_hit;

  IF v_hit IS NULL THEN
    SELECT coins INTO v_coins
    FROM public.timed_coin_grants
    WHERE user_id = v_uid AND kind = 'morning' AND period = v_period;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'due', true, 'replay', true, 'kind', 'morning',
      'period', v_period, 'coins', COALESCE(v_coins, 0),
      'purse', public.coin_grant_purse(v_uid)
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'due', true, 'replay', false, 'kind', 'morning',
    'period', v_period, 'coins', v_coins, 'purse', public.coin_grant_purse(v_uid)
  );
END;
$$;

-- Extra coins on a fight the replay already paid. The base is the ticket's
-- coins. A client amount is not a parameter. Ladder tickets are not house
-- fights and are not paid here.
CREATE OR REPLACE FUNCTION public.claim_verified_fight_bonus(p_ticket UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_ticket public.reward_tickets%ROWTYPE;
  v_base   INTEGER;
  v_pay    INTEGER;
  v_extra  INTEGER;
  v_night  JSONB;
  v_num    INTEGER;
  v_den    INTEGER;
  v_hit    TEXT;
  v_stored INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF p_ticket IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;

  SELECT coins INTO v_stored
  FROM public.timed_coin_grants
  WHERE user_id = v_uid AND kind = 'fight' AND period = p_ticket::text;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'coins', v_stored, 'kind', 'fight'
    );
  END IF;

  IF NOT public.consume_rate_limit(v_uid, 'coin_grant', 20, 60) THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  END IF;

  SELECT * INTO v_ticket
  FROM public.reward_tickets
  WHERE id = p_ticket AND user_id = v_uid
  FOR UPDATE;
  IF NOT FOUND
     OR v_ticket.proof_hash IS NULL
     OR v_ticket.coins IS NULL
     OR v_ticket.redeemed_at IS NULL
     OR (v_ticket.kind IS DISTINCT FROM 'house' AND v_ticket.kind IS DISTINCT FROM 'practice') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unverified');
  END IF;

  -- Re-check after the lock. A concurrent claim may have inserted.
  SELECT coins INTO v_stored
  FROM public.timed_coin_grants
  WHERE user_id = v_uid AND kind = 'fight' AND period = p_ticket::text;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'coins', v_stored, 'kind', 'fight'
    );
  END IF;

  v_base := LEAST(GREATEST(v_ticket.coins, 0), 1000);
  v_pay := v_base;
  IF public.coin_doubler_covers(v_uid, v_ticket.redeemed_at) THEN
    v_pay := LEAST(v_pay * 2, 1000);
  END IF;

  v_night := public.coin_night_terms(v_ticket.redeemed_at);
  IF v_night IS NOT NULL THEN
    v_num := (v_night->>'num')::integer;
    v_den := (v_night->>'den')::integer;
    IF v_den > 0 AND v_num IN (2, 3) AND v_den IN (1, 2) THEN
      INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
      VALUES (
        v_uid, 'night', v_night->>'period',
        LEAST(2000, GREATEST(0, LEAST((v_pay * v_num) / v_den, 1000) - v_pay))
      )
      ON CONFLICT (user_id, kind, period) DO NOTHING
      RETURNING period INTO v_hit;
      IF v_hit IS NOT NULL THEN
        v_pay := LEAST((v_pay * v_num) / v_den, 1000);
      END IF;
    END IF;
  END IF;

  v_extra := GREATEST(0, v_pay - v_base);
  v_extra := LEAST(2000, v_extra);

  INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
  VALUES (v_uid, 'fight', p_ticket::text, v_extra)
  ON CONFLICT (user_id, kind, period) DO NOTHING
  RETURNING period INTO v_hit;

  IF v_hit IS NULL THEN
    SELECT coins INTO v_stored
    FROM public.timed_coin_grants
    WHERE user_id = v_uid AND kind = 'fight' AND period = p_ticket::text;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'replay', true, 'coins', COALESCE(v_stored, 0), 'kind', 'fight'
    );
  END IF;

  IF v_extra > 0 THEN
    INSERT INTO public.players (user_id) VALUES (v_uid) ON CONFLICT (user_id) DO NOTHING;
    UPDATE public.players
       SET coins = coins + v_extra
     WHERE user_id = v_uid;
  END IF;

  PERFORM public.note_coin_battle_day(v_uid);

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'replay', false, 'coins', v_extra, 'kind', 'fight'
  );
END;
$$;

-- Same signature the cached client calls. p_coins_earned is not a grant.
-- A locked deal returns before the coin write, as it did before this file.
CREATE OR REPLACE FUNCTION public.sync_battle_result(
  p_won BOOLEAN,
  p_damage_dealt INTEGER DEFAULT 0,
  p_healing_done INTEGER DEFAULT 0,
  p_coins_earned INTEGER DEFAULT 0
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid            UUID := auth.uid();
  v_current_streak INTEGER;
  v_best_streak    INTEGER;
  v_coins          INTEGER;
  v_damage         INTEGER;
  v_healing        INTEGER;
  v_night          JSONB;
  v_num            INTEGER;
  v_den            INTEGER;
  v_hit            TEXT;
  v_scaled         INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  IF NOT public.check_rate_limit('battle_result') THEN
    RETURN;
  END IF;

  PERFORM public.note_coin_battle_day(v_uid);

  -- A locked deal on the latest ticket is the fight in hand. Paying it here
  -- as well as in apply_verified_house_reward credits the win twice.
  -- The doubler and the night extra for that fight are claim_verified_fight_bonus.
  IF EXISTS (
    SELECT 1 FROM public.reward_tickets t
    WHERE t.user_id = v_uid
      AND t.created_at = (
        SELECT max(created_at) FROM public.reward_tickets WHERE user_id = v_uid
      )
      AND t.deal IS NOT NULL
      AND (t.deal ? 'opponent_ids')
  ) THEN
    RETURN;
  END IF;

  -- Forged amounts are discarded. The client coin argument is not read.
  v_damage  := LEAST(GREATEST(COALESCE(p_damage_dealt, 0), 0), 10000);
  v_healing := LEAST(GREATEST(COALESCE(p_healing_done, 0), 0), 10000);

  SELECT current_win_streak, best_win_streak
  INTO v_current_streak, v_best_streak
  FROM public.players WHERE user_id = v_uid;

  IF p_won THEN
    v_current_streak := COALESCE(v_current_streak, 0) + 1;
    v_best_streak := GREATEST(COALESCE(v_best_streak, 0), v_current_streak);
    v_coins := LEAST(25 + 5 * v_current_streak, 1000);
  ELSE
    v_current_streak := 0;
    v_coins := 5;
  END IF;

  IF public.coin_doubler_covers(v_uid, pg_catalog.now()) THEN
    v_coins := LEAST(v_coins * 2, 1000);
  END IF;

  v_night := public.coin_night_terms(pg_catalog.now());
  IF v_night IS NOT NULL THEN
    v_num := (v_night->>'num')::integer;
    v_den := (v_night->>'den')::integer;
    IF v_den > 0 AND v_num IN (2, 3) AND v_den IN (1, 2) THEN
      v_scaled := LEAST((v_coins * v_num) / v_den, 1000);
      INSERT INTO public.timed_coin_grants (user_id, kind, period, coins)
      VALUES (v_uid, 'night', v_night->>'period', LEAST(2000, GREATEST(0, v_scaled - v_coins)))
      ON CONFLICT (user_id, kind, period) DO NOTHING
      RETURNING period INTO v_hit;
      IF v_hit IS NOT NULL THEN
        v_coins := v_scaled;
      END IF;
    END IF;
  END IF;

  -- The fourth argument stays in the signature so a cached client still matches.
  -- It is not read. v_coins above is the whole grant.

  UPDATE public.players SET
    total_wins = total_wins + (CASE WHEN p_won THEN 1 ELSE 0 END),
    total_losses = total_losses + (CASE WHEN p_won THEN 0 ELSE 1 END),
    total_battles = total_battles + 1,
    wins = COALESCE(wins, 0) + (CASE WHEN p_won THEN 1 ELSE 0 END),
    losses = COALESCE(losses, 0) + (CASE WHEN p_won THEN 0 ELSE 1 END),
    current_win_streak = v_current_streak,
    best_win_streak = v_best_streak,
    total_damage_dealt = total_damage_dealt + v_damage,
    total_healing_done = total_healing_done + v_healing,
    coins = coins + v_coins
  WHERE user_id = v_uid;
END;
$$;

ALTER FUNCTION public.coin_night_terms(TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.note_coin_battle_day(UUID) OWNER TO postgres;
ALTER FUNCTION public.coin_doubler_covers(UUID, TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION public.coin_grant_purse(UUID) OWNER TO postgres;
ALTER FUNCTION public.my_coin_grant_purse() OWNER TO postgres;
ALTER FUNCTION public.extend_coin_doubler(TEXT) OWNER TO postgres;
ALTER FUNCTION public.claim_daily_bonus() OWNER TO postgres;
ALTER FUNCTION public.claim_morning_bonus() OWNER TO postgres;
ALTER FUNCTION public.claim_verified_fight_bonus(UUID) OWNER TO postgres;
ALTER FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.coin_night_terms(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.note_coin_battle_day(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coin_doubler_covers(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.coin_grant_purse(UUID) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.my_coin_grant_purse() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_coin_grant_purse() TO authenticated;

REVOKE ALL ON FUNCTION public.extend_coin_doubler(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.extend_coin_doubler(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.claim_daily_bonus() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_daily_bonus() TO authenticated;

REVOKE ALL ON FUNCTION public.claim_morning_bonus() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_morning_bonus() TO authenticated;

REVOKE ALL ON FUNCTION public.claim_verified_fight_bonus(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_verified_fight_bonus(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_battle_result(BOOLEAN, INTEGER, INTEGER, INTEGER) TO authenticated;
