-- A block closes the follow path.
--
-- block_player removes the follows between the two of them, in both
-- directions, and that was the whole of it: follow_player took no notice of a
-- block. The ghost code is not a secret (weekly_board prints it for the top
-- fifty), so the person just blocked had only to type it again and the follow
-- was back, with the replay feed and every "friends" tape that follows come
-- with. replay_allowed and replay_feed read follows and nothing else.
--
--   * follow_player refuses a blocked pair, whichever of them did the
--     blocking, with the answer an unknown code gets, so a block is not
--     announced to the person it is aimed at.
--   * One-off: every follow that already sits across a block goes.
--   * replay_allowed and replay_feed leave a blocked pair out of the follows
--     branch. The public share link is left alone on purpose: a link is an
--     address anyone may hold, and everything that needed a follow is shut.
--   * replay_share used to turn any privacy it did not know (NULL, a typo, a
--     word added later) into 'public' and mint a link for it. It refuses now.
--
-- Not changed, on purpose: the tape a "friends" share reaches is still the
-- owner's followers (a friendship writes a follow in each direction, see
-- 20261110140000_social_links.sql), which is the rule check-migrations pins.
-- The ghost-code surface a stranger may open (lineup, challenge, gang tag) is
-- open by design. What block_player promises (social_links.sql) is the bar:
-- the friendship, the requests and both follows removed, and presence,
-- requests and search shut to the pair.
--
-- Idempotent. Function bodies only, plus a DELETE that finds nothing the
-- second time. Safe on a live database: the follows scan joins on the primary
-- keys of both tables.

CREATE OR REPLACE FUNCTION public.follow_player(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_who UUID;
  v_n   INTEGER;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = 'PT401'; END IF;
  v_who := public.resolve_ghost(p_code);
  IF v_who IS NULL THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing'); END IF;
  IF v_who = v_uid THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'self'); END IF;
  -- 'missing', not a reason of its own, and before the cap and the rate
  -- limit so a refused follow spends neither.
  IF public.social_blocked(v_uid, v_who) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'missing');
  END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM public.follows WHERE follower = v_uid;
  IF v_n >= 40 THEN RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'capped'); END IF;
  IF NOT public.social_rate_limit('social_follow') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'slow');
  END IF;
  INSERT INTO public.follows (follower, followee) VALUES (v_uid, v_who)
  ON CONFLICT DO NOTHING;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

-- The follows a block should have taken and a re-follow put back. One
-- statement for each direction, so each is a plain join on a primary key.
DELETE FROM public.follows f
USING public.player_blocks b
WHERE f.follower = b.blocker AND f.followee = b.blocked;

DELETE FROM public.follows f
USING public.player_blocks b
WHERE f.follower = b.blocked AND f.followee = b.blocker;

CREATE OR REPLACE FUNCTION public.replay_allowed(
  p_row public.match_replays,
  p_uid UUID,
  p_code TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_uid IS NOT NULL AND (p_uid = p_row.owner_id OR p_uid = p_row.opponent_id) THEN
    RETURN TRUE;
  END IF;
  IF p_row.privacy IN ('friends', 'public') AND p_uid IS NOT NULL
     AND NOT public.social_blocked(p_uid, p_row.owner_id)
     AND EXISTS (
       SELECT 1 FROM public.follows f
       WHERE f.follower = p_uid AND f.followee = p_row.owner_id
     ) THEN
    RETURN TRUE;
  END IF;
  IF p_row.privacy = 'public' AND p_row.share_code IS NOT NULL
     AND p_code IS NOT NULL AND p_code = p_row.share_code THEN
    RETURN TRUE;
  END IF;
  RETURN FALSE;
END;
$$;

-- The feed lists what replay_open would let the same player watch, so a
-- follow that outlived a block cannot list a tape the door then refuses.
CREATE OR REPLACE FUNCTION public.replay_feed()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'auth');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'rows', COALESCE((
      SELECT pg_catalog.jsonb_agg(s.summary ORDER BY s.created_at DESC)
      FROM (
        SELECT public.replay_summary(r) AS summary, r.created_at
        FROM public.match_replays r
        JOIN public.follows f ON f.followee = r.owner_id AND f.follower = v_uid
        WHERE r.privacy IN ('friends', 'public')
          AND NOT public.social_blocked(v_uid, r.owner_id)
        ORDER BY r.created_at DESC
        LIMIT 30
      ) s
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.replay_share(p_id UUID, p_privacy TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_code TEXT;
BEGIN
  IF p_privacy IS NULL OR p_privacy NOT IN ('participants', 'friends', 'public') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'bad');
  END IF;
  UPDATE public.match_replays
  SET privacy = p_privacy,
      share_code = COALESCE(share_code, pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 12))
  WHERE id = p_id AND owner_id = v_uid
  RETURNING share_code INTO v_code;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'code', v_code, 'privacy', p_privacy);
END;
$$;

-- CREATE OR REPLACE keeps the grants these functions already had; stated
-- again so this file reads on its own.
REVOKE ALL ON FUNCTION public.follow_player(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.follow_player(TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.replay_allowed(public.match_replays, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replay_feed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_feed() TO authenticated;
REVOKE ALL ON FUNCTION public.replay_share(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_share(UUID, TEXT) TO authenticated;
