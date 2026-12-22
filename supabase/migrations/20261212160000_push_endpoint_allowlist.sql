-- Push endpoints: only the browsers' push services, five to a player.
--
-- save_push_subscription took any https URL, and send-push POSTs to every
-- endpoint a player has saved, with the game's VAPID header on it. So a
-- signed-in player could aim the server's requests at any host they liked
-- (loopback, a link-local metadata address, an internal name, a tarpit that
-- never answers), ten saves an hour, with no ceiling on how many rows one
-- account held. The body is ciphertext and nothing comes back to the caller,
-- so the reach is small, but a push service is the only thing the function
-- has any business talking to.
--
-- What a browser registers is always one of four families, and the endpoint
-- is theirs, never the page's:
--   fcm.googleapis.com                      Chrome, Opera, Brave, Samsung Internet
--   <name>.push.services.mozilla.com        Firefox (updates.push.services...)
--   <name>.push.apple.com                   Safari, iOS home-screen apps
--                                           (web.push.apple.com)
--   <name>.notify.windows.com               Windows' own push service, used by
--                                           Edge there (wns2-par02p.*)
-- push_endpoint_allowed is that list and nothing else. It matches the host
-- from the start of the string up to the first slash, so a userinfo
-- (fcm.googleapis.com@evil), a port, an IP literal, a look-alike suffix or a
-- trusted name sitting in the path all fail. supabase/functions/send-push/
-- deliver.js carries the same list for rows that did not come through here;
-- deliver.test.js runs both against one table of endpoints.
--
-- save_push_subscription now also
--   * refuses a host off the list, reason 'unsupported';
--   * keeps a player to the newest five. A sixth NEW endpoint makes its place
--     by deleting the player's oldest rows instead of being refused. A refusal
--     had no way out from the client: it cannot list its rows,
--     delete_push_subscription wants the exact endpoint of a device the player
--     may no longer have, and send-push drops a dead row only when it tries to
--     push, which it never does while pings are off. Five dead rows would
--     have shut every new device out for good. The oldest are the likeliest
--     to be dead, and the last ones send-push would try.
--     A save of an endpoint the player already holds is a refresh in place
--     (new keys, same row, nothing cleared). delete_push_subscription still
--     frees a place. One player's saves queue on an advisory lock, so two at
--     once cannot both count four.
-- It keeps its signature, its grants and its other answers ('slow' and
-- 'missing'), and answers {ok: true} however many rows it cleared.
--
-- The two DELETEs at the end bring existing rows into line: an endpoint the
-- list would refuse is never contacted by send-push either way, and takes a
-- place for nothing; a player over five keeps the five newest (the ones
-- send-push would have used).
--
-- Idempotent: CREATE OR REPLACE, and a second run finds nothing to delete.
-- Safe on a live database: no column changes, and the DELETEs touch only the
-- rows that fail the rules above.

CREATE OR REPLACE FUNCTION public.push_endpoint_allowed(p_endpoint TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT COALESCE(
    p_endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)+push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/',
    FALSE
  )
$$;

-- A helper for the two functions below. Clients have no use for it.
REVOKE ALL ON FUNCTION public.push_endpoint_allowed(TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_push_subscription(
  p_endpoint TEXT,
  p_p256dh TEXT,
  p_auth TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_endpoint TEXT := pg_catalog.btrim(COALESCE(p_endpoint, ''));
  v_p256 TEXT := pg_catalog.btrim(COALESCE(p_p256dh, ''));
  v_auth TEXT := pg_catalog.btrim(COALESCE(p_auth, ''));
  v_cap CONSTANT INTEGER := 5;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401';
  END IF;
  IF NOT public.social_rate_limit('push_sub') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  IF v_endpoint !~ '^https://' OR pg_catalog.char_length(v_endpoint) > 2000
     OR pg_catalog.char_length(v_p256) < 8 OR pg_catalog.char_length(v_p256) > 200
     OR pg_catalog.char_length(v_auth) < 8 OR pg_catalog.char_length(v_auth) > 200 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  IF NOT public.push_endpoint_allowed(v_endpoint) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'unsupported');
  END IF;

  -- Held to the end of the transaction. The rate limit above takes a lock of
  -- its own that already queues one player's saves; this one says so here,
  -- where the places are counted, rather than relying on that.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('push-sub'),
    pg_catalog.hashtext(v_uid::text)
  );

  -- A new endpoint takes the place of the oldest: keep the newest v_cap - 1
  -- (all of them, when there is room) and the INSERT below makes the v_cap-th.
  -- Every row past that goes, which also brings a player already over the cap
  -- back to it. A refresh of an endpoint already held skips this, so it can
  -- never clear the row it is refreshing. Oldest is by created_at, the order
  -- send-push reads them in and the clean-up below ranks them by.
  IF NOT EXISTS (
       SELECT 1 FROM public.push_subscriptions
       WHERE user_id = v_uid AND endpoint = v_endpoint
     ) THEN
    DELETE FROM public.push_subscriptions
    WHERE id IN (
      SELECT id FROM public.push_subscriptions
      WHERE user_id = v_uid
      ORDER BY created_at DESC, id DESC
      OFFSET v_cap - 1
    );
  END IF;

  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth)
  VALUES (v_uid, v_endpoint, v_p256, v_auth)
  ON CONFLICT (user_id, endpoint) DO UPDATE
    SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.save_push_subscription(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_push_subscription(TEXT, TEXT, TEXT) TO authenticated;

-- Rows the new rule would have refused. send-push will not contact them.
DELETE FROM public.push_subscriptions
WHERE NOT public.push_endpoint_allowed(endpoint);

-- Over the cap: keep the five newest. The cap is v_cap above.
DELETE FROM public.push_subscriptions s
USING (
  SELECT id,
         pg_catalog.row_number() OVER (
           PARTITION BY user_id ORDER BY created_at DESC, id DESC
         ) AS place
  FROM public.push_subscriptions
) ranked
WHERE s.id = ranked.id AND ranked.place > 5;
