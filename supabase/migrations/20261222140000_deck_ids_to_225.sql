-- Deck columns hold integers, and 1-200 is full: the named sets run to 200.
-- Opens 201-225 for the first legacy wave (src/data/legacyWave.js) in the two
-- functions that check a deck, publish_ghost and pvp_deck_ok.
--
-- It changes the one number in the body the database holds rather than bring a
-- body of its own. publish_ghost has two: 20261107130000's, and
-- 20261212170000's, which repairs a label that passes for the house. A project
-- can be on either when this runs. A copy of the first would drop that repair
-- without an error, and a copy of the second would call social_name_reserved
-- on a project that does not have it yet and fail every publish.
--
-- Safe to apply at any time, since it only accepts more, and safe to run
-- again: a body already at 225 is left alone. If 20261212170000 is applied
-- AFTER this file it puts 200 back, so run this one again after it. A run of
-- the whole series is always in the right order.

DO $$
DECLARE
  -- Each function, and the bound as its body writes it.
  v_fns    TEXT[] := ARRAY['public.publish_ghost(integer[], text)', 'public.pvp_deck_ok(integer[])'];
  v_bounds TEXT[] := ARRAY['d.card_id > ', 'v_id > '];
  v_def    TEXT;
  v_old    TEXT;
  v_new    TEXT;
BEGIN
  FOR i IN 1 .. pg_catalog.cardinality(v_fns) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fns[i]::pg_catalog.regprocedure);
    v_old := v_bounds[i] || '200';
    v_new := v_bounds[i] || '225';
    IF pg_catalog.strpos(v_def, v_new) > 0 THEN
      CONTINUE;
    END IF;
    IF pg_catalog.strpos(v_def, v_old) = 0 THEN
      RAISE EXCEPTION '% does not hold the card bound "%": read it before raising it', v_fns[i], v_old;
    END IF;
    -- CREATE OR REPLACE, so the owner and the grants stay as they are.
    EXECUTE pg_catalog.replace(v_def, v_old, v_new);
  END LOOP;
END;
$$;
