-- The reserved-name rule, in two more places a player types a name that other
-- players read: a gang's name and a deck's label.
--
-- 20261212150100_clean_names.sql taught the server which names pass for the
-- house (social_name_reserved: House, Chuck, Management, Support, Admin, Staff,
-- Moderator, Bouncer, with or without "the", through look-alike digits and
-- punctuation) and put it in front of the two functions that set a game name,
-- set_player_username and upsert_player_profile. Two more functions take a name
-- from a player and print it to everyone else, and neither asked:
--
--   * create_gang(name, tag): a gang called "The House" sat on the gang board
--     every signed-in player reads.
--   * publish_ghost(deck, label): a deck labelled "Admin" meets its rivals.
--
-- create_gang refuses a reserved name the way it refuses a bad one: after the
-- name's own character check, with 'That name is spoken for' (the sentence
-- set_player_username already uses) and the same SQLSTATE as the guards beside
-- it, 22023, so the client shows the server's sentence as it shows theirs. The
-- tag is not asked: it is three or four letters, and nothing on the list is
-- that short.
--
-- publish_ghost has never refused a label, it repairs one (a label the
-- server cannot print becomes 'Saved deck'), so a reserved label gets the same
-- repair. No new error path: a publish a player could make yesterday is still
-- a publish.
--
-- Nothing stored is touched. A gang already called "Support" keeps its name and
-- a ghost already labelled "Admin" keeps its label: this closes the door, it
-- does not evict anyone, as for a game name.
--
-- Each function is its last definition (create_gang in
-- 20261107140000_social_room.sql, publish_ghost in
-- 20261107130000_social_ladder.sql) with one added condition, and the grants
-- those files gave it. CREATE OR REPLACE only, so a populated database is not
-- scanned or rewritten, and a second run changes nothing.
--
-- Not covered, on purpose and for now: the name a Pub Brawl seat is opened
-- under. pvp-queue and pvp-invite take it from the request and pass it through
-- safeName (src/lib/social/ladder.js: characters and length only) into
-- pvp_enqueue, pvp_invite_create and pvp_open_direct, which store it as the
-- seat's display name and in the match state, so a reserved name can still be
-- put there by a hand-made request, or by the shipped client when it sends a
-- game name that never reached set_player_username (a rename made offline stays
-- on the device). Closing it means redefining those three functions from the
-- bodies 20261212120400 left (the locks, the spent invite) and re-checking what
-- a stored replay's hash covers, so it is its own change, not a line in this one.

CREATE OR REPLACE FUNCTION public.create_gang(p_name TEXT, p_tag TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_name TEXT := pg_catalog.btrim(COALESCE(p_name, ''::text));
  v_tag  TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_tag, ''::text)));
  v_id   UUID;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  IF pg_catalog.char_length(v_name) < 3 OR pg_catalog.char_length(v_name) > 20
     OR v_name !~ '^[A-Za-z0-9 _.!?-]+$' THEN
    RAISE EXCEPTION 'Gang name must be 3 to 20 ordinary characters' USING ERRCODE = '22023';
  END IF;
  -- Not a uniqueness rule (the tag is that): only the names that would pass for
  -- the house, Chuck or the door. See 20261212150100_clean_names.sql.
  IF public.social_name_reserved(v_name) THEN
    RAISE EXCEPTION 'That name is spoken for' USING ERRCODE = '22023';
  END IF;
  IF v_tag !~ '^[A-Z]{3,4}$' THEN
    RAISE EXCEPTION 'Gang tag must be 3 or 4 letters' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.gang_members WHERE user_id = v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'in');
  END IF;
  IF NOT public.social_rate_limit('social_gang') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  BEGIN
    INSERT INTO public.gangs (name, tag, founder) VALUES (v_name, v_tag, v_uid) RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'taken');
  END;
  INSERT INTO public.gang_members (user_id, gang_id) VALUES (v_uid, v_id);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'tag', v_tag, 'name', v_name);
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_ghost(p_deck INTEGER[], p_label TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_label TEXT := pg_catalog.btrim(COALESCE(p_label, ''::text));
  v_code  TEXT;
  v_try   INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;

  IF p_deck IS NULL OR pg_catalog.cardinality(p_deck) <> 10 THEN
    RAISE EXCEPTION 'Deck must be 10 cards' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_deck) AS d(card_id)
    WHERE d.card_id IS NULL OR d.card_id < 1 OR d.card_id > 200
  ) THEN
    RAISE EXCEPTION 'Deck must be 10 real cards' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_deck) AS d(card_id)
    GROUP BY d.card_id
    HAVING pg_catalog.count(*) > 2
  ) THEN
    RAISE EXCEPTION 'Two copies of a card is the house limit' USING ERRCODE = '22023';
  END IF;

  IF NOT public.social_rate_limit('social_publish') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;

  -- A label that cannot be printed, or that passes for the house, is repaired
  -- rather than refused: the deck still goes on the bar.
  IF pg_catalog.char_length(v_label) < 2
     OR pg_catalog.char_length(v_label) > 24
     OR v_label !~ '^[A-Za-z0-9 _.!?-]+$'
     OR public.social_name_reserved(v_label) THEN
    v_label := 'Saved deck';
  END IF;

  PERFORM public.ladder_touch(v_uid);

  SELECT code INTO v_code FROM public.ghost_decks WHERE user_id = v_uid FOR UPDATE;
  IF v_code IS NOT NULL THEN
    UPDATE public.ghost_decks
    SET deck = p_deck, label = v_label, updated_at = pg_catalog.now()
    WHERE user_id = v_uid;
  ELSE
    WHILE v_try < 5 AND v_code IS NULL LOOP
      v_try := v_try + 1;
      v_code := pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 10);
      BEGIN
        INSERT INTO public.ghost_decks (user_id, code, deck, label)
        VALUES (v_uid, v_code, p_deck, v_label);
      EXCEPTION WHEN unique_violation THEN
        -- The code collided, or a concurrent publish won the user_id.
        UPDATE public.ghost_decks
        SET deck = p_deck, label = v_label, updated_at = pg_catalog.now()
        WHERE user_id = v_uid
        RETURNING code INTO v_code;
      END;
    END LOOP;
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'Could not publish that deck' USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'code', v_code, 'label', v_label);
END;
$$;

REVOKE ALL ON FUNCTION public.create_gang(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_gang(TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.publish_ghost(INTEGER[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_ghost(INTEGER[], TEXT) TO authenticated;
