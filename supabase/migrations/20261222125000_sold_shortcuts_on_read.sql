-- Reading a save hands back what the account has already bought.
--
-- A shortcut (instant open, deck slots, storage) and a coin doubler are sold on
-- the server, and until now the save only learned of it at the buyer's next
-- upload. If that upload lost to another device, the buyer took a save that had
-- the charge in its gems and not the thing it paid for: a shortcut could be
-- bought twice, and a doubler never came back. The read now adds them, the way
-- it already adds a first purchase's deck slot.
--
-- One function, otherwise word for word the one it replaces (20261222120000).
-- It writes nothing: no stored save changes, only what a read returns.

CREATE OR REPLACE FUNCTION public.project_uploaded_save(p_uid UUID, p_save JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_save    JSONB;
  v_balance BIGINT;
  v_bought  INTEGER;
  v_sold    public.convenience_unlocks%ROWTYPE;
  v_doubler BIGINT;
BEGIN
  IF p_save IS NULL OR p_uid IS NULL THEN
    RETURN p_save;
  END IF;
  v_save := (p_save - 'rating' - 'pvpRating' - 'ladderRating' - 'mmr' - 'economyMac')
    || COALESCE((SELECT w.accepted FROM public.economy_wallet w WHERE w.user_id = p_uid), '{}'::jsonb);
  SELECT gems, total_purchased INTO v_balance, v_bought FROM public.user_gems WHERE user_id = p_uid;
  v_save := v_save || public.economy_settle_gems(v_save, v_balance);
  -- The deck slot a first purchase brings. The game adds it when it counts the
  -- purchase, and here that is done.
  IF v_bought > 0 THEN
    v_save := v_save || '{"bonusDeckSlot": true}'::jsonb;
  END IF;

  SELECT * INTO v_sold FROM public.convenience_unlocks WHERE user_id = p_uid;
  IF v_sold.deck_slots THEN v_save := v_save || '{"decksUnlocked": true}'::jsonb; END IF;
  IF v_sold.storage THEN v_save := v_save || '{"storageUnlocked": true}'::jsonb; END IF;
  IF v_sold.instant_open THEN v_save := v_save || '{"instantOpen": true}'::jsonb; END IF;

  -- A doubler still running, to the later of the two ends. One that has run out
  -- is left as the save has it.
  SELECT floor(pg_catalog.date_part('epoch', max(ends_at)) * 1000)::bigint INTO v_doubler
  FROM public.coin_doubler_spans WHERE user_id = p_uid AND ends_at > pg_catalog.now();
  IF v_doubler > COALESCE(public.economy_int(v_save, 'coinDoublerExpiresAt', 0, 9000000000000), 0) THEN
    v_save := v_save || pg_catalog.jsonb_build_object('coinDoublerExpiresAt', v_doubler);
  END IF;
  RETURN v_save;
END;
$$;

ALTER FUNCTION public.project_uploaded_save(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.project_uploaded_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;
