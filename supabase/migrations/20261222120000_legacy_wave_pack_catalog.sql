-- First legacy wave (lg-*). Rarities match src/data/legacyWave.js.
-- Ladder ids 201-225, so the ghost and live-match deck caps rise with them.
-- ON CONFLICT DO NOTHING so a catalog row already applied is left alone.

INSERT INTO public.pack_catalog (id, rarity) VALUES
  ('lg-cuddle', 'common'),
  ('lg-betrayal', 'uncommon'),
  ('lg-photo', 'common'),
  ('lg-butler', 'common'),
  ('lg-pillow', 'common'),
  ('lg-gossip', 'common'),
  ('lg-duke', 'uncommon'),
  ('lg-assassin', 'rare'),
  ('lg-bodyguard', 'rare'),
  ('lg-knight', 'rare'),
  ('lg-viscount', 'rare'),
  ('lg-baron', 'epic'),
  ('lg-consort', 'epic'),
  ('lg-veteran', 'epic'),
  ('lg-lord', 'legendary'),
  ('lg-wretch', 'uncommon'),
  ('lg-stiff', 'common'),
  ('lg-remark', 'uncommon'),
  ('lg-hush', 'rare'),
  ('lg-affair', 'rare'),
  ('lg-nap', 'common'),
  ('lg-blast', 'epic'),
  ('lg-seducer', 'rare'),
  ('lg-dominator', 'epic'),
  ('lg-honey', 'uncommon')
ON CONFLICT (id) DO NOTHING;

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
    WHERE d.card_id IS NULL OR d.card_id < 1 OR d.card_id > 225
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

  IF pg_catalog.char_length(v_label) < 2
     OR pg_catalog.char_length(v_label) > 24
     OR v_label !~ '^[A-Za-z0-9 _.!?-]+$' THEN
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

CREATE OR REPLACE FUNCTION public.pvp_deck_ok(p_deck INTEGER[])
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_id INTEGER;
  v_n INTEGER;
BEGIN
  IF p_deck IS NULL OR pg_catalog.cardinality(p_deck) <> 10 THEN
    RETURN FALSE;
  END IF;
  FOREACH v_id IN ARRAY p_deck LOOP
    IF v_id IS NULL OR v_id < 1 OR v_id > 225 THEN
      RETURN FALSE;
    END IF;
    SELECT pg_catalog.count(*) INTO v_n FROM unnest(p_deck) AS u(id) WHERE u.id = v_id;
    IF v_n > 2 THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  RETURN TRUE;
END;
$$;
