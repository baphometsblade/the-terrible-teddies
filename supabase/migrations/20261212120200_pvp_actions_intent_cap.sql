-- A stored move is small, whatever the client sent.
--
-- pvp_actions.intent is the move as it was applied, and the edge function used
-- to store the client's own object: an emote carrying a megabyte of padding
-- was admitted by the engine (which reads six fields and ignores the rest),
-- committed, and kept for good. The only throttle was the action budget of 600
-- a minute, per account, and nothing prunes the table.
--
-- The edge function now builds the stored intent field by field
-- (intentForStore in src/lib/pvp/authority.js; the worst intent it can build is
-- about a kilobyte of text). This is the database's own cap, for any writer
-- that is not that function.
--
-- NOT VALID: new rows are checked, and the table is not scanned, so this takes
-- no long lock on a populated pvp_actions. Rows written before it are not
-- checked, and one a client padded stays until something trims it. To find
-- them:
--   SELECT count(*) FROM public.pvp_actions WHERE octet_length(intent::text) > 2048;
-- and, once there are none, to have the database vouch for the old rows too:
--   ALTER TABLE public.pvp_actions VALIDATE CONSTRAINT pvp_actions_intent_size;
-- The number is INTENT_STORE_MAX_BYTES in src/lib/pvp/authority.js, and
-- authority.test.js fails if the two differ.
--
-- Idempotent.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'pvp_actions_intent_size'
      AND conrelid = 'public.pvp_actions'::regclass
  ) THEN
    ALTER TABLE public.pvp_actions
      ADD CONSTRAINT pvp_actions_intent_size
      CHECK (pg_catalog.octet_length(intent::text) <= 2048) NOT VALID;
  END IF;
END;
$$;
