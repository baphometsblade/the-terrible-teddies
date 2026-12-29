-- A night says whose it is.
--
-- Only the player a night is kept for can star it, share it or stop a share
-- (replay_star, replay_share and replay_unshare all match owner_id), but
-- replay_open never said who that was. So the page offered the three to
-- everybody who could watch: a stranger on a public link, a follower, and the
-- second seat of a Pub Brawl, whose row belongs to the first. Each press was
-- refused as 'missing', which reads as a fault. `mine` is the answer to that
-- one question, for the caller alone: false for anyone who is not the owner,
-- signed out included, and never who the owner is.
--
-- The list of a player's nights (replay_mine) has the same gap. It holds the
-- brawls they sat second at too, with the star and the share on them, which are
-- the other player's: a night "Starred, shared" on a file whose owner did
-- neither, and can undo neither. Each row says `mine` there as well.
--
-- Who may watch, what is listed, who is told the link and what is in the log are
-- as they were. A page from before this ignores the field, and a page that meets
-- a database without it leaves the controls and the marks up and words the
-- refusal, so the order of the two does not matter. No edge function changes:
-- `replay` passes the answers on.
--
-- Idempotent. Function bodies only, both from 20261110160000_match_replays.sql.

CREATE OR REPLACE FUNCTION public.replay_open(p_id UUID, p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.match_replays%ROWTYPE;
  v_uid UUID := auth.uid();
BEGIN
  IF p_code IS NOT NULL AND p_code <> '' THEN
    SELECT * INTO v_row FROM public.match_replays WHERE share_code = p_code;
  ELSE
    SELECT * INTO v_row FROM public.match_replays WHERE id = p_id;
  END IF;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  IF NOT public.replay_allowed(v_row, v_uid, NULLIF(p_code, '')) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'private');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'kind', v_row.kind,
    'privacy', v_row.privacy,
    'starred', v_row.starred,
    'mine', COALESCE(v_uid = v_row.owner_id, false),
    'share_code', CASE WHEN v_uid = v_row.owner_id THEN v_row.share_code ELSE NULL END,
    'log', v_row.log
  );
END;
$$;
REVOKE ALL ON FUNCTION public.replay_open(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_open(UUID, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.replay_mine()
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
      SELECT pg_catalog.jsonb_agg(
        public.replay_summary(r) || pg_catalog.jsonb_build_object('mine', COALESCE(r.owner_id = v_uid, false))
        ORDER BY r.created_at DESC
      )
      FROM public.match_replays r
      WHERE r.owner_id = v_uid OR r.opponent_id = v_uid
    ), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.replay_mine() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_mine() TO authenticated;
