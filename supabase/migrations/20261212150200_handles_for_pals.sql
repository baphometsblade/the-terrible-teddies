-- Who can read a player's linked Discord and X handles.
--
-- DBAUTHZ-HANDLE-1. Linking a login was meant to let pals find each other,
-- but find_players answered every match with both handles, so a stranger who
-- searched a game name read the player's Discord and X names off the row, and
-- a two-letter search walked the directory. The leaderboard shows game names
-- to everyone; the handles are what ties that pseudonym to a person elsewhere.
-- The rule, now the same everywhere a row carries a handle:
--
--   * A pal sees both handles (list_friends, unchanged, only ever returned
--     them for friends).
--   * Anyone else sees a Discord handle only by typing all of it into the
--     search. The match is exact (case-folded), never a substring or a
--     prefix: with a partial match, the order of the answers is a
--     letter-by-letter oracle for the very name the masking hides.
--   * The X handle is not searchable and is shown to pals only.
--
-- Typing all of a handle has to be possible for every handle there is, so the
-- search takes up to 32 characters, the longest a Discord handle runs (it was
-- 24, which a prefix could get round and a whole handle cannot).
--
-- suggest_friends and list_friend_requests carried the Discord handle too, to
-- a stranger who shared a server and to the far side of a pending request.
-- The screen never printed it, but a rule that holds on the screen and not in
-- the data is no rule, so both stop returning it. list_friend_requests
-- loses a column, which CREATE OR REPLACE cannot do: it is dropped and made
-- again with its grants.

CREATE OR REPLACE FUNCTION public.find_players(p_query TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_raw  TEXT := pg_catalog.btrim(COALESCE(p_query, ''));
  v_esc  TEXT;
  v_rows JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF pg_catalog.char_length(v_raw) < 2 OR pg_catalog.char_length(v_raw) > 32 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing', 'rows', '[]'::jsonb);
  END IF;
  IF NOT public.social_rate_limit('social_search') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow', 'rows', '[]'::jsonb);
  END IF;

  v_esc := pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(v_raw, '\', '\\'), '%', '\%'), '_', '\_');

  SELECT COALESCE(pg_catalog.jsonb_agg(row_to_json(s)::jsonb ORDER BY s.rank, s.username), '[]'::jsonb)
    INTO v_rows
  FROM (
    SELECT
      p.user_id,
      public.ladder_display_name(p.user_id) AS username,
      CASE
        WHEN public.social_friends(v_uid, p.user_id)
          OR pg_catalog.lower(COALESCE(d.display_name, '')) = pg_catalog.lower(v_raw)
        THEN d.display_name
      END AS discord_name,
      CASE WHEN public.social_friends(v_uid, p.user_id) THEN x.display_name END AS x_name,
      CASE
        WHEN public.social_friends(v_uid, p.user_id) THEN 'friend'
        WHEN EXISTS (
          SELECT 1 FROM public.friend_requests r
          WHERE r.status = 'pending' AND r.from_user = v_uid AND r.to_user = p.user_id
        ) THEN 'pending_out'
        WHEN EXISTS (
          SELECT 1 FROM public.friend_requests r
          WHERE r.status = 'pending' AND r.from_user = p.user_id AND r.to_user = v_uid
        ) THEN 'pending_in'
        ELSE 'none'
      END AS relation,
      CASE
        WHEN pg_catalog.lower(public.ladder_display_name(p.user_id)) = pg_catalog.lower(v_raw) THEN 0
        WHEN pg_catalog.lower(public.ladder_display_name(p.user_id)) LIKE pg_catalog.lower(v_esc) || '%' ESCAPE '\' THEN 1
        WHEN pg_catalog.lower(COALESCE(d.display_name, '')) = pg_catalog.lower(v_raw) THEN 2
        ELSE 4
      END AS rank
    FROM public.players p
    LEFT JOIN public.linked_identities d
      ON d.user_id = p.user_id AND d.provider = 'discord'
    LEFT JOIN public.linked_identities x
      ON x.user_id = p.user_id AND x.provider = 'x'
    WHERE p.user_id <> v_uid
      AND NOT public.social_blocked(v_uid, p.user_id)
      AND (
        pg_catalog.lower(public.ladder_display_name(p.user_id)) LIKE '%' || pg_catalog.lower(v_esc) || '%' ESCAPE '\'
        OR pg_catalog.lower(COALESCE(d.display_name, '')) = pg_catalog.lower(v_raw)
      )
    ORDER BY 6, 2
    LIMIT 12
  ) s;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.find_players(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_players(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.suggest_friends()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_rows JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  -- The join to the Discord login stays as a filter (a suggestion is someone
  -- who linked Discord and shares a server); its handle is not returned.
  SELECT COALESCE(pg_catalog.jsonb_agg(row_to_json(s)::jsonb ORDER BY s.shared DESC, s.username), '[]'::jsonb)
    INTO v_rows
  FROM (
    SELECT
      p.user_id,
      public.ladder_display_name(p.user_id) AS username,
      pg_catalog.count(DISTINCT mine.guild_hash)::integer AS shared
    FROM public.discord_guilds mine
    JOIN public.discord_guilds theirs
      ON theirs.guild_hash = mine.guild_hash
     AND theirs.user_id <> mine.user_id
    JOIN public.players p ON p.user_id = theirs.user_id
    JOIN public.linked_identities d
      ON d.user_id = theirs.user_id AND d.provider = 'discord'
    WHERE mine.user_id = v_uid
      AND NOT public.social_blocked(v_uid, theirs.user_id)
      AND NOT public.social_friends(v_uid, theirs.user_id)
    GROUP BY p.user_id
    ORDER BY pg_catalog.count(DISTINCT mine.guild_hash) DESC, public.ladder_display_name(p.user_id)
    LIMIT 20
  ) s;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_friends() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_friends() TO authenticated;

DROP FUNCTION IF EXISTS public.list_friend_requests();

CREATE FUNCTION public.list_friend_requests()
RETURNS TABLE (
  id UUID,
  direction TEXT,
  user_id UUID,
  username TEXT,
  created_at TIMESTAMPTZ
)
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
  RETURN QUERY
  SELECT
    r.id,
    CASE WHEN r.to_user = v_uid THEN 'in' ELSE 'out' END,
    CASE WHEN r.to_user = v_uid THEN r.from_user ELSE r.to_user END,
    public.ladder_display_name(CASE WHEN r.to_user = v_uid THEN r.from_user ELSE r.to_user END),
    r.created_at
  FROM public.friend_requests r
  WHERE r.status = 'pending'
    AND (r.to_user = v_uid OR r.from_user = v_uid)
  ORDER BY r.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_friend_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_friend_requests() TO authenticated;

-- A capability flag, for a client that deploys before this file is applied.
-- The web client ships the moment it is merged; this migration reaches the
-- database whenever the owner applies it, and until then find_players is the
-- old one, which hands both handles to every stranger who searches. The
-- sentences the client prints about linked handles (anyone else finds your
-- Discord handle only by typing all of it; your X handle is for pals only) are
-- true only on a database that holds this row, so the client reads it
-- (src/lib/featureFlags.js) and says nothing until it is there. It is seeded in
-- the same transaction that changes the function, so the row never exists
-- without the rule it vouches for. Switching it off by hand hides the
-- sentences, and replaying this file does not switch it back on.
INSERT INTO public.feature_flags (key, enabled, description) VALUES
  ('handles_for_pals', TRUE, 'find_players keeps linked handles from strangers (20261212150200)')
ON CONFLICT (key) DO NOTHING;
