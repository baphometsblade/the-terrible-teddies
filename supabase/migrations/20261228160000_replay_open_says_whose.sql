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
-- Who may watch, who is told the link and what is in the log are as they were.
-- A page from before this ignores the field, and a page that meets a database
-- without it leaves the controls up and words the refusal, so the order of the
-- two does not matter. No edge function changes: `replay` passes the answer on.
--
-- Idempotent. Function body only, from 20261110160000_match_replays.sql.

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
