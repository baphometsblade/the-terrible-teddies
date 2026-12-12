-- One payment reference, one purchase.
--
-- fulfill_gem_purchase de-duplicates on stripe_session_id alone. For a CCBill
-- sale that column holds the transactionId taken from the webhook post, and
-- payment_intent holds the subscriptionId (ccbill-webhook/webhook.js). The
-- post's digest signs only the subscriptionId, so a single captured
-- (subscriptionId, digest) pair could be posted again and again with a fresh
-- transactionId each time: every post inserted a new purchases row and
-- credited the bundle once more, at whatever bundle and price the post named.
-- purchases.payment_intent had a plain btree index and nothing else, so the
-- database raised no objection.
--
-- A unique partial index closes that at the table. The second row for one
-- payment reference fails with 23505, fulfill_gem_purchase lets it propagate,
-- the webhook answers 500, and the gem pool is untouched. A redelivery of the
-- SAME session id still answers 'duplicate': ON CONFLICT (stripe_session_id)
-- DO NOTHING decides that before the other index is consulted.
--
-- It does not make a forged post safe on its own. A captured pair is now worth
-- one credit instead of any number, and that one is still credited at whatever
-- bundle and price the forger names. What stops that is the go-live gate at the
-- top of ccbill-webhook/index.ts (the allowlist, or CCBill confirming the
-- amount), which this migration leaves exactly where it was.
--
-- The index is partial because NULL is not a reference: purchases from before
-- the column existed, and a Stripe session with no payment intent, have none
-- and must not collide with each other. A Stripe payment intent belongs to one
-- Checkout Session, and a CCBill subscriptionId to one sale, so honest data
-- never repeats a reference.
--
-- Safe on a populated database, and it either applies whole or not at all.
-- A unique index cannot be built over rows that already repeat a reference, so
-- the block below looks first and stops with a message naming them (up to
-- twenty), instead of leaving the operator a bare index-build error to decode.
-- The same look, read-only, to run on the live database before deploying:
--
--   SELECT payment_intent, count(*) FROM purchases
--    WHERE payment_intent IS NOT NULL
--    GROUP BY 1 HAVING count(*) > 1;
--
-- It must return no rows. If it returns some, decide for each pair which row
-- is the real purchase (a reference is one payment, so at most one is), and
-- give the other a NULL payment_intent or remove it, then apply this again.
-- The index build holds a SHARE lock on purchases while it runs, which pauses
-- writes to that table (the webhook retries) for the moment it takes.

DO $$
DECLARE
  v_groups INTEGER;
  v_listed TEXT;
BEGIN
  SELECT count(*)::INTEGER,
         string_agg(d.payment_intent || ' (' || d.n || ' rows)', ', ' ORDER BY d.payment_intent)
           FILTER (WHERE d.rn <= 20)
    INTO v_groups, v_listed
    FROM (
      SELECT p.payment_intent,
             count(*) AS n,
             row_number() OVER (ORDER BY p.payment_intent) AS rn
        FROM public.purchases p
       WHERE p.payment_intent IS NOT NULL
       GROUP BY p.payment_intent
      HAVING count(*) > 1
    ) d;

  IF v_groups > 0 THEN
    RAISE EXCEPTION
      'purchases holds more than one row for % payment reference(s): %. A unique index cannot be built over them.',
      v_groups, v_listed
      USING HINT = 'A payment reference is one payment. Keep the real purchase, give each other row a NULL payment_intent or remove it, and apply this migration again. See the header of this file.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS purchases_payment_intent_key
  ON public.purchases (payment_intent)
  WHERE payment_intent IS NOT NULL;
