-- A won dispute gives back what the reversal took, not the whole bundle.
--
-- reverse_gem_purchase clamps at the buyer's balance: GREATEST(gems - bundle,
-- 0). Gems already spent on server-recorded shortcuts (buy_convenience) are
-- not there to take, so the reversal removes less than the bundle, and the
-- difference was simply forgotten. restore_gem_purchase then added the whole
-- bundle back: 160 bought, 140 spent, 20 left; the dispute takes 20; the
-- dispute is won and 160 comes back. The buyer ends with the 140 shortcuts and
-- 140 gems that were never theirs to have twice.
--
-- The reversal now writes down what it actually took, in
-- purchases.gems_reversed, and the restore puts back exactly that. The
-- ordinary round trip, where nothing was spent, is unchanged: the whole bundle
-- goes and the whole bundle comes back.
--
-- A purchase reversed before this column existed has no figure (NULL) and is
-- restored for the whole bundle, as it was. Nothing in the old row says what
-- the reversal took, so there is nothing better to restore.
--
-- The balance row is locked before it is read, so a shortcut bought at the
-- same moment cannot slip between the read and the debit: the reversal either
-- takes the gems before the spend or finds them gone.
--
-- A dispute can also be won for a sale whose account is gone: purchases.user_id
-- is ON DELETE SET NULL, and delete_my_account keeps the sale. There is no
-- balance to credit then, so the restore skips it, still marks the sale
-- completed and answers 'restored'. (It used to raise 23502 on the NULL user,
-- the webhook answered 500, and Stripe retried for days.)
--
-- Same grants and the same service-role guard as before; the amount moves, and
-- a sale with no owner left is no longer an error.

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS gems_reversed INTEGER;

CREATE OR REPLACE FUNCTION reverse_gem_purchase(
  p_payment_intent TEXT,
  p_reason         TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id      UUID;
  v_user_id UUID;
  v_gems    INTEGER;
  v_status  TEXT;
  v_have    INTEGER;
  v_taken   INTEGER;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'reverse_gem_purchase may only be called server-side';
  END IF;

  SELECT id, user_id, gems_granted, status
  INTO v_id, v_user_id, v_gems, v_status
  FROM purchases
  WHERE payment_intent = p_payment_intent
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_status <> 'completed' THEN
    RETURN 'already_reversed';
  END IF;

  -- What can be taken is what is left. The rest was spent, and stays spent.
  SELECT gems INTO v_have FROM user_gems WHERE user_id = v_user_id FOR UPDATE;
  v_taken := LEAST(COALESCE(v_have, 0), v_gems);

  UPDATE user_gems
  SET gems       = gems - v_taken,
      updated_at = NOW()
  WHERE user_id = v_user_id;

  UPDATE purchases
  SET status        = p_reason,
      gems_reversed = v_taken
  WHERE id = v_id;

  RETURN 'reversed';
END;
$$;

CREATE OR REPLACE FUNCTION restore_gem_purchase(
  p_payment_intent TEXT
)
RETURNS TEXT                      -- 'restored' | 'not_found' | 'not_reversed'
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id       UUID;
  v_user_id  UUID;
  v_gems     INTEGER;
  v_status   TEXT;
  v_reversed INTEGER;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'restore_gem_purchase may only be called server-side';
  END IF;

  SELECT id, user_id, gems_granted, status, gems_reversed
  INTO v_id, v_user_id, v_gems, v_status, v_reversed
  FROM purchases
  WHERE payment_intent = p_payment_intent
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  -- 'disputed' ONLY. A refund is deliberate and permanent.
  IF v_status <> 'disputed' THEN
    RETURN 'not_reversed';
  END IF;

  -- Only what the reversal took. No figure (a row reversed before the column
  -- existed) means the whole bundle, as before.
  v_gems := COALESCE(v_reversed, v_gems);

  -- The account may be gone: purchases.user_id is ON DELETE SET NULL and
  -- delete_my_account keeps the sale, so a dispute can be won for a purchase
  -- nobody owns any more. There is no balance to put the gems into, and an
  -- INSERT with a NULL user raised 23502, which the webhook answers with a 500:
  -- Stripe would retry a won dispute for days while the row kept saying the
  -- money was lost. The sale still stands, so it is still marked completed.
  IF v_user_id IS NOT NULL THEN
    INSERT INTO user_gems (user_id, gems, total_purchased)
    VALUES (v_user_id, v_gems, 0)
    ON CONFLICT (user_id) DO UPDATE
      SET gems       = user_gems.gems + v_gems,
          updated_at = NOW();
  END IF;

  UPDATE purchases
  SET status        = 'completed',
      gems_reversed = NULL
  WHERE id = v_id;

  RETURN 'restored';
END;
$$;

REVOKE EXECUTE ON FUNCTION reverse_gem_purchase(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION reverse_gem_purchase(TEXT, TEXT) TO service_role;
REVOKE EXECUTE ON FUNCTION restore_gem_purchase(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION restore_gem_purchase(TEXT) TO service_role;
