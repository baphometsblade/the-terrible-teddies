-- HOLD: apply last, once the site and the six functions that know these cards are live
-- The thirteen legacy-wave cards that are in the game (src/data/legacyWave.js).
-- From this moment packs can hold them, and a page still running an older build
-- would drop one it does not know while the server counts it as owned. So apply
-- this LAST: after 20261222140000, after the client that has the cards is live,
-- and after pvp-queue, pvp-invite, pvp-action, pvp-timeout, replay and
-- verify-house-reward are redeployed.
-- ON CONFLICT DO NOTHING so a row already there is left alone.

INSERT INTO public.pack_catalog (id, rarity) VALUES
  ('lg-cuddle', 'common'),
  ('lg-betrayal', 'uncommon'),
  ('lg-butler', 'common'),
  ('lg-duke', 'uncommon'),
  ('lg-bodyguard', 'rare'),
  ('lg-knight', 'epic'),
  ('lg-consort', 'epic'),
  ('lg-lord', 'legendary'),
  ('lg-wretch', 'uncommon'),
  ('lg-stiff', 'common'),
  ('lg-remark', 'uncommon'),
  ('lg-hush', 'rare'),
  ('lg-dominator', 'epic')
ON CONFLICT (id) DO NOTHING;
