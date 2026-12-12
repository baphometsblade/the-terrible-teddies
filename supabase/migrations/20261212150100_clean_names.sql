-- Names other players read: what a linked login may carry in, and what a game
-- name may not pass itself off as.
--
-- DBAUTHZ-NAME-1, two halves.
--
-- 1. social_clean_name cleans the display name a Discord or X login brings
--    (sync_links stores it, and friend, search and suggestion rows print it).
--    It stripped ASCII controls and angle brackets only, so a right-to-left
--    override (U+202E) turned a name around on the reader's screen, zero-width
--    characters made one look blank or like another, and a name of nothing
--    but those stayed "empty" instead of falling back to 'Linked'. The set it
--    now removes is the format and bidirectional controls: soft hyphen,
--    Arabic letter mark, Mongolian vowel separator, U+200B-U+200F (zero-width
--    space and joiners, the left-to-right and right-to-left marks),
--    U+2028-U+202E (line and paragraph separators, the embeddings and
--    overrides), U+2060-U+206F (word joiner, invisible operators, the
--    isolates), the interlinear annotation marks and the byte order mark.
--    Zero-width joiners go with the rest: a joined emoji sequence falls apart
--    into its parts and a Persian word loses a joiner, a cosmetic cost for a
--    name that is only ever shown, never compared.
--
--    Characters that are invisible on their own but belong inside real names
--    (the no-break and typographic spaces, variation selectors, the tag
--    characters emoji flags use, Hangul and Braille fillers) are kept inside
--    a name and only refused when nothing else is left, so a name made of
--    nothing visible still becomes 'Linked'.
--
-- 2. Reserved names. A game name is not unique, and cannot be: every new
--    account is the local default "Fresh Meat" before it picks one, so a
--    uniqueness rule would refuse the first sign-in. What can be refused is a
--    name that passes for the house itself. social_name_reserved folds case,
--    drops everything that is not a letter, reads the common look-alike
--    digits as the letters they stand for (and also the name with the digits
--    simply dropped, so "Support5" is not rescued by a 5 that is an S) and
--    compares what is left with a short list, with or without a leading
--    "the". set_player_username refuses with a plain message;
--    upsert_player_profile, which has always repaired a name rather than
--    refuse one, falls back to the generated name. Names already stored are
--    not touched: this closes the door, it does not evict anyone.

CREATE OR REPLACE FUNCTION public.social_clean_name(p_name TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN cleaned.name = ''
      OR pg_catalog.regexp_replace(
           cleaned.name,
           '[[:space:]\u00A0\u034F\u115F\u1160\u1680\u2000-\u200A\u202F\u205F\u2800\u3000\u3164\uFFA0\uFE00-\uFE0F\U000E0000-\U000E007F]',
           '',
           'g'
         ) = ''
    THEN 'Linked'
    ELSE cleaned.name
  END
  FROM (
    SELECT pg_catalog.btrim(
      pg_catalog.left(
        pg_catalog.regexp_replace(
          COALESCE(p_name, ''),
          '[[:cntrl:]<>\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]',
          '',
          'g'
        ),
        32
      )
    ) AS name
  ) cleaned;
$$;

REVOKE ALL ON FUNCTION public.social_clean_name(TEXT) FROM PUBLIC, anon, authenticated;

-- What is already stored went through the old, laxer rule.
UPDATE public.linked_identities
SET display_name = public.social_clean_name(display_name)
WHERE display_name IS DISTINCT FROM public.social_clean_name(display_name);

CREATE OR REPLACE FUNCTION public.social_name_reserved(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT s.plain ~ w.names OR s.leet ~ w.names
  FROM (
    SELECT '^(the)?(house|chuck|management|support|admin|administrator|staff|moderator|bouncer|bouncerbruno)$'::text AS names
  ) w,
  LATERAL (
    SELECT
      pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(p_name, '')), '[^a-z]', '', 'g') AS plain,
      pg_catalog.regexp_replace(
        pg_catalog.translate(pg_catalog.lower(COALESCE(p_name, '')), '013457', 'oieast'),
        '[^a-z]', '', 'g'
      ) AS leet
  ) s;
$$;

REVOKE ALL ON FUNCTION public.social_name_reserved(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.upsert_player_profile(p_username TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_name TEXT := pg_catalog.btrim(COALESCE(p_username, ''::text));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in';
  END IF;

  -- Same rules set_player_username enforces; anything failing them falls back
  -- to the generated name instead of being stored verbatim.
  IF pg_catalog.char_length(v_name) < 2
     OR pg_catalog.char_length(v_name) > 20
     OR v_name !~ '^[A-Za-z0-9 _.!?-]+$'
     OR public.social_name_reserved(v_name) THEN
    v_name := 'Player_' || pg_catalog.left(v_uid::text, 8);
  END IF;

  INSERT INTO public.players (user_id, username)
  VALUES (v_uid, v_name)
  ON CONFLICT (user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_player_username(p_username TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_name TEXT := pg_catalog.btrim(COALESCE(p_username, ''::text));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: must be signed in to set a username';
  END IF;

  -- 2-20 chars, letters/digits/space and a small punctuation set. Rejects
  -- control chars and angle brackets so a hostile name cannot carry markup
  -- into another player's leaderboard row.
  IF pg_catalog.length(v_name) < 2 OR pg_catalog.length(v_name) > 20 THEN
    RAISE EXCEPTION 'Username must be 2 to 20 characters';
  END IF;
  IF v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    RAISE EXCEPTION 'Username contains disallowed characters';
  END IF;
  -- Not a uniqueness rule (see the head of this file): only the names that
  -- would pass for the house, Chuck or the door.
  IF public.social_name_reserved(v_name) THEN
    RAISE EXCEPTION 'That name is spoken for';
  END IF;

  INSERT INTO public.players (user_id, username)
  VALUES (v_uid, v_name)
  ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username;

  RETURN v_name;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_player_profile(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_player_profile(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.set_player_username(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_player_username(TEXT) TO authenticated;
