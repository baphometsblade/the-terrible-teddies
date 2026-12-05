-- Tonight's door during The Naughty List. One row per account per Brisbane
-- calendar day. The date and the coin amount are computed here from
-- pg_catalog.now() and the card_seasons row. The client cannot name a day
-- or an amount. Missed nights are not back-filled.
--
-- The coins still live in the save. The client credits only the rise in the
-- purse this function returns, the same high-water mark purchased gems use,
-- so a lost response credits once on the next read and a second device does
-- not credit the same door twice.
--
-- Idempotent. Apply after merge with `supabase db push`. No edge function.

CREATE TABLE IF NOT EXISTS public.party_doors (
  user_id    UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  season_id  TEXT NOT NULL,
  door_date  DATE NOT NULL,
  coins      INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, season_id, door_date),
  CONSTRAINT party_doors_season CHECK (season_id = 'naughty-list'),
  CONSTRAINT party_doors_coins CHECK (coins = 40)
);

ALTER TABLE public.party_doors ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.party_doors FROM PUBLIC, anon, authenticated;

-- Shared read. Revoked from clients: they call the two functions below,
-- which take no arguments. p_fresh is only the claim's own "this insert
-- landed" bit and never a reason to pay coins.
CREATE OR REPLACE FUNCTION public.party_door_payload(p_fresh BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_start  DATE;
  v_end    DATE;
  v_today  DATE;
  v_coins  INTEGER := 40;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'signed_out');
  END IF;

  SELECT
    (s.starts_at AT TIME ZONE 'Australia/Brisbane')::date,
    (s.ends_at AT TIME ZONE 'Australia/Brisbane')::date
  INTO v_start, v_end
  FROM public.card_seasons s
  WHERE s.id = 'naughty-list';

  v_today := (pg_catalog.now() AT TIME ZONE 'Australia/Brisbane')::date;

  IF v_start IS NULL OR v_today < v_start OR v_today >= v_end THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'open', false);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'open', true,
    'season_id', 'naughty-list',
    'door_date', pg_catalog.to_char(v_today, 'YYYY-MM-DD'),
    'night', (v_today - v_start) + 1,
    'nights', (v_end - v_start),
    'coins', v_coins,
    'fresh', COALESCE(p_fresh, false),
    'purse', (
      SELECT COALESCE(pg_catalog.sum(d.coins), 0)::integer
      FROM public.party_doors d
      WHERE d.user_id = v_uid AND d.season_id = 'naughty-list'
    ),
    'opened', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_char(d.door_date, 'YYYY-MM-DD') ORDER BY d.door_date)
      FROM public.party_doors d
      WHERE d.user_id = v_uid AND d.season_id = 'naughty-list'
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.party_door_view()
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.party_door_payload(false);
$$;

CREATE OR REPLACE FUNCTION public.claim_party_door()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_window_start TIMESTAMPTZ;
  v_count        INTEGER;
  v_cutoff       TIMESTAMPTZ;
  v_max          INTEGER := 8;
  v_window       INTEGER := 60;
  v_today        DATE;
  v_open         BOOLEAN;
  v_hit          DATE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'signed_out');
  END IF;

  v_today := (pg_catalog.now() AT TIME ZONE 'Australia/Brisbane')::date;
  SELECT EXISTS (
    SELECT 1 FROM public.card_seasons s
    WHERE s.id = 'naughty-list'
      AND v_today >= (s.starts_at AT TIME ZONE 'Australia/Brisbane')::date
      AND v_today < (s.ends_at AT TIME ZONE 'Australia/Brisbane')::date
  ) INTO v_open;

  IF NOT v_open THEN
    RETURN public.party_door_payload(false);
  END IF;

  -- Eight claims a minute. The action name is fixed here.
  v_cutoff := pg_catalog.now() - (v_window || ' seconds')::INTERVAL;

  SELECT window_start, request_count INTO v_window_start, v_count
  FROM public.rate_limits
  WHERE user_id = v_uid AND action_type = 'party_door'
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.rate_limits (user_id, action_type, window_start, request_count)
    VALUES (v_uid, 'party_door', pg_catalog.now(), 1)
    ON CONFLICT (user_id, action_type) DO UPDATE
      SET request_count = public.rate_limits.request_count + 1;
  ELSIF v_window_start < v_cutoff THEN
    UPDATE public.rate_limits
    SET window_start = pg_catalog.now(), request_count = 1
    WHERE user_id = v_uid AND action_type = 'party_door';
  ELSIF v_count >= v_max THEN
    RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429';
  ELSE
    UPDATE public.rate_limits
    SET request_count = request_count + 1
    WHERE user_id = v_uid AND action_type = 'party_door';
  END IF;

  INSERT INTO public.party_doors (user_id, season_id, door_date, coins)
  VALUES (v_uid, 'naughty-list', v_today, 40)
  ON CONFLICT (user_id, season_id, door_date) DO NOTHING
  RETURNING door_date INTO v_hit;

  RETURN public.party_door_payload(v_hit IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.party_door_payload(BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.party_door_view() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.claim_party_door() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.party_door_view() TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_party_door() TO authenticated;

-- Brisbane midnight is the door, not UTC midnight. Fixed timestamps, so the
-- check does not depend on the clock the migration happens to run at.
DO $$
BEGIN
  IF (timestamptz '2026-12-04 13:59:00+00' AT TIME ZONE 'Australia/Brisbane')::date
     IS DISTINCT FROM date '2026-12-04' THEN
    RAISE EXCEPTION 'a Brisbane night rolled early';
  END IF;
  IF (timestamptz '2026-12-04 14:00:00+00' AT TIME ZONE 'Australia/Brisbane')::date
     IS DISTINCT FROM date '2026-12-05' THEN
    RAISE EXCEPTION 'Brisbane midnight is not the door';
  END IF;
END $$;
