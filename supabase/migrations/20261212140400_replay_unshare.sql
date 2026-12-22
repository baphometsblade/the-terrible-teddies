-- A night that was shared could never be taken back, and the shelf of fifty
-- counts every night that is starred or shared.
--
-- replay_share mints a link and keeps it (COALESCE(share_code, ...)),
-- replay_prune never deletes a row that has one, replay_keep_full counts it,
-- and nothing gave it back. A player who shared fifty nights could not star or
-- share a fifty-first, and nothing they could press made room: unstarring a
-- shared night frees nothing, and replay_share(id, 'participants') only turns
-- the privacy down and keeps the link, so the night still counts.
--
-- replay_unshare is the way out. It takes the link off a night and turns its
-- privacy back to participants-only:
--   * The link is gone for good. Sharing again mints a new one, so a link that
--     was passed around does not come back to life.
--   * The star is not touched. A starred night stays kept and keeps its place;
--     a night that is neither starred nor shared is an ordinary one again and
--     ages out with the last fifty, which is what frees the place.
--   * It spends the same pace as starring and sharing (replay_keep, thirty in
--     ten minutes, 'slow' past it), and it is the owner's alone: a night that is
--     not theirs is 'missing'.
--   * It takes no lock. It can only lower the count replay_keep_full reads, and
--     a count read a moment late errs on the side of refusing, which a retry
--     clears.
--
-- Idempotent. A new function only: nothing that exists is redefined. Until it
-- is applied the replay function answers 'server' for the 'unshare' op (the
-- RPC is missing), which the control in the player reports as a share it could
-- not stop, never as one it did.

CREATE OR REPLACE FUNCTION public.replay_unshare(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'auth');
  END IF;
  IF NOT public.replay_throttle(v_uid, 'replay_keep') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'slow');
  END IF;
  UPDATE public.match_replays
  SET privacy = 'participants',
      share_code = NULL
  WHERE id = p_id AND owner_id = v_uid;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error', 'missing');
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true);
END;
$$;

ALTER FUNCTION public.replay_unshare(UUID) OWNER TO postgres;

-- A new function is born executable by anon through default privileges, and
-- REVOKE FROM PUBLIC does not take a direct grant away, so anon is named.
REVOKE ALL ON FUNCTION public.replay_unshare(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replay_unshare(UUID) TO authenticated;
